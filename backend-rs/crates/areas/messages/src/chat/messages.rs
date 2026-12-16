//! A chat channel's messages: history, sending, editing, deleting, reactions and typing.

use clubs::Actor;
use clubs::spaces::{ChannelAccess, ChannelKind};
use platform::realtime::{self, Push};
use redis::aio::ConnectionManager;
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use super::http::{ChatMessageView, ChatPage, Send};
use super::views::{Page, Row, Viewer, rows};
use super::{MAX_PAGE, PAGE, QUEUE, Refusal, topic};
use crate::views::{Blocks, Files};
use crate::{Error, messages::TYPING_EVERY_MS};

/// As Java stores an instant: whole microseconds.
fn micros(t: OffsetDateTime) -> OffsetDateTime {
    t.replace_nanosecond(t.nanosecond() / 1000 * 1000).unwrap_or(t)
}

/// The access of a channel, or Java's 404s.
pub(crate) async fn access(conn: &mut PgConnection, channel: Uuid, actor: Actor) -> Result<ChannelAccess, Error> {
    clubs::spaces::channel(conn, channel, actor).await?.ok_or_else(|| Refusal::ChannelNotFound.into())
}

/// A chat channel's access (Java's `requireType(CHAT)`).
async fn chat(conn: &mut PgConnection, channel: Uuid, actor: Actor) -> Result<ChannelAccess, Error> {
    let access = access(conn, channel, actor).await?;
    if access.is(ChannelKind::Chat) { Ok(access) } else { Err(Refusal::WrongChannelType.into()) }
}

fn readable(access: ChannelAccess) -> Result<ChannelAccess, Error> {
    if access.can_read { Ok(access) } else { Err(Refusal::ReadDenied.into()) }
}

fn writable(access: ChannelAccess) -> Result<ChannelAccess, Error> {
    if access.can_write { Ok(access) } else { Err(Refusal::WriteDenied.into()) }
}

/// One message as `me` sees it.
async fn mine(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    m: Row,
    now: OffsetDateTime,
) -> Result<ChatMessageView, Error> {
    let blocks = Blocks::of(conn, me).await?;
    Page::load(conn, files, vec![m], now)
        .await?
        .view(Viewer::Me(me, &blocks))
        .pop()
        .ok_or_else(|| Refusal::MessageNotFound.into())
}

/// The keys of a message that differ by reader (#1688): reactions without the people blocked either way (PP-8), and
/// mine. The channel's topic goes to every reader, so its copy carries neither; on `message.reactions` (the same copy,
/// so a tab from before #1688 that replaces the message keeps it whole) each reader refetches its own.
const PER_READER: [&str; 2] = ["reactionCounts", "myReactions"];

/// Pushes a message to everyone on its channel (the shared copy, without what differs by reader) and answers with
/// `me`'s.
async fn tell(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    m: Row,
    kind: &str,
    now: OffsetDateTime,
) -> Result<ChatMessageView, Error> {
    let channel = m.channel_id;
    let page = Page::load(conn, files, vec![m], now).await?;
    let shared = page.view(Viewer::Everyone).pop().ok_or(Refusal::MessageNotFound)?;
    let mut payload = serde_json::to_value(&shared).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
    if let Some(fields) = payload.as_object_mut() {
        for key in PER_READER {
            fields.remove(key);
        }
    }
    realtime::queue(&mut *conn, &Push::to_topic(topic(channel), kind, payload)).await?;
    let blocks = Blocks::of(conn, me).await?;
    page.view(Viewer::Me(me, &blocks)).pop().ok_or_else(|| Refusal::MessageNotFound.into())
}

