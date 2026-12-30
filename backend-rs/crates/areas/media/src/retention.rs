//! #1227 (R8A-1, R8A-2): what /privacy promises about deleted things. Once a day, messages, posts and comments deleted
//! more than [`KEEP_DELETED`] ago lose their text and files; the row stays, so threads, replies and counts still make
//! sense ("deleted"). Their files go back to unattached, and the orphan cleanup deletes them from storage
//! ([`crate::uploads::clean_up_orphans`]) unless something not deleted still shows them. Notifications older than
//! [`KEEP_NOTIFICATIONS`] are removed, and reports decided over [`KEEP_REPORTED`] ago lose their copy of what was
//! reported (#1534). Every step is idempotent: a purged row has no text or files left to find.
//!
//! #1250: anything an open report points at keeps its text and files until the report is decided, so moderators
//! never judge a report whose evidence the purge removed; the next run after it closes purges it.

use serde::Serialize;
use sqlx::PgPool;
use std::future::Future;
use std::time::Duration;
use time::OffsetDateTime;
use uuid::Uuid;

/// How long a deleted message, post or comment keeps its text and files (/privacy: "erased after 30 days").
pub const KEEP_DELETED: time::Duration = time::Duration::days(30);
/// How long a notification is kept (/privacy: "removed after 90 days").
pub const KEEP_NOTIFICATIONS: time::Duration = time::Duration::days(90);
/// #1546: "Can't log in" requests are counted for a day; their rows hold the email in the clear, so they go after two.
pub const KEEP_CANT_LOG_IN: time::Duration = time::Duration::days(2);
/// #1534 (owner): how long a decided report keeps the reported text and picture; the report row itself stays.
pub const KEEP_REPORTED: time::Duration = time::Duration::days(90);
/// #1531, #1080: what a moderator removed keeps its words and files this long after the removal, so it can be put back
/// (#1572), unless a report about it is still open; then it goes as a deletion does.
pub const KEEP_REMOVED: time::Duration = time::Duration::days(90);
/// Rows per statement, so one run never holds many locks at once.
const BATCH: i64 = 500;
/// The first run after a start (deploys are more frequent than a day), then once a day.
const FIRST_AFTER: Duration = Duration::from_mins(10);
const EVERY: Duration = Duration::from_hours(24);

/// What one run purged: rows per place, and files handed to the orphan cleanup.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Purged {
    pub club_chat: u64,
    pub conversations: u64,
    pub forum_posts: u64,
    pub forum_comments: u64,
    pub community_posts: u64,
    pub community_rooms: u64,
    pub notifications: u64,
    pub cant_log_in_requests: u64,
    pub reports: u64,
    /// #1482: notices about a post or comment deleted over [`KEEP_DELETED`] ago, made neutral (a backstop).
    pub notices: u64,
    pub files: u64,
}

impl Purged {
    #[must_use]
    pub fn rows(&self) -> u64 {
        self.club_chat
            + self.conversations
            + self.forum_posts
            + self.forum_comments
            + self.community_posts
            + self.community_rooms
            + self.notifications
            + self.cant_log_in_requests
            + self.reports
            + self.notices
    }
}

/// One run, as of `now`.
pub async fn purge(pool: &PgPool, now: OffsetDateTime) -> Result<Purged, sqlx::Error> {
    let cutoff = now - KEEP_DELETED;
    let mut files: Vec<Uuid> = Vec::new();
    let mut purged = Purged {
        club_chat: chat_messages(pool, cutoff, &mut files).await?,
        conversations: conversation_messages(pool, cutoff, &mut files).await?,
        forum_posts: forum_posts(pool, cutoff, &mut files).await?,
        forum_comments: forum_comments(pool, cutoff).await?,
        community_posts: community_posts(pool, cutoff, now - KEEP_REMOVED, &mut files).await?,
        community_rooms: community_rooms(pool, cutoff, now - KEEP_REMOVED, &mut files).await?,
        notifications: old_notifications(pool, now - KEEP_NOTIFICATIONS).await?,
        cant_log_in_requests: old_cant_log_in_requests(pool, now - KEEP_CANT_LOG_IN).await?,
        reports: decided_reports(pool, now - KEEP_REPORTED).await?,
        notices: gone_content_notices(pool, cutoff).await?,
        files: 0,
    };
    files.sort_unstable();
    files.dedup();
    if !files.is_empty() {
        purged.files = release(pool, &files).await?;
    }
    Ok(purged)
}

