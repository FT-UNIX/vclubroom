//! #1227: the daily purge against PostgreSQL (`TEST_DATABASE_URL`; skipped without it), over Java's tables.

use media::retention::{KEEP_DELETED, KEEP_NOTIFICATIONS, KEEP_REMOVED, KEEP_REPORTED, purge};
use platform::db::PgPool;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

async fn message(pool: &PgPool, body: &str, files: &[Uuid], deleted_at: Option<OffsetDateTime>) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO chat.messages (channel_id, space_id, club_id, author_id, era, body, media_ids, client_nonce,
                                    created_at, deleted_at)
         VALUES ($1, $1, $1, $1, 1, $2, $3, $1, now() - interval '60 days', $4) RETURNING id",
    )
    .bind(Uuid::now_v7())
    .bind(body)
    .bind(files)
    .bind(deleted_at)
    .fetch_one(pool)
    .await
    .expect("a message")
}

async fn attached(pool: &PgPool) -> Uuid {
    let id = media::testing::upload(pool, Uuid::now_v7(), "CHAT_ATTACHMENT").await;
    sqlx::query("UPDATE media.media_objects SET status = 'ATTACHED', attached_at = now() WHERE id = $1")
        .bind(id)
        .execute(pool)
        .await
        .expect("attached");
    id
}

async fn row(pool: &PgPool, id: i64) -> (String, Vec<Uuid>) {
    sqlx::query_as("SELECT body, media_ids FROM chat.messages WHERE id = $1")
        .bind(id)
        .fetch_one(pool)
        .await
        .expect("row")
}

async fn status(pool: &PgPool, id: Uuid) -> String {
    sqlx::query_scalar("SELECT status FROM media.media_objects WHERE id = $1")
        .bind(id)
        .fetch_one(pool)
        .await
        .expect("file")
}

#[tokio::test]
async fn deleted_messages_lose_their_text_and_files_after_30_days_and_old_notifications_go() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();

    let old_file = attached(&pool).await;
    let shared_file = attached(&pool).await;
    let old =
        message(&pool, "secret plans", &[old_file, shared_file], Some(now - KEEP_DELETED - Duration::hours(1))).await;
    let live = message(&pool, "still here", &[shared_file], None).await;
    let recent = message(&pool, "deleted yesterday", &[], Some(now - Duration::days(1))).await;

    let note = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO notification.notifications (id, recipient_id, type, title, dedup_key, in_app, email_requested, created_at)
         VALUES ($1, $1, 'TEST', 'old', $2, true, false, $3)",
    )
    .bind(note)
    .bind(format!("test:{note}"))
    .bind(now - KEEP_NOTIFICATIONS - Duration::hours(1))
    .execute(&pool)
    .await
    .expect("a notification");

    let purged = purge(&pool, now).await.expect("purge");
    assert!(purged.club_chat >= 1 && purged.notifications >= 1, "{purged:?}");

    assert_eq!(row(&pool, old).await, (String::new(), vec![]));
    assert_eq!(row(&pool, live).await, ("still here".to_owned(), vec![shared_file]));
    assert_eq!(row(&pool, recent).await.0, "deleted yesterday");
    assert_eq!(status(&pool, old_file).await, "READY", "handed to the orphan cleanup");
    assert_eq!(status(&pool, shared_file).await, "ATTACHED", "a message not deleted still shows it");
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM notification.notifications WHERE id = $1")
        .bind(note)
        .fetch_one(&pool)
        .await
        .expect("count");
    assert_eq!(left, 0);

    let again = purge(&pool, now).await.expect("a second run");
    assert_eq!(row(&pool, old).await, (String::new(), vec![]), "idempotent: {again:?}");
}

async fn report(pool: &PgPool, target_type: &str, target_id: &str, status: &str) {
    sqlx::query(
        "INSERT INTO report.reports (id, reporter_id, target_type, target_id, target_author_id, reason, status, created_at)
         VALUES ($1, $1, $2, $3, $1, 'HARASSMENT', $4, now())",
    )
    .bind(Uuid::now_v7())
    .bind(target_type)
    .bind(target_id)
    .bind(status)
    .execute(pool)
    .await
    .expect("a report");
}

