//! #1215 (MO-4): "Also remove their posts" on the forum, against PostgreSQL (`TEST_DATABASE_URL`; skipped without it).

use platform::db::PgPool;
use posts::bridge::{AccountDisabled, account_disabled};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

async fn post(pool: &PgPool, club: Uuid, author: Uuid, at: OffsetDateTime) -> Uuid {
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO forum.posts (id, channel_id, space_id, club_id, author_id, era, title, body, status, created_at,
                                  last_activity_at)
         VALUES ($1, $2, $2, $3, $4, 1, 't', 'b', 'PUBLISHED', $5, $5)",
    )
    .bind(id)
    .bind(Uuid::new_v4())
    .bind(club)
    .bind(author)
    .bind(at)
    .execute(pool)
    .await
    .unwrap();
    id
}

async fn comment(pool: &PgPool, post: Uuid, author: Uuid, at: OffsetDateTime) -> Uuid {
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO forum.comments (id, post_id, author_id, body, created_at) VALUES ($1, $2, $3, 'c', $4)")
        .bind(id)
        .bind(post)
        .bind(author)
        .bind(at)
        .execute(pool)
        .await
        .unwrap();
    id
}

async fn post_gone(pool: &PgPool, id: Uuid) -> bool {
    sqlx::query_scalar::<_, String>("SELECT status FROM forum.posts WHERE id = $1")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
        == "DELETED"
}

async fn comment_gone(pool: &PgPool, id: Uuid) -> bool {
    sqlx::query_scalar::<_, bool>("SELECT deleted_at IS NOT NULL FROM forum.comments WHERE id = $1")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn disabled(user: Uuid, by: Uuid, now: OffsetDateTime, since: Option<OffsetDateTime>) -> AccountDisabled {
    AccountDisabled { user_id: user, by, at: now, remove_posts_since: since }
}

#[tokio::test]
async fn only_what_they_wrote_inside_the_window_goes_and_a_replay_changes_nothing() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let (spammer, other, admin, club) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let recent = post(&pool, club, spammer, now - Duration::hours(2)).await;
    let old = post(&pool, club, spammer, now - Duration::days(3)).await;
    let theirs_on_old = comment(&pool, old, spammer, now - Duration::hours(1)).await;
    let old_comment = comment(&pool, old, spammer, now - Duration::days(3)).await;
    let someone_elses = post(&pool, club, other, now - Duration::hours(1)).await;
    let reply = comment(&pool, someone_elses, other, now - Duration::hours(1)).await;

    // No scope: nothing is removed.
    account_disabled(&pool, disabled(spammer, admin, now, None)).await.unwrap();
    assert!(!post_gone(&pool, recent).await);

    // DAY: the last 24 hours only, and only theirs.
    let day = disabled(spammer, admin, now, Some(now - Duration::hours(24)));
    account_disabled(&pool, day.clone()).await.unwrap();
    assert!(post_gone(&pool, recent).await);
    assert!(comment_gone(&pool, theirs_on_old).await);
    assert!(!post_gone(&pool, old).await);
    assert!(!comment_gone(&pool, old_comment).await);
    assert!(!post_gone(&pool, someone_elses).await);
    assert!(!comment_gone(&pool, reply).await);

    // A replayed message: the deleted rows keep their first deletion.
    let first: OffsetDateTime = sqlx::query_scalar("SELECT deleted_at FROM forum.posts WHERE id = $1")
        .bind(recent)
        .fetch_one(&pool)
        .await
        .unwrap();
    account_disabled(&pool, disabled(spammer, admin, now + Duration::minutes(5), day.remove_posts_since))
        .await
        .unwrap();
    let again: OffsetDateTime = sqlx::query_scalar("SELECT deleted_at FROM forum.posts WHERE id = $1")
        .bind(recent)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(first, again);

    // ALL (since the epoch): everything they wrote.
    account_disabled(&pool, disabled(spammer, admin, now, Some(OffsetDateTime::UNIX_EPOCH))).await.unwrap();
    assert!(post_gone(&pool, old).await);
    assert!(comment_gone(&pool, old_comment).await);
    assert!(!post_gone(&pool, someone_elses).await);
}