async fn chat_messages(pool: &PgPool, cutoff: OffsetDateTime, files: &mut Vec<Uuid>) -> Result<u64, sqlx::Error> {
    let mut count = 0;
    loop {
        let r = sqlx::query!(
            r#"WITH gone AS (
                   SELECT id, media_ids FROM chat.messages
                   WHERE deleted_at < $1 AND (body <> '' OR cardinality(media_ids) > 0)
                     AND NOT EXISTS (SELECT 1 FROM report.reports r WHERE r.status = 'OPEN' AND r.target_type = 'MESSAGE' AND r.target_id = messages.id::text)
                   ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED),
               blanked AS (
                   UPDATE chat.messages m SET body = '', media_ids = '{}' FROM gone WHERE m.id = gone.id RETURNING m.id)
               SELECT (SELECT count(*) FROM blanked) AS "rows!",
                      coalesce((SELECT array_agg(f) FROM gone, unnest(gone.media_ids) f), '{}') AS "files!: Vec<Uuid>""#,
            cutoff,
            BATCH
        )
        .fetch_one(pool)
        .await?;
        count += r.rows.cast_unsigned();
        files.extend(r.files);
        if r.rows < BATCH {
            break;
        }
    }
    Ok(count)
}

async fn conversation_messages(
    pool: &PgPool,
    cutoff: OffsetDateTime,
    files: &mut Vec<Uuid>,
) -> Result<u64, sqlx::Error> {
    let mut count = 0;
    loop {
        let r = sqlx::query!(
            r#"WITH gone AS (
                   SELECT id, media_ids FROM conversation.messages
                   WHERE deleted_at < $1 AND (body <> '' OR cardinality(media_ids) > 0)
                     AND NOT EXISTS (SELECT 1 FROM report.reports r WHERE r.status = 'OPEN' AND r.target_type = 'DIRECT_MESSAGE' AND r.target_id = messages.id::text)
                   ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED),
               blanked AS (
                   UPDATE conversation.messages m SET body = '', media_ids = '{}' FROM gone WHERE m.id = gone.id
                   RETURNING m.id)
               SELECT (SELECT count(*) FROM blanked) AS "rows!",
                      coalesce((SELECT array_agg(f) FROM gone, unnest(gone.media_ids) f), '{}') AS "files!: Vec<Uuid>""#,
            cutoff,
            BATCH
        )
        .fetch_one(pool)
        .await?;
        count += r.rows.cast_unsigned();
        files.extend(r.files);
        if r.rows < BATCH {
            break;
        }
    }
    Ok(count)
}

async fn forum_posts(pool: &PgPool, cutoff: OffsetDateTime, files: &mut Vec<Uuid>) -> Result<u64, sqlx::Error> {
    let mut count = 0;
    loop {
        let r = sqlx::query!(
            r#"WITH gone AS (
                   SELECT id FROM forum.posts p
                   WHERE deleted_at < $1
                     AND (body <> '' OR title IS NOT NULL OR EXISTS (SELECT 1 FROM forum.post_media pm WHERE pm.post_id = p.id))
                     AND NOT EXISTS (SELECT 1 FROM report.reports r WHERE r.status = 'OPEN' AND r.target_type = 'POST' AND r.target_id = p.id::text)
                   ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED),
               unlinked AS (
                   DELETE FROM forum.post_media pm USING gone WHERE pm.post_id = gone.id RETURNING pm.media_id),
               blanked AS (
                   UPDATE forum.posts p SET body = '', title = NULL, version = p.version + 1 FROM gone WHERE p.id = gone.id RETURNING p.id)
               SELECT (SELECT count(*) FROM blanked) AS "rows!",
                      coalesce((SELECT array_agg(media_id) FROM unlinked), '{}') AS "files!: Vec<Uuid>""#,
            cutoff,
            BATCH
        )
        .fetch_one(pool)
        .await?;
        count += r.rows.cast_unsigned();
        files.extend(r.files);
        if r.rows < BATCH {
            break;
        }
    }
    Ok(count)
}

