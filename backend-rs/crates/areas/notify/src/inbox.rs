//! My inbox (notification.md §6), Java's `NotificationQueryService`: in-app notifications newest first, the unread
//! count, marking as read. Nobody reads or marks someone else's.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Serialize;
use sqlx::PgConnection;
use std::collections::HashMap;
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

/// NX-3: one wording for what's gone and what I can no longer read.
pub const POST_GONE: &str = "This post isn't available.";
pub const EVENT_GONE: &str = "This event isn't available.";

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
    // #1482 (iii): where a notice's words come from (a forum post's space, an event's), so they show only while I can
    // read it: after leaving, being removed or losing access to the space, the notice keeps its place but not its words.
    let mut rows = sqlx::query!(
        r#"SELECT n.id, n.type AS kind, n.title, n.body, n.link, n.read_at, n.created_at,
                  COALESCE(p.space_id, e.space_id) AS space, COALESCE(p.club_id, e.club_id) AS club,
                  (SELECT coalesce(nullif(btrim(u.display_name), ''), u.handle) FROM forum.comments m
                   JOIN identity.users u ON u.id = m.author_id
                   WHERE n.type = 'NEW_COMMENT' AND n.dedup_key = 'NEW_COMMENT:' || m.id::text) AS "commenter?"
           FROM notification.notifications n
           LEFT JOIN forum.posts p ON n.type IN ('NEW_POST', 'NEW_COMMENT', 'NEW_REPLY')
                                  AND p.id = CAST(n.data ->> 'postId' AS uuid)
           LEFT JOIN calendar.events e ON n.type LIKE 'EVENT\_%' AND e.id = CAST(n.data ->> 'eventId' AS uuid)
           WHERE n.recipient_id = $1 AND n.in_app AND (NOT $2 OR n.read_at IS NULL)
             AND (n.created_at < $3 OR (n.created_at = $3 AND n.id < $4))
           ORDER BY n.created_at DESC, n.id DESC
           LIMIT $5"#,
        me,
        unread_only,
        after.at,
        after.id,
        limit + 1
    )
    .fetch_all(&mut *conn)
    .await?;
    let more = i64::try_from(rows.len()).unwrap_or(i64::MAX) > limit;
    rows.truncate(usize::try_from(limit).unwrap_or(usize::MAX));
    let next_cursor = more.then(|| rows.last().map(|r| Cursor { at: r.created_at, id: r.id }.encode())).flatten();
    let mut spaces: Vec<Uuid> = rows.iter().filter_map(|r| r.space).collect();
    spaces.sort_unstable();
    spaces.dedup();
    let readable = clubs::spaces::readable(&mut *conn, &spaces, clubs::Actor { user: me, admin: false }).await?;
    let unreadable: Vec<Uuid> =
        rows.iter().filter(|r| r.space.is_some_and(|s| !readable.contains(&s))).filter_map(|r| r.club).collect();
    let names = if unreadable.is_empty() { HashMap::new() } else { clubs::find_many(&mut *conn, &unreadable).await? };
    let items = rows
        .into_iter()
        .map(|r| {
            let hidden = r.space.is_some_and(|s| !readable.contains(&s));
            // NX-3: a post I can no longer read reads as one that's gone, so it never says it still exists (the
            // design lead, 2026-12-14): "A post in Chess Club", "This post isn't available."; never "New post…"
            // The code review on #1482: every kind whose words come from a space, not only posts (the design lead's words)
            let club = r.club.and_then(|c| names.get(&c)).map(|c| c.name.as_str());
            let place = |what: &str| club.map_or_else(|| what.to_owned(), |c| format!("{what} in {c}"));
            let (title, body) = match (hidden, r.kind.as_str()) {
                (true, "NEW_POST") => (place("A post"), Some(POST_GONE.to_owned())),
                (true, kind) if kind.starts_with("EVENT_") => (place("An event"), Some(EVENT_GONE.to_owned())),
                // NT-1's T1 quotes the post's title: it goes; who commented stays (it's theirs to see)
                (true, "NEW_COMMENT") => (
                    format!("{} commented on {}", r.commenter.as_deref().unwrap_or("Someone"), place("a post")),
                    Some(POST_GONE.to_owned()),
                ),
                (true, _) => (r.title.clone(), None), // a reply names no post
                (false, _) => (r.title.clone(), r.body.clone()),
            };
            (r, title, body)
        })
        .map(|(r, title, body)| View {
            id: r.id,
            kind: r.kind,
            title,
            body,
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

/// #1482: the notices made from one source get a new title, their words unchanged (a comment's, when its post is
/// renamed). Their pushes not sent yet are dropped, as [`rewrite`]'s: the old title quotes the post's old title, which
/// the edit may have removed, and it mustn't still reach a lock screen (the code review). The count retitled.
///
/// # Errors
/// The database's.
pub async fn retitle(conn: &mut PgConnection, dedup_key: &str, title: &str) -> Result<u64, sqlx::Error> {
    let done = sqlx::query!("UPDATE notification.notifications SET title = $2 WHERE dedup_key = $1", dedup_key, title)
        .execute(&mut *conn)
        .await?;
    sqlx::query!(
        "DELETE FROM notification.push_deliveries
         WHERE sent_at IS NULL AND notification_id IN (SELECT id FROM notification.notifications WHERE dedup_key = $1)",
        dedup_key
    )
    .execute(&mut *conn)
    .await?;
    Ok(done.rows_affected())
}

/// #1482: the stored notices made from one source (its dedup key, as `NEW_POST:<post>`) say what it says now: a new
/// title when given, and the excerpt. Their pushes not sent yet are dropped; queued emails check their source when
/// they go (#541). The count rewritten.
///
/// # Errors
/// The database's.
pub async fn rewrite(
    conn: &mut PgConnection,
    dedup_key: &str,
    title: Option<&str>,
    excerpt: &str,
) -> Result<u64, sqlx::Error> {
    let done = sqlx::query!(
        "UPDATE notification.notifications SET title = COALESCE($2, title), body = $3 WHERE dedup_key = $1",
        dedup_key,
        title,
        excerpt
    )
    .execute(&mut *conn)
    .await?;
    // The code review: a push not sent yet would still say the old words, and rewriting its payload could put the new
    // ones on a lock screen that hides message text; it doesn't go (the bell keeps the notice, rewritten)
    sqlx::query!(
        "DELETE FROM notification.push_deliveries
         WHERE sent_at IS NULL AND notification_id IN (SELECT id FROM notification.notifications WHERE dedup_key = $1)",
        dedup_key
    )
    .execute(&mut *conn)
    .await?;
    Ok(done.rows_affected())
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
