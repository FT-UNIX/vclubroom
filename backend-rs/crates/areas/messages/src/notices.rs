//! What conversations tell people, in Java's words (contract-tested): a new message, a mention in a group, being
//! invited back into a group, being removed from one. Asked through `notify::request` in the change's transaction,
//! so a rolled-back send tells nobody. Reading clears them (#1378).

use notify::{Draft, Request, Type};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::conversations::{self, Conversation};

/// Someone reading the conversation right now isn't told about a new message in it.
pub const READING: time::Duration = time::Duration::minutes(1);

fn group_name(title: Option<&str>) -> &str {
    title.unwrap_or("a group conversation")
}

async fn ask(conn: &mut PgConnection, draft: Draft, to: Uuid, actor: Option<Uuid>) -> Result<(), sqlx::Error> {
    notify::request(&mut *conn, &Request { draft, recipients: vec![to], actor_id: actor, through_busy: false }).await
}

/// `author` sent message `message`: each recipient not reading it now gets "new messages" (one per conversation until
/// they read on), and a mention first when they're mentioned (in groups, never across a block).
pub(crate) async fn sent(
    conn: &mut PgConnection,
    c: &Conversation,
    author: Uuid,
    message: i64,
    recipients: &[Uuid],
    mentioned: &[Uuid],
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    if recipients.is_empty() {
        return Ok(());
    }
    let sender = conversations::name(conn, author).await?;
    let title = if c.is_group() {
        format!("{sender} wrote in {}", group_name(c.title.as_deref()))
    } else {
        format!("{sender} sent you a message")
    };
    let states = sqlx::query!(
        "SELECT user_id, last_read_message_id, last_read_at FROM conversation.participants
         WHERE conversation_id = $1 AND user_id = ANY($2) AND left_at IS NULL",
        c.id,
        recipients
    )
    .fetch_all(&mut *conn)
    .await?;
    let blocked = identity::blocked_either_way(&mut *conn, author).await?;
    let link = format!("/messages/{}", c.id);
    let data = json!({ "conversationId": c.id });
    for s in states {
        if s.last_read_at.is_some_and(|at| at > now - READING) {
            continue;
        }
        if mentioned.contains(&s.user_id) && !blocked.contains(&s.user_id) {
            let draft = Draft {
                kind: Type::DirectMessageMention,
                title: format!("{sender} mentioned you in {}", group_name(c.title.as_deref())),
                body: Some("Open the conversation to read it.".to_owned()),
                link: Some(link.clone()),
                data: data.clone(),
                dedup_key: format!("DIRECT_MESSAGE_MENTION:{message}"),
            };
            ask(conn, draft, s.user_id, Some(author)).await?;
        }
        let draft = Draft {
            kind: Type::NewDirectMessage,
            title: title.clone(),
            body: Some("Open the conversation to read it.".to_owned()),
            link: Some(link.clone()),
            data: data.clone(),
            dedup_key: format!("NEW_DIRECT_MESSAGE:{}:{}", c.id, s.last_read_message_id.unwrap_or(0)),
        };
        ask(conn, draft, s.user_id, Some(author)).await?;
    }
    Ok(())
}

/// `person` was invited back into group `c` by `by` (invitation `invite`).
pub(crate) async fn invited(
    conn: &mut PgConnection,
    c: &Conversation,
    invite: Uuid,
    by: Uuid,
    person: Uuid,
) -> Result<(), sqlx::Error> {
    let draft = Draft {
        kind: Type::GroupInvited,
        title: format!(
            "{} wants to add you back to {}", // NT-T8: no full stop
            conversations::name(conn, by).await?,
            group_name(c.title.as_deref())
        ),
        body: None,
        link: Some(format!("/messages?invite={invite}")),
        data: json!({ "inviteId": invite, "conversationId": c.id }),
        dedup_key: format!("GROUP_INVITED:{invite}"),
    };
    ask(conn, draft, person, Some(by)).await
}

/// `person` was removed from group `c`; who did it isn't said, and no block keeps it from them.
pub(crate) async fn removed(conn: &mut PgConnection, c: &Conversation, person: Uuid) -> Result<(), sqlx::Error> {
    let draft = Draft {
        kind: Type::GroupRemoved,
        title: format!("You were removed from {}", group_name(c.title.as_deref())), // NT-T8: no full stop
        body: None,
        link: Some("/messages".to_owned()), // the conversation's read-only view, its landing, is #1635
        data: json!({ "conversationId": c.id }),
        dedup_key: format!("GROUP_REMOVED:{}:{person}:{}", c.id, uuid::Uuid::new_v4()),
    };
    ask(conn, draft, person, None).await
}

/// #1378: I read up to `position`; the notices it covers are read.
pub(crate) async fn read(
    conn: &mut PgConnection,
    me: Uuid,
    conversation: Uuid,
    position: i64,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    notify::inbox::read_conversation(conn, me, conversation, position, now).await?;
    Ok(())
}