async fn forum_comments(pool: &PgPool, cutoff: OffsetDateTime) -> Result<u64, sqlx::Error> {
    let mut count = 0;
    loop {
        let rows = sqlx::query_scalar!(
            r#"WITH gone AS (
                   SELECT id FROM forum.comments WHERE deleted_at < $1 AND body <> ''
                     AND NOT EXISTS (SELECT 1 FROM report.reports r WHERE r.status = 'OPEN' AND r.target_type = 'COMMENT' AND r.target_id = comments.id::text)
                   ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED),
               blanked AS (UPDATE forum.comments c SET body = '' FROM gone WHERE c.id = gone.id RETURNING c.id)
               SELECT count(*) AS "rows!" FROM blanked"#,
            cutoff,
            BATCH
        )
        .fetch_one(pool)
        .await?;
        count += rows.cast_unsigned();
        if rows < BATCH {
            break;
        }
    }
    Ok(count)
}

async fn community_posts(
    pool: &PgPool,
    cutoff: OffsetDateTime,
    removed_cutoff: OffsetDateTime,
    files: &mut Vec<Uuid>,
) -> Result<u64, sqlx::Error> {
    let mut count = 0;
    loop {
        let r = sqlx::query!(
            r#"WITH gone AS (
                   SELECT id, media_ids FROM community.posts
                   WHERE (deleted_at < $1 OR hidden_at < $3) AND (body <> '' OR cardinality(media_ids) > 0 OR hidden_reason IS NOT NULL OR hidden_note IS NOT NULL)
                     AND NOT EXISTS (SELECT 1 FROM report.reports r WHERE r.status = 'OPEN' AND r.target_type = 'COMMUNITY_POST' AND r.target_id = posts.id::text)
                   ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED),
               blanked AS (
                   UPDATE community.posts p SET body = '', media_ids = '{}', hidden_reason = NULL, hidden_note = NULL FROM gone WHERE p.id = gone.id RETURNING p.id)
               SELECT (SELECT count(*) FROM blanked) AS "rows!",
                      coalesce((SELECT array_agg(f) FROM gone, unnest(gone.media_ids) f), '{}') AS "files!: Vec<Uuid>""#,
            cutoff,
            BATCH,
            removed_cutoff
        )
        .fetch_one(pool)
        .await?;
        count += r.rows.cast_unsigned();
        files.extend(r.files);
        if r.rows < BATCH {
            break;
        }
    }
    Ok(count)
}

async fn community_rooms(
    pool: &PgPool,
    cutoff: OffsetDateTime,
    removed_cutoff: OffsetDateTime,
    files: &mut Vec<Uuid>,
) -> Result<u64, sqlx::Error> {
    let mut count = 0;
    loop {
        let r = sqlx::query!(
            r#"WITH gone AS (
                   SELECT id, media_ids FROM community.room_messages
                   WHERE (deleted_at < $1 OR hidden_at < $3) AND (body <> '' OR cardinality(media_ids) > 0 OR hidden_reason IS NOT NULL OR hidden_note IS NOT NULL)
                     AND NOT EXISTS (SELECT 1 FROM report.reports r WHERE r.status = 'OPEN' AND r.target_type = 'ROOM_MESSAGE' AND r.target_id = room_messages.id::text)
                   ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED),
               blanked AS (
                   UPDATE community.room_messages m SET body = '', media_ids = '{}', hidden_reason = NULL, hidden_note = NULL FROM gone WHERE m.id = gone.id
                   RETURNING m.id)
               SELECT (SELECT count(*) FROM blanked) AS "rows!",
                      coalesce((SELECT array_agg(f) FROM gone, unnest(gone.media_ids) f), '{}') AS "files!: Vec<Uuid>""#,
            cutoff,
            BATCH,
            removed_cutoff
        )
        .fetch_one(pool)
        .await?;
        count += r.rows.cast_unsigned();
        files.extend(r.files);
        if r.rows < BATCH {
            break;
        }
    }
    Ok(count)
}

async fn old_notifications(pool: &PgPool, cutoff: OffsetDateTime) -> Result<u64, sqlx::Error> {
    let mut count = 0;
    loop {
        let rows = sqlx::query_scalar!(
            r#"WITH gone AS (
                   SELECT id FROM notification.notifications WHERE created_at < $1
                   ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED),
               removed AS (DELETE FROM notification.notifications n USING gone WHERE n.id = gone.id RETURNING n.id)
               SELECT count(*) AS "rows!" FROM removed"#,
            cutoff,
            BATCH
        )
        .fetch_one(pool)
        .await?;
        count += rows.cast_unsigned();
        if rows < BATCH {
            break;
        }
    }
    Ok(count)
}

