//! What a report about a chat message or a direct message shows (#598 F3, Java's `ChatContent.message` and
//! `ConversationContent`): where it is, who wrote it, an excerpt, and the whole of it as it is now (#1237).

use std::collections::HashMap;

use domain::text::{java_len, java_strip};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// A club chat message as moderation reads it. Deleted: no excerpt, no text, no pictures. `removed` (#365 F365-1):
/// deleted by someone other than its author, a moderator.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatMessage {
    pub club: Uuid,
    pub channel: Uuid,
    pub author: Uuid,
    pub excerpt: Option<String>,
    pub deleted: bool,
    pub text: Option<String>,
    pub media: Vec<Uuid>,
    pub edited_at: Option<OffsetDateTime>,
    pub removed: bool,
}

/// A direct message as moderation reads it (E27-S04); only its author deletes one, so it is never `removed`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectMessage {
    pub conversation: Uuid,
    pub author: Uuid,
    pub excerpt: Option<String>,
    pub deleted: bool,
    pub text: Option<String>,
    pub media: Vec<Uuid>,
    pub edited_at: Option<OffsetDateTime>,
}

/// 200 UTF-16 units at most, the 200th "…" when cut (Java's `substring(0, 199) + "…"`).
fn cut(text: &str) -> String {
    if java_len(text) <= 200 {
        return text.to_owned();
    }
    let mut out = String::new();
    let mut units = 0;
    for c in text.chars() {
        if units + c.len_utf16() > 199 {
            break;
        }
        units += c.len_utf16();
        out.push(c);
    }
    out.push('…');
    out
}

/// Java's `\s+` as one space, then `strip()`.
fn flat(text: &str) -> String {
    let joined =
        text.split([' ', '\t', '\n', '\x0b', '\x0c', '\r']).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    java_strip(&joined).to_owned()
}

/// A club chat message, deleted ones included (system messages too, as Java's).
///
/// # Errors
/// The database's.
pub async fn chat_message(conn: &mut PgConnection, id: i64) -> Result<Option<ChatMessage>, sqlx::Error> {
    let m = sqlx::query!(
        "SELECT club_id, channel_id, author_id, body, media_ids, edited_at, deleted_at, deleted_by
         FROM chat.messages WHERE id = $1",
        id
    )
    .fetch_optional(conn)
    .await?;
    Ok(m.map(|m| {
        let deleted = m.deleted_at.is_some();
        let body = m.body;
        ChatMessage {
            club: m.club_id,
            channel: m.channel_id,
            author: m.author_id,
            excerpt: (!deleted).then(|| cut(&flat(&body))),
            deleted,
            text: (!deleted).then_some(body),
            media: if deleted { Vec::new() } else { m.media_ids },
            edited_at: m.edited_at,
            removed: deleted && m.deleted_by.is_some_and(|by| by != m.author_id),
        }
    }))
}

/// A direct message; a system line ("Ana joined") is nothing to report. Mentions read "@login" in the excerpt.
///
/// # Errors
/// The database's.
pub async fn direct_message(conn: &mut PgConnection, id: i64) -> Result<Option<DirectMessage>, sqlx::Error> {
    let Some(m) = sqlx::query!(
        "SELECT conversation_id, author_id, body, media_ids, edited_at, deleted_at, system
         FROM conversation.messages WHERE id = $1",
        id
    )
    .fetch_optional(&mut *conn)
    .await?
    .filter(|m| !m.system) else {
        return Ok(None);
    };
    let deleted = m.deleted_at.is_some();
    let excerpt = if deleted {
        None
    } else {
        let mentioned = crate::rules::mentions(&m.body);
        let plain = if mentioned.is_empty() {
            m.body.clone()
        } else {
            let logins: HashMap<Uuid, String> =
                identity::summaries(&mut *conn, &mentioned).await?.into_iter().map(|(id, u)| (id, u.login)).collect();
            crate::rules::plain(&m.body, &logins)
        };
        Some(cut(&plain))
    };
    Ok(Some(DirectMessage {
        conversation: m.conversation_id,
        author: m.author_id,
        excerpt,
        deleted,
        text: (!deleted).then_some(m.body),
        media: if deleted { Vec::new() } else { m.media_ids },
        edited_at: m.edited_at,
    }))
}

/// Whether someone is in a conversation now (not having left it).
///
/// # Errors
/// The database's.
pub async fn is_participant(conn: &mut PgConnection, conversation: Uuid, user: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM conversation.participants
                          WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL) AS "is!""#,
        conversation,
        user
    )
    .fetch_one(conn)
    .await
}

#[cfg(test)]
mod tests {
    use super::{cut, flat};

    #[test]
    fn excerpts_cut_at_200_and_chat_flattens() {
        assert_eq!(flat(" a\n\tb  c "), "a b c");
        assert_eq!(cut(&"x".repeat(200)), "x".repeat(200));
        assert_eq!(cut(&"x".repeat(201)), format!("{}…", "x".repeat(199)));
    }
}
