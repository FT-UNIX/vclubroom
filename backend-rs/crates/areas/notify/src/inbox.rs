//! My inbox (notification.md §6), Java's `NotificationQueryService`: in-app notifications newest first, the unread
//! count, marking as read. Nobody reads or marks someone else's.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use time::macros::datetime;
use uuid::Uuid;

use crate::dispatch::View;

/// Java's `TimeCursor`: base64url, without padding, of `<instant>|<id>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cursor {
    pub at: OffsetDateTime,
    pub id: Uuid,
}

impl Cursor {
    /// "Newer than any notification": where the first page starts.
    pub const FIRST: Self = Self { at: datetime!(9999-12-31 23:59:59 UTC), id: Uuid::max() };

    #[must_use]
    pub fn encode(self) -> String {
        URL_SAFE_NO_PAD.encode(format!("{}|{}", platform::instant::format(self.at), self.id))
    }

    #[must_use]
    pub fn decode(token: &str) -> Option<Self> {
        let raw = String::from_utf8(URL_SAFE_NO_PAD.decode(token.trim_end_matches('=')).ok()?).ok()?;
        let (at, id) = raw.split_once('|')?;
        Some(Self { at: platform::instant::parse(at)?, id: Uuid::parse_str(id).ok()? })
    }
}

/// Java's `CursorPage`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<View>,
    pub next_cursor: Option<String>,
}

/// Up to `limit` in-app notifications older than `after`, newest first.
///
/// # Errors
/// A database error.
pub async fn page(
    conn: &mut PgConnection,
    me: Uuid,
    unread_only: bool,
    after: Cursor,
    limit: i64,
) -> Result<Page, sqlx::Error> {
    let mut rows = sqlx::query!(
        r#"SELECT id, type AS kind, title, body, link, read_at, created_at FROM notification.notifications
           WHERE recipient_id = $1 AND in_app AND (NOT $2 OR read_at IS NULL)
             AND (created_at < $3 OR (created_at = $3 AND id < $4))
           ORDER BY created_at DESC, id DESC
           LIMIT $5"#,
        me,
        unread_only,
        after.at,
        after.id,
        limit + 1
    )
    .fetch_all(conn)
    .await?;
    let more = i64::try_from(rows.len()).unwrap_or(i64::MAX) > limit;
    rows.truncate(usize::try_from(limit).unwrap_or(usize::MAX));
    let next_cursor = more.then(|| rows.last().map(|r| Cursor { at: r.created_at, id: r.id }.encode())).flatten();
    let items = rows
        .into_iter()
        .map(|r| View {
            id: r.id,
            kind: r.kind,
            title: r.title,
            body: r.body,
            link: r.link,
            read: r.read_at.is_some(),
            created_at: r.created_at,
        })
        .collect();
    Ok(Page { items, next_cursor })
}

/// # Errors
/// A database error.
pub async fn unread_count(conn: &mut PgConnection, me: Uuid) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM notification.notifications WHERE recipient_id = $1 AND in_app AND read_at IS NULL"#,
        me
    )
    .fetch_one(conn)
    .await
}

/// Only my own: someone else's id changes nothing (and says nothing either).
///
/// # Errors
/// A database error.
pub async fn mark_read(conn: &mut PgConnection, me: Uuid, id: Uuid, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE notification.notifications SET read_at = $3 WHERE id = $1 AND recipient_id = $2 AND read_at IS NULL",
        id,
        me,
        now
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// # Errors
/// A database error.
pub async fn mark_all_read(conn: &mut PgConnection, me: Uuid, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE notification.notifications SET read_at = $2 WHERE recipient_id = $1 AND in_app AND read_at IS NULL",
        me,
        now
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// #1378 (NT-10): I read conversation `conversation` up to message `position`, so its message notices that this
/// covers are read: a mention whose message I've reached, and "new messages" notices once no unread message from
/// someone else written before it remains. A pending email for them isn't sent any more (EW-1). The bell is told
/// (`notifications.read` with the ids). One statement for any number of notices.
///
/// # Errors
/// A database error.
pub async fn read_conversation(
    conn: &mut PgConnection,
    me: Uuid,
    conversation: Uuid,
    position: i64,
    now: OffsetDateTime,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let ids = sqlx::query_scalar!(
        r#"UPDATE notification.notifications n
           SET read_at = $4, email_requested = n.email_requested AND n.email_sent_at IS NOT NULL
           WHERE n.recipient_id = $1 AND n.read_at IS NULL AND n.data->>'conversationId' = $2::uuid::text
             AND ((n.type = 'DIRECT_MESSAGE_MENTION' AND split_part(n.dedup_key, ':', 2)::bigint <= $3)
                  OR (n.type = 'NEW_DIRECT_MESSAGE' AND NOT EXISTS (
                        SELECT 1 FROM conversation.messages m
                        WHERE m.conversation_id = $2 AND m.id > $3 AND m.author_id <> $1 AND NOT m.system
                          AND m.deleted_at IS NULL AND m.created_at <= n.created_at)))
           RETURNING n.id"#,
        me,
        conversation,
        position,
        now
    )
    .fetch_all(&mut *conn)
    .await?;
    if !ids.is_empty() {
        let push = platform::realtime::Push::to_user(
            me,
            "/queue/notifications",
            "notifications.read",
            serde_json::json!({ "ids": ids }),
        );
        platform::realtime::queue(&mut *conn, &push).await?;
    }
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursors_round_trip_as_java_s() {
        let id = Uuid::parse_str("0190f0e4-0000-7000-8000-000000000001").unwrap();
        let cursor = Cursor { at: datetime!(2026-12-08 10:00:00.1234 UTC), id };
        assert_eq!(Cursor::decode(&cursor.encode()), Some(cursor));
        assert_eq!(Cursor::decode("not a cursor"), None);
    }
}