/// #1546: the per-address counts of "Can't log in" requests, past the day they count for and a day's margin.
async fn old_cant_log_in_requests(pool: &PgPool, cutoff: OffsetDateTime) -> Result<u64, sqlx::Error> {
    let done =
        sqlx::query!("DELETE FROM support.cant_log_in_requests WHERE created_at < $1", cutoff).execute(pool).await?;
    Ok(done.rows_affected())
}

/// #1534: reports decided more than [`KEEP_REPORTED`] ago lose the copy of what was reported (its text and pictures,
/// a profile picture's reference and address); who reported what, why and how it was decided stay. (The pictures are
/// ids only: their files follow what they belonged to.) An open report still holds what it points at, as before.
async fn decided_reports(pool: &PgPool, cutoff: OffsetDateTime) -> Result<u64, sqlx::Error> {
    let mut count = 0;
    loop {
        let rows = sqlx::query_scalar!(
            r#"WITH old AS (
                   SELECT id FROM report.reports
                   WHERE status <> 'OPEN' AND decided_at < $1
                     AND (snapshot_text IS NOT NULL OR picture_url IS NOT NULL OR picture_ref IS NOT NULL
                          OR cardinality(snapshot_media) > 0)
                   ORDER BY decided_at LIMIT $2 FOR UPDATE SKIP LOCKED),
               cleared AS (UPDATE report.reports r SET snapshot_text = NULL, snapshot_media = '{}', picture_url = NULL,
                                                       picture_ref = NULL
                           FROM old WHERE r.id = old.id RETURNING r.id)
               SELECT count(*) AS "rows!" FROM cleared"#,
            cutoff,
            BATCH
        )
        .fetch_one(pool)
        .await?;
        count += rows.cast_unsigned();
        if rows < BATCH {
            break;
        }
    }
    Ok(count)
}

/// #1482 (ii): a backstop for the rewrite on delete (posts' `echoes`): a notice about a forum post or comment deleted
/// over [`KEEP_DELETED`] ago keeps no words of it (the design lead's words): a post's reads "A post in Chess Club"
/// with "This post isn't available.", a comment on it "Tiago commented on a post in Chess Club" with the same, a
/// deleted comment's "A comment in Chess Club" with "This comment isn't available."; a
/// Community reply's or quote's (`COMMUNITY_REPLY:`/`COMMUNITY_QUOTE:` keys) says "This reply isn't available.".
async fn gone_content_notices(pool: &PgPool, cutoff: OffsetDateTime) -> Result<u64, sqlx::Error> {
    let mut count = 0;
    loop {
        let rows = sqlx::query_scalar!(
            r#"WITH stale AS (
                   SELECT n.id, n.type, c.name AS club, NULL AS who FROM notification.notifications n
                   JOIN forum.posts p ON n.type = 'NEW_POST' AND n.dedup_key = 'NEW_POST:' || p.id::text
                   LEFT JOIN club.clubs c ON c.id = p.club_id
                   WHERE p.deleted_at < $1 AND n.body IS DISTINCT FROM 'This post isn''t available.'
                   UNION ALL
                   SELECT n.id, n.type, c.name, NULL FROM notification.notifications n
                   JOIN forum.comments m ON n.type IN ('NEW_COMMENT', 'NEW_REPLY')
                                        AND n.dedup_key = n.type || ':' || m.id::text
                   JOIN forum.posts p ON p.id = m.post_id
                   LEFT JOIN club.clubs c ON c.id = p.club_id
                   WHERE m.deleted_at < $1 AND n.body IS DISTINCT FROM 'This comment isn''t available.'
                   UNION ALL
                   -- a comment that stays, on a post that went: its notice quoted the post (NT-1)
                   SELECT n.id, 'COMMENTED_ON_GONE', c.name,
                          coalesce(nullif(btrim(u.display_name), ''), u.handle, 'Someone')
                   FROM notification.notifications n
                   JOIN forum.comments m ON n.type = 'NEW_COMMENT' AND n.dedup_key = 'NEW_COMMENT:' || m.id::text
                   JOIN forum.posts p ON p.id = m.post_id
                   LEFT JOIN identity.users u ON u.id = m.author_id
                   LEFT JOIN club.clubs c ON c.id = p.club_id
                   WHERE m.deleted_at IS NULL AND p.deleted_at < $1
                     AND n.body IS DISTINCT FROM 'This post isn''t available.'
                   UNION ALL
                   -- the code review on S09c: a Community reply's or quote's notices, once it's deleted or removed
                   SELECT n.id, 'COMMUNITY', NULL, NULL FROM notification.notifications n
                   JOIN community.posts cp
                     ON n.dedup_key IN ('COMMUNITY_REPLY:' || cp.id::text, 'COMMUNITY_QUOTE:' || cp.id::text)
                   WHERE coalesce(cp.deleted_at, cp.hidden_at) < $1
                     AND n.body IS DISTINCT FROM 'This reply isn''t available.'
                   LIMIT $2),
               cleared AS (
                   UPDATE notification.notifications n
                   SET title = CASE WHEN stale.type = 'NEW_POST' THEN COALESCE('A post in ' || stale.club, 'A post')
                                    WHEN stale.type = 'COMMENTED_ON_GONE'
                                    THEN stale.who || COALESCE(' commented on a post in ' || stale.club, ' commented on a post')
                                    WHEN stale.type IN ('NEW_COMMENT', 'NEW_REPLY')
                                    THEN COALESCE('A comment in ' || stale.club, 'A comment')
                                    ELSE n.title END,
                       body = CASE WHEN stale.type IN ('NEW_POST', 'COMMENTED_ON_GONE') THEN 'This post isn''t available.'
                                   WHEN stale.type = 'COMMUNITY' THEN 'This reply isn''t available.'
                                   ELSE 'This comment isn''t available.' END
                   FROM stale WHERE n.id = stale.id RETURNING n.id)
               SELECT count(*) AS "rows!" FROM cleared"#,
            cutoff,
            BATCH
        )
        .fetch_one(pool)
        .await?;
        count += rows.cast_unsigned();
        if rows < BATCH {
            break;
        }
    }
    Ok(count)
}

