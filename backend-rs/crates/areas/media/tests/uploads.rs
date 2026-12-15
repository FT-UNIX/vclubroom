//! #1512: the upload budget and attaching, against PostgreSQL (`TEST_DATABASE_URL`; skipped without it).

use media::uploads::{BUDGET_BYTES, BUDGET_FILES, Error, UploadPurpose, create_slot};
use platform::db::PgPool;
use platform::objects::ObjectStore;
use time::OffsetDateTime;
use uuid::Uuid;

/// Signs links without reaching storage, which a slot never does.
fn store() -> ObjectStore {
    ObjectStore::new("http://127.0.0.1:1", "https://club.invalid", "us-east-1", "k", "s").expect("a store")
}

async fn uploaded(pool: &PgPool, owner: Uuid, status: &str, size: i64, at: OffsetDateTime) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO media.media_objects (id, owner_id, purpose, kind, content_type, size_bytes, original_filename,
                                          bucket, storage_key, status, created_at)
         VALUES ($1, $2, 'POST_ATTACHMENT', 'IMAGE', 'image/png', $3, 'a.png', 'media-private', $4, $5, $6)",
    )
    .bind(id)
    .bind(owner)
    .bind(size)
    .bind(format!("post_attachment/test/{id}"))
    .bind(status)
    .bind(at)
    .execute(pool)
    .await
    .expect("a file");
    id
}

fn new(size: i64) -> (UploadPurpose, String, String, i64) {
    (UploadPurpose::PostAttachment, "a.png".into(), "image/png".into(), size)
}

fn code(result: Result<media::uploads::Slot, Error>) -> Option<String> {
    match result {
        Err(Error::Refused(problem)) => Some(problem.code.clone()),
        Err(e) => panic!("{e:?}"),
        Ok(_) => None,
    }
}

#[tokio::test]
async fn files_waiting_to_be_sent_have_a_budget_per_person_that_comes_back_after_an_hour() {
    let Some(pool) = platform::testing::database().await else { return };
    let (objects, now) = (store(), OffsetDateTime::now_utc());
    let me = Uuid::now_v7();
    for _ in 0..BUDGET_FILES - 1 {
        uploaded(&pool, me, "PENDING", 10, now).await;
    }
    assert_eq!(code(create_slot(&pool, &objects, me, new(10), now).await), None, "the last one in budget");
    assert_eq!(code(create_slot(&pool, &objects, me, new(10), now).await).as_deref(), Some("MEDIA_TOO_MANY_PENDING"));

    // Sent, posted, or from more than an hour ago: they don't count
    let other = Uuid::now_v7();
    for _ in 0..BUDGET_FILES {
        uploaded(&pool, other, "READY", 10, now).await;
        uploaded(&pool, other, "ATTACHED", 10, now).await;
        uploaded(&pool, other, "PENDING", 10, now - time::Duration::minutes(61)).await;
    }
    assert_eq!(code(create_slot(&pool, &objects, other, new(10), now).await), None);

    // Bytes too: one more file that would go past the budget is refused
    let big = Uuid::now_v7();
    uploaded(&pool, big, "PENDING", BUDGET_BYTES - 5_000_000, now).await;
    assert_eq!(code(create_slot(&pool, &objects, big, new(4_000_000), now).await), None);
    assert_eq!(
        code(create_slot(&pool, &objects, big, new(2_000_000), now).await).as_deref(),
        Some("MEDIA_TOO_MANY_PENDING")
    );
}

/// Two requests at once for the last place: the lock on the owner lets exactly one in.
#[tokio::test]
async fn the_last_place_goes_to_one_request() {
    let Some(pool) = platform::testing::database().await else { return };
    let (objects, now) = (store(), OffsetDateTime::now_utc());
    let me = Uuid::now_v7();
    for _ in 0..BUDGET_FILES - 1 {
        uploaded(&pool, me, "PENDING", 10, now).await;
    }
    let (a, b) =
        tokio::join!(create_slot(&pool, &objects, me, new(10), now), create_slot(&pool, &objects, me, new(10), now));
    let refused = [code(a), code(b)].into_iter().filter(|c| c.as_deref() == Some("MEDIA_TOO_MANY_PENDING")).count();
    assert_eq!(refused, 1);
}

#[tokio::test]
async fn a_file_is_attached_once() {
    let Some(pool) = platform::testing::database().await else { return };
    let me = Uuid::now_v7();
    let file = uploaded(&pool, me, "READY", 10, OffsetDateTime::now_utc()).await;
    let mut conn = pool.acquire().await.expect("a connection");
    let now = OffsetDateTime::now_utc();
    media::attach(&mut conn, &[file], me, media::Purpose::PostAttachment, now).await.expect("attached");
    let again = media::attach(&mut conn, &[file], me, media::Purpose::PostAttachment, now).await;
    assert!(matches!(again, Err(media::Error::NotAttachable(_))), "{again:?}");
}
