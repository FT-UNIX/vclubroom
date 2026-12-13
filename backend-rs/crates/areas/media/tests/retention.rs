//! #1227: the daily purge against PostgreSQL (`TEST_DATABASE_URL`; skipped without it), over Java's tables.

use media::retention::{KEEP_DELETED, KEEP_NOTIFICATIONS, purge};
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