/// Hands files back to the orphan cleanup, except any that something not deleted still shows.
async fn release(pool: &PgPool, files: &[Uuid]) -> Result<u64, sqlx::Error> {
    let done = sqlx::query!(
        "UPDATE media.media_objects o SET status = 'READY', attached_at = NULL, version = version + 1
         WHERE o.id = ANY($1) AND o.status = 'ATTACHED'
           AND NOT EXISTS (SELECT 1 FROM chat.messages m WHERE m.deleted_at IS NULL AND o.id = ANY(m.media_ids))
           AND NOT EXISTS (SELECT 1 FROM conversation.messages m WHERE m.deleted_at IS NULL AND o.id = ANY(m.media_ids))
           AND NOT EXISTS (SELECT 1 FROM community.posts p
                           WHERE p.deleted_at IS NULL AND p.hidden_at IS NULL AND o.id = ANY(p.media_ids))
           AND NOT EXISTS (SELECT 1 FROM community.room_messages m
                           WHERE m.deleted_at IS NULL AND m.hidden_at IS NULL AND o.id = ANY(m.media_ids))
           AND NOT EXISTS (SELECT 1 FROM forum.post_media pm WHERE pm.media_id = o.id)",
        files
    )
    .execute(pool)
    .await?;
    Ok(done.rows_affected())
}

/// The media role's daily purge. Each run's counts go into this process's beat (`purged`, `purgedAt`), which admin
/// Health reads.
pub async fn purge_periodically(pool: PgPool, signals: platform::heartbeat::Signals, stop: impl Future<Output = ()>) {
    tokio::pin!(stop);
    let mut wait = FIRST_AFTER;
    loop {
        tokio::select! {
            () = &mut stop => return,
            () = tokio::time::sleep(wait) => {}
        }
        wait = EVERY;
        let now = OffsetDateTime::now_utc();
        match purge(&pool, now).await {
            Ok(purged) => {
                tracing::info!(?purged, "retention: deleted content and old notifications purged");
                signals.set("purged", serde_json::to_value(purged).unwrap_or_default());
                signals.set("purgedAt", now.unix_timestamp());
            }
            Err(error) => tracing::error!(?error, "retention: the purge failed"),
        }
    }
}