/// History, oldest first: up to `limit` (1 to 100, 50 by default) before `before`, of one era or all.
#[allow(clippy::too_many_arguments)] // the route's inputs (channel, before, era, limit), as Java's controller takes them
pub async fn history(
    conn: &mut PgConnection,
    files: Files<'_>,
    actor: Actor,
    channel: Uuid,
    before: Option<i64>,
    era: Option<i32>,
    limit: Option<i64>,
    now: OffsetDateTime,
) -> Result<ChatPage, Error> {
    readable(chat(conn, channel, actor).await?)?;
    let limit = limit.unwrap_or(PAGE).clamp(1, MAX_PAGE);
    let mut found = sqlx::query_as!(
        Row,
        "SELECT id, channel_id, club_id, author_id, era, body, media_ids, client_nonce, created_at, edited_at,
                deleted_at, system_kind, reply_to_id
         FROM chat.messages
         WHERE channel_id = $1 AND ($2::int IS NULL OR era = $2) AND id < $3
         ORDER BY id DESC LIMIT $4",
        channel,
        era,
        before.unwrap_or(i64::MAX),
        limit + 1
    )
    .fetch_all(&mut *conn)
    .await?;
    let more = i64::try_from(found.len()).unwrap_or(i64::MAX) > limit;
    found.truncate(usize::try_from(limit).unwrap_or(usize::MAX));
    let next_before = if more { found.last().map(|m| m.id) } else { None };
    found.reverse();
    let blocks = Blocks::of(conn, actor.user).await?;
    let items = Page::load(conn, files, found, now).await?.view(Viewer::Me(actor.user, &blocks));
    Ok(ChatPage { items, next_before })
}

async fn by_nonce(conn: &mut PgConnection, channel: Uuid, me: Uuid, nonce: Uuid) -> Result<Option<Row>, sqlx::Error> {
    sqlx::query_as!(
        Row,
        "SELECT id, channel_id, club_id, author_id, era, body, media_ids, client_nonce, created_at, edited_at,
                deleted_at, system_kind, reply_to_id
         FROM chat.messages WHERE channel_id = $1 AND author_id = $2 AND client_nonce = $3",
        channel,
        me,
        nonce
    )
    .fetch_optional(&mut *conn)
    .await
}

/// Send. A retry with the same `clientNonce` answers with the message it already made (and tells nobody again).
pub async fn send(
    conn: &mut PgConnection,
    files: Files<'_>,
    actor: Actor,
    channel: Uuid,
    new: Send,
    now: OffsetDateTime,
) -> Result<ChatMessageView, Error> {
    let access = writable(chat(conn, channel, actor).await?)?;
    let me = actor.user;
    if let Some(sent) = by_nonce(conn, channel, me, new.client_nonce).await? {
        return mine(conn, files, me, sent, now).await;
    }
    if let Some(quoted) = new.reply_to_id {
        let target = rows(conn, &[quoted]).await?.remove(&quoted);
        if !target.is_some_and(|t| t.channel_id == channel && t.system_kind.is_none() && t.deleted_at.is_none()) {
            return Err(Refusal::ReplyNotFound.into());
        }
    }
    let text = domain::text::java_strip(new.body.as_deref().unwrap_or("")).to_owned();
    if text.is_empty() && new.media_ids.is_empty() {
        return Err(Refusal::EmptyMessage.into());
    }
    media::attach(&mut *conn, &new.media_ids, me, media::Purpose::ChatAttachment, now).await?;
    let id = sqlx::query_scalar!(
        "INSERT INTO chat.messages (channel_id, space_id, club_id, author_id, era, body, media_ids, client_nonce,
                                    created_at, reply_to_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id",
        channel,
        access.space,
        access.club,
        me,
        access.current_era,
        text,
        &new.media_ids,
        new.client_nonce,
        micros(now),
        new.reply_to_id
    )
    .fetch_one(&mut *conn)
    .await?;
    let row = rows(conn, &[id]).await?.remove(&id).ok_or(Refusal::MessageNotFound)?;
    tell(conn, files, me, row, "message.created", now).await
}

/// A system line in a club's main chat, as Java's `ChatService.announce` writes it (#1825: goals' "finished …"): in the
/// first chat room of the club's first space everyone can read, by `about` (the person it's about), in the club's
/// current era, pushed to the room. Once per `nonce_name`: a redelivery finds its message and says nothing again.
pub struct Announcement<'a> {
    pub club: Uuid,
    pub about: Uuid,
    /// The message's `systemKind` (`GOAL_FINISHED`).
    pub kind: &'a str,
    pub body: String,
    /// Named as Java names it, so a line either backend wrote is found again: `UUID.nameUUIDFromBytes(nonce_name)`.
    pub nonce_name: String,
}

