//! Messages in a conversation: the page, sending, editing, deleting, reactions, the read position and typing. Each
//! change is pushed to its readers (the people in it since before it was written) after commit; notices go through
//! `notify::request` in the same transaction.

use std::collections::HashSet;
use std::sync::OnceLock;

use platform::realtime::{self, Push};
use redis::aio::ConnectionManager;
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::conversations::{self, QUEUE};
use crate::http::{MessageView, NewMessage};
use crate::views::{self, Blocks, Files, Page, Row};
use crate::{Error, Refusal, access, rules};

/// Messages per page.
pub const PAGE: i64 = 50;
/// Files per message.
pub const MAX_ATTACHMENTS: usize = 10;
/// One typing ping per person and conversation in this long, across every instance.
pub const TYPING_EVERY_MS: u64 = 2000;

async fn row(conn: &mut PgConnection, id: i64) -> Result<Option<Row>, sqlx::Error> {
    Ok(views::rows(conn, &[id]).await?.remove(&id))
}

/// The people in `conversation` since before `at` (they may read what was written then).
async fn readers(
    conn: &mut PgConnection,
    conversation: Uuid,
    at: OffsetDateTime,
) -> Result<HashSet<Uuid>, sqlx::Error> {
    Ok(sqlx::query_scalar!(
        "SELECT user_id FROM conversation.participants WHERE conversation_id = $1 AND left_at IS NULL AND joined_at <= $2",
        conversation,
        at
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect())
}

/// Pushes message `id` to me and to those of `others` who may read it, each as they see it; my view back.
pub(crate) async fn push(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    others: &[Uuid],
    kind: &str,
    id: i64,
    now: OffsetDateTime,
) -> Result<MessageView, Error> {
    let m = row(conn, id).await?.ok_or(Refusal::MessageNotFound)?;
    let readers = readers(conn, m.conversation_id, m.created_at).await?;
    let mut to: Vec<Uuid> = vec![me];
    to.extend(others.iter().copied().filter(|o| *o != me && readers.contains(o)));
    let blocks = Blocks::of_many(conn, &to).await?;
    let page = Page::load(conn, files, vec![m], now).await?;
    let mut mine = None;
    for person in &to {
        let view = page.view(*person, &blocks[person]).pop().ok_or(Refusal::MessageNotFound)?;
        let payload = serde_json::to_value(&view).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
        realtime::queue(&mut *conn, &Push::to_user(*person, QUEUE, kind, payload)).await?;
        if *person == me {
            mine = Some(view);
        }
    }
    mine.ok_or_else(|| Refusal::MessageNotFound.into())
}

/// My view of one message, pushed to nobody.
async fn my_view(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    m: Row,
    now: OffsetDateTime,
) -> Result<MessageView, Error> {
    let blocks = Blocks::of(conn, me).await?;
    Page::load(conn, files, vec![m], now).await?.view(me, &blocks).pop().ok_or_else(|| Refusal::MessageNotFound.into())
}

/// A page of a conversation, oldest first: the 50 before `before` (or the latest), from when I joined.
pub async fn page(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    id: Uuid,
    before: Option<i64>,
    now: OffsetDateTime,
) -> Result<Vec<MessageView>, Error> {
    conversations::mine(conn, me, id).await?;
    let mut found = sqlx::query_as!(
        Row,
        "SELECT m.id, m.conversation_id, m.author_id, m.body, m.created_at, m.edited_at, m.deleted_at, m.system,
                m.reply_to_id, m.media_ids, m.client_nonce
         FROM conversation.messages m
         JOIN conversation.participants p ON p.conversation_id = m.conversation_id AND p.user_id = $2
         WHERE m.conversation_id = $1 AND ($3::bigint IS NULL OR m.id < $3) AND m.created_at >= p.joined_at
         ORDER BY m.id DESC LIMIT $4",
        id,
        me,
        before,
        PAGE
    )
    .fetch_all(&mut *conn)
    .await?;
    found.reverse();
    let blocks = Blocks::of(conn, me).await?;
    Ok(views::messages(conn, files, me, &blocks, &found, now).await?)
}

/// Whether `me` may still write in `conversation`: someone else is there, and (two people) I may message them.
async fn can_write(conn: &mut PgConnection, me: Uuid, group: bool, others: &[Uuid]) -> Result<bool, sqlx::Error> {
    if others.is_empty() {
        return Ok(false);
    }
    if group {
        return Ok(true);
    }
    Ok(access::allowed(&mut *conn, me, others).await?.len() == others.len())
}

fn require_mentions(text: &str, me: Uuid, others: &[Uuid]) -> Result<(), Refusal> {
    if rules::mentions(text).iter().all(|m| *m == me || others.contains(m)) {
        Ok(())
    } else {
        Err(Refusal::MentionNotInConversation)
    }
}

async fn by_nonce(
    conn: &mut PgConnection,
    conversation: Uuid,
    me: Uuid,
    nonce: Uuid,
) -> Result<Option<Row>, sqlx::Error> {
    sqlx::query_as!(
        Row,
        "SELECT id, conversation_id, author_id, body, created_at, edited_at, deleted_at, system, reply_to_id, media_ids,
                client_nonce
         FROM conversation.messages WHERE conversation_id = $1 AND author_id = $2 AND client_nonce = $3",
        conversation,
        me,
        nonce
    )
    .fetch_optional(&mut *conn)
    .await
}

/// Send a message. A retry with the same `clientNonce` answers with the message it already made.
pub async fn send(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    id: Uuid,
    new: NewMessage,
    now: OffsetDateTime,
) -> Result<MessageView, Error> {
    let conversation = conversations::mine(conn, me, id).await?;
    if let Some(nonce) = new.client_nonce
        && let Some(sent) = by_nonce(conn, id, me, nonce).await?
    {
        return my_view(conn, files, me, sent, now).await;
    }
    let mut attached: Vec<Uuid> = Vec::new();
    for file in new.media_ids.unwrap_or_default() {
        if !attached.contains(&file) {
            attached.push(file);
        }
    }
    if attached.len() > MAX_ATTACHMENTS {
        return Err(Refusal::TooManyAttachments.into());
    }
    let blank = domain::text::java_strip(new.body.as_deref().unwrap_or("")).is_empty();
    let text = if attached.is_empty() || !blank { rules::body(new.body.as_deref())? } else { String::new() };
    let others = conversations::others(conn, me, id).await?;
    require_mentions(&text, me, &others)?;
    if let Some(quoted) = new.reply_to_id {
        let target = row(conn, quoted).await?;
        let ok = match &target {
            Some(t) if t.conversation_id == id && !t.system => readers(conn, id, t.created_at).await?.contains(&me),
            _ => false,
        };
        if !ok {
            return Err(Refusal::ReplyNotFound.into());
        }
    }
    if !can_write(conn, me, conversation.is_group(), &others).await? {
        return Err(Refusal::MessageNotAllowed.into());
    }
    media::attach(&mut *conn, &attached, me, media::Purpose::ChatAttachment, now).await?;
    let inserted = sqlx::query_scalar!(
        "INSERT INTO conversation.messages (conversation_id, author_id, body, created_at, reply_to_id, media_ids, client_nonce)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (conversation_id, author_id, client_nonce) WHERE client_nonce IS NOT NULL DO NOTHING
         RETURNING id",
        id,
        me,
        text,
        now,
        new.reply_to_id,
        &attached,
        new.client_nonce
    )
    .fetch_optional(&mut *conn)
    .await?;
    let Some(message) = inserted else {
        // A retry that raced the first send: the first one won.
        let nonce = new.client_nonce.ok_or(Refusal::MessageNotFound)?;
        let sent = by_nonce(conn, id, me, nonce).await?.ok_or(Refusal::MessageNotFound)?;
        return my_view(conn, files, me, sent, now).await;
    };
    sqlx::query!("UPDATE conversation.conversations SET last_message_at = $2 WHERE id = $1", id, now)
        .execute(&mut *conn)
        .await?;
    sqlx::query!(
        "UPDATE conversation.participants SET last_read_message_id = $3, last_read_at = $4
         WHERE conversation_id = $1 AND user_id = $2",
        id,
        me,
        message,
        now
    )
    .execute(&mut *conn)
    .await?;
    let mine = push(conn, files, me, &others, "message.created", message, now).await?;
    let mentioned: Vec<Uuid> = if conversation.is_group() {
        rules::mentions(&text).into_iter().filter(|m| others.contains(m)).collect()
    } else {
        Vec::new()
    };
    crate::notices::sent(conn, &conversation, me, message, &others, &mentioned, now).await?;
    Ok(mine)
}

/// A message of mine I may still change: in a conversation I'm in, not deleted, not a system line.
async fn my_message(
    conn: &mut PgConnection,
    me: Uuid,
    message: i64,
) -> Result<(Row, conversations::Conversation), Error> {
    let m = row(conn, message).await?.ok_or(Refusal::MessageNotFound)?;
    let c = conversations::mine(conn, me, m.conversation_id).await?;
    if m.author_id != me || m.deleted_at.is_some() || m.system {
        return Err(Refusal::NotYourMessage.into());
    }
    Ok((m, c))
}

/// Edit my message's text.
pub async fn edit(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    message: i64,
    body: Option<&str>,
    now: OffsetDateTime,
) -> Result<MessageView, Error> {
    let (m, c) = my_message(conn, me, message).await?;
    let others = conversations::others(conn, me, m.conversation_id).await?;
    if !can_write(conn, me, c.is_group(), &others).await? {
        return Err(Refusal::MessageNotAllowed.into());
    }
    let text = rules::body(body)?;
    require_mentions(&text, me, &others)?;
    sqlx::query!("UPDATE conversation.messages SET body = $2, edited_at = $3 WHERE id = $1", message, text, now)
        .execute(&mut *conn)
        .await?;
    push(conn, files, me, &others, "message.updated", message, now).await
}

/// Delete my message (its text and files go from every view; reactions stay counted).
pub async fn delete(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    message: i64,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let (m, _) = my_message(conn, me, message).await?;
    sqlx::query!("UPDATE conversation.messages SET deleted_at = coalesce(deleted_at, $2) WHERE id = $1", message, now)
        .execute(&mut *conn)
        .await?;
    let others = conversations::others(conn, me, m.conversation_id).await?;
    push(conn, files, me, &others, "message.deleted", message, now).await?;
    Ok(())
}

/// React to a message with one emoji, or take the reaction back.
pub async fn react(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    message: i64,
    emoji: &str,
    add: bool,
    now: OffsetDateTime,
) -> Result<MessageView, Error> {
    let m = row(conn, message).await?.ok_or(Refusal::MessageNotFound)?;
    conversations::mine(conn, me, m.conversation_id).await?;
    if !readers(conn, m.conversation_id, m.created_at).await?.contains(&me) {
        return Err(Refusal::MessageNotFound.into());
    }
    if m.system || m.deleted_at.is_some() {
        return Err(Refusal::CannotReact.into());
    }
    if !domain::emoji::is_single(emoji) {
        return Err(Refusal::ReactionInvalid.into());
    }
    if add {
        sqlx::query!(
            "INSERT INTO conversation.reactions (message_id, user_id, emoji, created_at) VALUES ($1, $2, $3, $4)
             ON CONFLICT DO NOTHING",
            message,
            me,
            emoji,
            now
        )
        .execute(&mut *conn)
        .await?;
    } else {
        sqlx::query!(
            "DELETE FROM conversation.reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3",
            message,
            me,
            emoji
        )
        .execute(&mut *conn)
        .await?;
    }
    let others = conversations::others(conn, me, m.conversation_id).await?;
    push(conn, files, me, &others, "message.updated", message, now).await
}

/// I read up to `last_seen` (never backwards, never past the latest real message). #1378 (NT-10): the notices of
/// what I've now read are marked read too, set-based, and my bell is told.
pub async fn read(
    conn: &mut PgConnection,
    me: Uuid,
    id: Uuid,
    last_seen: Option<i64>,
    now: OffsetDateTime,
) -> Result<(), Error> {
    conversations::mine(conn, me, id).await?;
    let Some(last_seen) = last_seen else { return Ok(()) };
    let position = sqlx::query_scalar!(
        r#"UPDATE conversation.participants
           SET last_read_message_id = greatest(coalesce(last_read_message_id, 0),
                   (SELECT max(id) FROM conversation.messages WHERE conversation_id = $1 AND id <= $3)),
               last_read_at = $4
           WHERE conversation_id = $1 AND user_id = $2
           RETURNING last_read_message_id AS "position!""#,
        id,
        me,
        last_seen,
        now
    )
    .fetch_one(&mut *conn)
    .await?;
    crate::notices::read(conn, me, id, position, now).await?;
    Ok(())
}

pub(crate) fn channel() -> &'static str {
    static CHANNEL: OnceLock<String> = OnceLock::new();
    CHANNEL.get_or_init(|| platform::realtime::channel_from_vars(|k| std::env::var(k).ok()))
}