/// #1250: an open report keeps its evidence. A deleted message older than 30 days that an open report points at keeps
/// its text and its picture; once the report is decided, the next run purges it.
#[tokio::test]
async fn an_open_report_keeps_the_deleted_message_and_its_picture() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let picture = attached(&pool).await;
    let reported = message(&pool, "the reported words", &[picture], Some(now - KEEP_DELETED - Duration::days(5))).await;
    let other = attached(&pool).await;
    let closed = message(&pool, "decided long ago", &[other], Some(now - KEEP_DELETED - Duration::days(5))).await;
    report(&pool, "MESSAGE", &reported.to_string(), "OPEN").await;
    report(&pool, "MESSAGE", &closed.to_string(), "DISMISSED").await;

    purge(&pool, now).await.expect("purge");
    assert_eq!(row(&pool, reported).await, ("the reported words".to_owned(), vec![picture]));
    assert_eq!(status(&pool, picture).await, "ATTACHED", "the picture stays for the moderators");
    assert_eq!(row(&pool, closed).await, (String::new(), vec![]), "a decided report doesn't hold anything back");

    sqlx::query("UPDATE report.reports SET status = 'ACTIONED' WHERE target_type = 'MESSAGE' AND target_id = $1")
        .bind(reported.to_string())
        .execute(&pool)
        .await
        .expect("decided");
    purge(&pool, now).await.expect("purge");
    assert_eq!(row(&pool, reported).await, (String::new(), vec![]));
    assert_eq!(status(&pool, picture).await, "READY", "handed to the orphan cleanup");
}

/// F403-2: the purge skips content only while its report is OPEN, the one undecided status today. A new status (a
/// review, an appeal) fails this test until someone decides whether the purge must skip it too.
#[tokio::test]
async fn every_report_status_is_either_skipped_by_the_purge_or_decided() {
    let Some(pool) = platform::testing::database().await else { return };
    let check: String = sqlx::query_scalar(
        "SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = 'report' AND t.relname = 'reports' AND pg_get_constraintdef(c.oid) LIKE '%status%'",
    )
    .fetch_one(&pool)
    .await
    .expect("the status check");
    let mut statuses: Vec<&str> = check.split('\'').skip(1).step_by(2).collect();
    statuses.sort_unstable();
    assert_eq!(
        statuses,
        ["ACTIONED", "DISMISSED", "OPEN"],
        "a new report status: make media::retention skip its content if it is undecided, then update this list"
    );
}

/// #1546: "Can't log in" request rows hold the email in the clear: they go two days after, the day they count for
/// and a margin.
#[tokio::test]
async fn cant_log_in_requests_go_after_two_days() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let email = format!("{}@retention.test", Uuid::now_v7());
    for (days, id) in [(3, Uuid::now_v7()), (1, Uuid::now_v7())] {
        sqlx::query(
            "INSERT INTO support.cant_log_in_requests (id, email, requested_from, ticket_id, created_at)
             VALUES ($1, $2, 'h', $3, $4)",
        )
        .bind(id)
        .bind(&email)
        .bind(Uuid::now_v7())
        .bind(now - Duration::days(days))
        .execute(&pool)
        .await
        .unwrap();
    }
    assert!(purge(&pool, now).await.expect("purge").cant_log_in_requests >= 1);
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM support.cant_log_in_requests WHERE email = $1")
        .bind(&email)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(left, 1, "yesterday's still counts");
}