/// Says it (see [`Announcement`]). Nothing when the club has no such room (Java's `defaultChannel`: spaces and rooms
/// by position, skipping archived ones and spaces read by groups only).
///
/// # Errors
/// The database's.
pub async fn announce(
    conn: &mut PgConnection,
    files: Files<'_>,
    a: &Announcement<'_>,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let Some(room) = sqlx::query!(
        r#"SELECT ch.id AS channel, s.id AS space, c.current_era
           FROM space.spaces s JOIN space.channels ch ON ch.space_id = s.id JOIN club.clubs c ON c.id = s.club_id
           WHERE s.club_id = $1 AND s.archived_at IS NULL AND s.read_level <> 'GROUPS'
             AND ch.type = 'CHAT' AND ch.archived_at IS NULL
           ORDER BY s.position, s.id, ch.position, ch.id LIMIT 1"#,
        a.club
    )
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(());
    };
    let nonce = name_uuid(conn, &a.nonce_name).await?;
    if by_nonce(conn, room.channel, a.about, nonce).await?.is_some() {
        return Ok(());
    }
    let id = sqlx::query_scalar!(
        "INSERT INTO chat.messages (channel_id, space_id, club_id, author_id, era, body, media_ids, client_nonce,
                                    created_at, system_kind)
         VALUES ($1, $2, $3, $4, $5, $6, '{}', $7, $8, $9) RETURNING id",
        room.channel,
        room.space,
        a.club,
        a.about,
        room.current_era,
        a.body,
        nonce,
        micros(now),
        a.kind
    )
    .fetch_one(&mut *conn)
    .await?;
    let row = rows(conn, &[id]).await?.remove(&id).ok_or(Refusal::MessageNotFound)?;
    tell(conn, files, a.about, row, "message.created", now).await?;
    Ok(())
}