/// I'm typing: the others who may see it are told, at most once every 2 seconds (across every instance), unless I'm
/// Invisible or don't show typing. Never stored, never rolled back.
pub async fn typing(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    me: Uuid,
    id: Uuid,
    now: OffsetDateTime,
) -> Result<(), Error> {
    conversations::mine(conn, me, id).await?;
    let mut redis = redis.clone();
    let first: Option<String> = redis::cmd("SET")
        .arg(format!("typing:{me}:{id}"))
        .arg(1)
        .arg("NX")
        .arg("PX")
        .arg(TYPING_EVERY_MS)
        .query_async(&mut redis)
        .await
        .unwrap_or(None);
    if first.is_none() {
        return Ok(());
    }
    let invisible = social::status::mine(&mut *conn, me, now).await?.mode == social::status::Mode::Invisible;
    if invisible || !social::typing::shown(&mut *conn, me).await? {
        return Ok(());
    }
    let Some(person) = identity::summaries(&mut *conn, &[me]).await?.remove(&me) else { return Ok(()) };
    let blocks = Blocks::of(conn, me).await?;
    let payload = json!({ "conversationId": id, "user": person });
    for other in conversations::others(conn, me, id).await? {
        if !blocks.either(other) {
            let push = Push::to_user(other, QUEUE, "conversation.typing", payload.clone());
            let _ = realtime::publish_ephemeral(&mut redis, channel(), &push).await;
        }
    }
    Ok(())
}