/// #1534 (owner): 90 days after a report is decided, its copy of what was reported goes (text, a picture's reference
/// and address); the report stays. An open one, or one decided more recently, keeps it.
#[tokio::test]
async fn decided_reports_lose_the_reported_text_after_90_days() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let report = |status: &'static str, decided: Option<OffsetDateTime>| {
        let pool = pool.clone();
        async move {
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO report.reports (id, reporter_id, target_type, target_id, target_author_id, reason,
                                             created_at, status, decided_at, snapshot_text, snapshot_media, picture_ref,
                                             picture_url)
                 VALUES ($1, $2, 'PROFILE_PICTURE', $3, $2, 'OTHER', now() - interval '200 days', $4, $5,
                         'what they wrote', ARRAY[$2], 'ref-1', 'https://club.invalid/p.webp')",
            )
            .bind(id)
            .bind(Uuid::now_v7())
            .bind(id.to_string())
            .bind(status)
            .bind(decided)
            .execute(&pool)
            .await
            .expect("a report");
            id
        }
    };
    let old = report("ACTIONED", Some(now - KEEP_REPORTED - Duration::days(1))).await;
    let recent = report("DISMISSED", Some(now - KEEP_REPORTED + Duration::days(1))).await;
    let open = report("OPEN", None).await;

    let purged = purge(&pool, now).await.expect("a run");
    assert!(purged.reports >= 1);
    let copy = |id: Uuid| {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (Option<String>, Option<String>, Option<String>, String)>(
                "SELECT snapshot_text, picture_ref, picture_url, status || ':' || cardinality(snapshot_media)
                 FROM report.reports WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .expect("the report stays")
        }
    };
    assert_eq!(copy(old).await, (None, None, None, "ACTIONED:0".to_owned()));
    assert_eq!(copy(recent).await.0.as_deref(), Some("what they wrote"));
    assert_eq!(copy(open).await.0.as_deref(), Some("what they wrote"));
    assert_eq!(purge(&pool, now).await.expect("again").reports, 0, "nothing left to clear");
}

/// #1531: a Community post or room message a moderator removed is erased like a deleted one (its text and files),
/// 90 days after the removal (it can be put back until then); a file it shared with something still shown stays.
#[tokio::test]
async fn removed_community_content_is_erased_like_deleted() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let file = attached(&pool).await;
    let post = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO community.posts (id, topic_id, author_id, body, media_ids, created_at, hidden_at, hidden_by)
         SELECT $1, id, $1, 'removed words', $2, now() - interval '120 days', $3, $1 FROM community.topics WHERE slug = 'general'",
    )
    .bind(post)
    .bind(vec![file])
    .bind(now - KEEP_REMOVED - Duration::hours(1))
    .execute(&pool)
    .await
    .expect("a removed post");
    let message: i64 = sqlx::query_scalar(
        "INSERT INTO community.room_messages (topic_id, author_id, body, created_at, hidden_at, hidden_by)
         SELECT id, $1, 'removed message', now() - interval '120 days', $2, $1 FROM community.topics WHERE slug = 'general'
         RETURNING id",
    )
    .bind(Uuid::now_v7())
    .bind(now - KEEP_REMOVED - Duration::hours(1))
    .fetch_one(&pool)
    .await
    .expect("a removed message");

    let recent = Uuid::now_v7(); // removed 31 days ago: past a deletion's 30, inside a removal's 90
    sqlx::query(
        "INSERT INTO community.posts (id, topic_id, author_id, body, created_at, hidden_at, hidden_by)
         SELECT $1, id, $1, 'still restorable', now() - interval '120 days', $2, $1 FROM community.topics WHERE slug = 'general'",
    )
    .bind(recent)
    .bind(now - KEEP_DELETED - Duration::days(1))
    .execute(&pool)
    .await
    .expect("a recently removed post");

    let purged = purge(&pool, now).await.expect("purge");
    assert!(purged.community_posts >= 1 && purged.community_rooms >= 1, "{purged:?}");
    let kept: String = sqlx::query_scalar("SELECT body FROM community.posts WHERE id = $1")
        .bind(recent)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(kept, "still restorable");
    let (body, files): (String, Vec<Uuid>) =
        sqlx::query_as("SELECT body, media_ids FROM community.posts WHERE id = $1")
            .bind(post)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((body.as_str(), files.len()), ("", 0));
    let body: String = sqlx::query_scalar("SELECT body FROM community.room_messages WHERE id = $1")
        .bind(message)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(body, "");
    let status: String = sqlx::query_scalar("SELECT status FROM media.media_objects WHERE id = $1")
        .bind(file)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_ne!(status, "ATTACHED", "its file went back to the orphan cleanup");
}