/// Java's `UUID.nameUUIDFromBytes`: the name's MD5 (from PostgreSQL, the one MD5 at hand), marked version 3, IETF variant.
async fn name_uuid(conn: &mut PgConnection, name: &str) -> Result<Uuid, sqlx::Error> {
    let digest = sqlx::query_scalar!(r#"SELECT decode(md5(convert_to($1, 'UTF8')), 'hex') AS "d!""#, name)
        .fetch_one(&mut *conn)
        .await?;
    let mut bytes: [u8; 16] = digest.try_into().map_err(|_| sqlx::Error::Protocol("md5 isn't 16 bytes".into()))?;
    bytes[6] = (bytes[6] & 0x0f) | 0x30;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(Uuid::from_bytes(bytes))
}

/// A message and its channel's access for `me`.
async fn message(conn: &mut PgConnection, actor: Actor, id: i64) -> Result<(Row, ChannelAccess), Error> {
    let m = rows(conn, &[id]).await?.remove(&id).ok_or(Refusal::MessageNotFound)?;
    let access = access(conn, m.channel_id, actor).await?;
    Ok((m, access))
}

/// Edit my message's text.
pub async fn edit(
    conn: &mut PgConnection,
    files: Files<'_>,
    actor: Actor,
    id: i64,
    body: &str,
    now: OffsetDateTime,
) -> Result<ChatMessageView, Error> {
    let (m, access) = message(conn, actor, id).await?;
    let access = writable(access)?;
    if !access.is_current_era(m.era) {
        return Err(Refusal::HistoryReadOnly.into());
    }
    if m.author_id != actor.user || m.deleted_at.is_some() || m.system_kind.is_some() {
        return Err(Refusal::CannotEdit.into());
    }
    let text = domain::text::java_strip(body);
    if text.is_empty() {
        return Err(Refusal::EmptyEdit.into());
    }
    sqlx::query!("UPDATE chat.messages SET body = $2, edited_at = $3 WHERE id = $1", id, text, micros(now))
        .execute(&mut *conn)
        .await?;
    let row = rows(conn, &[id]).await?.remove(&id).ok_or(Refusal::MessageNotFound)?;
    tell(conn, files, actor.user, row, "message.updated", now).await
}

/// Delete a message: mine (while I may write here, never a system line), or anyone's as a moderator.
pub async fn delete(
    conn: &mut PgConnection,
    files: Files<'_>,
    actor: Actor,
    id: i64,
    now: OffsetDateTime,
) -> Result<ChatMessageView, Error> {
    let (m, access) = message(conn, actor, id).await?;
    let access = readable(access)?;
    let author = m.author_id == actor.user && access.can_write && m.system_kind.is_none();
    if !author && !access.can_moderate {
        return Err(Refusal::CannotDelete.into());
    }
    if !access.is_current_era(m.era) {
        return Err(Refusal::HistoryReadOnly.into());
    }
    sqlx::query!(
        "UPDATE chat.messages SET deleted_at = $2, deleted_by = $3 WHERE id = $1 AND deleted_at IS NULL",
        id,
        micros(now),
        actor.user
    )
    .execute(&mut *conn)
    .await?;
    let row = rows(conn, &[id]).await?.remove(&id).ok_or(Refusal::MessageNotFound)?;
    tell(conn, files, actor.user, row, "message.deleted", now).await
}

/// React with one emoji (or the club's own `:name:`), or take it back.
pub async fn react(
    conn: &mut PgConnection,
    files: Files<'_>,
    actor: Actor,
    id: i64,
    emoji: &str,
    add: bool,
    now: OffsetDateTime,
) -> Result<ChatMessageView, Error> {
    let custom = emoji::token_name(emoji).is_some();
    if !custom && !domain::emoji::is_single(emoji) {
        return Err(Refusal::ReactionInvalid.into());
    }
    let (m, access) = message(conn, actor, id).await?;
    let access = writable(access)?;
    if !access.is_current_era(m.era) {
        return Err(Refusal::HistoryReadOnly.into());
    }
    if m.system_kind.is_some() || m.deleted_at.is_some() {
        return Err(Refusal::CannotReact.into());
    }
    if add && custom && !emoji::exists(conn, Some(access.club), emoji).await? {
        return Err(Error::Named(crate::Named {
            code: "REACTION_INVALID",
            status: 400,
            detail: format!("This club has no emoji called {emoji}."),
        }));
    }
    if add {
        sqlx::query!(
            "INSERT INTO chat.reactions (message_id, user_id, emoji, created_at) VALUES ($1, $2, $3, $4)
             ON CONFLICT DO NOTHING",
            id,
            actor.user,
            emoji,
            now
        )
        .execute(&mut *conn)
        .await?;
    } else {
        sqlx::query!(
            "DELETE FROM chat.reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3",
            id,
            actor.user,
            emoji
        )
        .execute(&mut *conn)
        .await?;
    }
    // #1688: the shared copy, as message.updated has it; each reader refetches the counts as they may see them (GET
    // /api/messages/{messageId}). New clients read only id and channelId; an older tab replaces the message with it.
    tell(conn, files, actor.user, m, "message.reactions", now).await
}

/// One message as the reader may see it (#1688: a reaction push's refetch): its channel readable, reactions without
/// the people blocked either way. Gone, unreadable or not a chat's: 404 `MESSAGE_NOT_FOUND` alike.
///
/// # Errors
/// `MESSAGE_NOT_FOUND`; the database's.
pub async fn one(
    conn: &mut PgConnection,
    files: Files<'_>,
    actor: Actor,
    id: i64,
    now: OffsetDateTime,
) -> Result<ChatMessageView, Error> {
    let Some(m) = rows(conn, &[id]).await?.remove(&id) else { return Err(Refusal::MessageNotFound.into()) };
    let readable = clubs::spaces::channel(conn, m.channel_id, actor)
        .await?
        .is_some_and(|access| access.is(ChannelKind::Chat) && access.can_read);
    if !readable {
        return Err(Refusal::MessageNotFound.into());
    }
    mine(conn, files, actor.user, m, now).await
}

/// I'm typing: everyone with the channel open but me and anyone blocked either way is told, at most once every 2 s
/// (across every instance), unless I'm Invisible or don't show typing (#1334).
pub async fn typing(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    actor: Actor,
    channel: Uuid,
    now: OffsetDateTime,
) -> Result<(), Error> {
    writable(chat(conn, channel, actor).await?)?;
    let me = actor.user;
    let mut redis = redis.clone();
    let first: Option<String> = redis::cmd("SET")
        .arg(format!("typing:{me}:{channel}"))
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
    let except = blocks.mine.iter().chain(blocks.theirs.iter()).copied().chain([me]);
    let push = Push::to_subscribers_of(
        topic(channel),
        except,
        QUEUE,
        "chat.typing",
        json!({ "channelId": channel, "user": person }),
    );
    let _ = realtime::publish_ephemeral(&mut redis, crate::messages::channel(), &push).await;
    Ok(())
}
