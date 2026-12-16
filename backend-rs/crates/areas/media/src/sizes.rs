//! Measuring uploads (E62-S03): when an image or video upload completes, in either backend, the completion raises
//! `media.ready` for the media role (outbox target `rust_media`, in the same transaction). The media role reads the
//! file's header from storage ([`crate::dimensions`]) and stores its width and height, or null when they can't be
//! told, with `measured_at` either way. A storage error is retried with the outbox's backoff, then left as a dead
//! letter; a delivery that comes again after the file was measured changes nothing.

use std::future::Future;
use std::ops::Range;

use platform::objects::{ObjectStore, StorageError};
use platform::outbox::{self, Delivery, Failure, OutboxConfig, Target};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::dimensions;

/// The event's kind.
pub const READY: &str = "media.ready";

/// Raises [`READY`] for an image or video that just completed, in the completion's transaction. Audio has no size.
///
/// # Errors
/// The database's.
pub async fn announce(tx: &mut PgConnection, id: Uuid, kind: &str) -> Result<(), sqlx::Error> {
    if kind == "IMAGE" || kind == "VIDEO" {
        outbox::append(tx, Target::RustMedia, READY, &serde_json::json!({ "mediaId": id })).await?;
    }
    Ok(())
}

/// The media role's `rust_media` consumer: measures uploads until `shutdown` completes.
pub async fn consume(pool: PgPool, objects: ObjectStore, config: OutboxConfig, shutdown: impl Future<Output = ()>) {
    let handler_pool = pool.clone();
    let handler = move |delivery| on_ready(handler_pool.clone(), objects.clone(), delivery);
    outbox::consume(pool, Target::RustMedia, config, handler, shutdown).await;
}

/// The `rust_media` consumer's handler.
///
/// # Errors
/// [`Failure::Dead`] for another kind or a payload without a media id; [`Failure::Retry`] when the database or
/// storage fails.
pub async fn on_ready(pool: PgPool, objects: ObjectStore, delivery: Delivery) -> Result<(), Failure> {
    if delivery.kind == crate::DISCARDED {
        return on_discarded(&objects, &delivery).await;
    }
    if delivery.kind != READY {
        return Err(Failure::Dead(format!("unknown kind {}", delivery.kind)));
    }
    let id = delivery
        .payload
        .get("mediaId")
        .and_then(serde_json::Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| Failure::Dead("no mediaId".to_owned()))?;
    measure_and_store(&pool, id, |bucket, key, range| {
        let objects = objects.clone();
        async move { objects.read_range(&bucket, &key, range).await }
    })
    .await
}

/// [`crate::discard`]'s file: deleted from storage (storage answers a missing file as done); a storage error retries.
async fn on_discarded(objects: &ObjectStore, delivery: &Delivery) -> Result<(), Failure> {
    let field = |name: &str| delivery.payload.get(name).and_then(serde_json::Value::as_str).map(str::to_owned);
    let (Some(bucket), Some(key)) = (field("bucket"), field("key")) else {
        return Err(Failure::Dead("no bucket or key".to_owned()));
    };
    objects.delete(&bucket, &key).await.map_err(|e| Failure::Retry(e.to_string()))
}

/// Measures the file with `read` (bucket, key, range) and stores the result, unless it was measured already, is
/// deleted, or isn't there at all.
async fn measure_and_store<F, Fut>(pool: &PgPool, id: Uuid, read: F) -> Result<(), Failure>
where
    F: Fn(String, String, Range<u64>) -> Fut,
    Fut: Future<Output = Result<Vec<u8>, StorageError>>,
{
    let retry = |e: sqlx::Error| Failure::Retry(e.to_string());
    let Some(file) = sqlx::query!(
        "SELECT content_type, size_bytes, bucket, storage_key, status, measured_at IS NOT NULL AS \"measured!\"
         FROM media.media_objects WHERE id = $1",
        id
    )
    .fetch_optional(pool)
    .await
    .map_err(retry)?
    else {
        return Ok(());
    };
    if file.measured || file.status == "DELETED" {
        return Ok(());
    }
    let len = u64::try_from(file.size_bytes).unwrap_or(0);
    let measured = dimensions::measure(&file.content_type, len, |range| {
        read(file.bucket.clone(), file.storage_key.clone(), range)
    })
    .await;
    let size = match measured {
        Ok(size) => size,
        // Gone from storage (deleted since), or shorter than the row says: nothing more to learn.
        Err(StorageError::Status(404) | StorageError::Short) => None,
        Err(e) => return Err(Failure::Retry(e.to_string())),
    };
    let column = |v: u32| i32::try_from(v).ok();
    sqlx::query!(
        "UPDATE media.media_objects SET width = $2, height = $3, measured_at = now(), version = version + 1
          WHERE id = $1 AND measured_at IS NULL",
        id,
        size.and_then(|s| column(s.width)),
        size.and_then(|s| column(s.height)),
    )
    .execute(pool)
    .await
    .map_err(retry)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    async fn file(pool: &PgPool, kind: &str, content_type: &str, size: i64) -> Uuid {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO media.media_objects (id, owner_id, purpose, kind, content_type, size_bytes, bucket, storage_key,
                                              status, created_at)
             VALUES ($1, $2, 'POST_ATTACHMENT', $3, $4, $5, 'media-private', $6, 'READY', now())",
        )
        .bind(id)
        .bind(Uuid::now_v7())
        .bind(kind)
        .bind(content_type)
        .bind(size)
        .bind(format!("test/{id}"))
        .execute(pool)
        .await
        .unwrap();
        id
    }

    async fn stored(pool: &PgPool, id: Uuid) -> (Option<i32>, Option<i32>, bool) {
        let r: (Option<i32>, Option<i32>, bool) =
            sqlx::query_as("SELECT width, height, measured_at IS NOT NULL FROM media.media_objects WHERE id = $1")
                .bind(id)
                .fetch_one(pool)
                .await
                .unwrap();
        r
    }

    fn png(w: u32, h: u32) -> Vec<u8> {
        [
            b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".as_slice(),
            &w.to_be_bytes(),
            &h.to_be_bytes(),
            &[8, 6, 0, 0, 0, 0, 0, 0, 0],
        ]
        .concat()
    }

    /// A reader over `bytes` that counts its reads.
    fn reader(
        bytes: Vec<u8>,
        reads: Arc<AtomicUsize>,
    ) -> impl Fn(String, String, Range<u64>) -> std::future::Ready<Result<Vec<u8>, StorageError>> {
        move |_, _, r| {
            reads.fetch_add(1, Ordering::SeqCst);
            let (from, to) = (usize::try_from(r.start).unwrap(), usize::try_from(r.end).unwrap());
            std::future::ready(Ok(bytes[from..to].to_vec()))
        }
    }

    #[tokio::test]
    async fn an_upload_is_measured_once() {
        let Some(pool) = platform::testing::database().await else { return };
        let bytes = png(1200, 800);
        let id = file(&pool, "IMAGE", "image/png", i64::try_from(bytes.len()).unwrap()).await;
        let reads = Arc::new(AtomicUsize::new(0));
        measure_and_store(&pool, id, reader(bytes.clone(), reads.clone())).await.unwrap();
        assert_eq!(stored(&pool, id).await, (Some(1200), Some(800), true));
        // Delivered again: measured already, so storage isn't read.
        measure_and_store(&pool, id, reader(bytes, reads.clone())).await.unwrap();
        assert_eq!(reads.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn what_cant_be_measured_is_stored_as_unknown() {
        let Some(pool) = platform::testing::database().await else { return };
        let bytes = png(0, 800);
        let id = file(&pool, "IMAGE", "image/png", i64::try_from(bytes.len()).unwrap()).await;
        measure_and_store(&pool, id, reader(bytes, Arc::default())).await.unwrap();
        assert_eq!(stored(&pool, id).await, (None, None, true));

        let gone = file(&pool, "VIDEO", "video/mp4", 1000).await;
        measure_and_store(&pool, gone, |_, _, _| std::future::ready(Err(StorageError::Status(404)))).await.unwrap();
        assert_eq!(stored(&pool, gone).await, (None, None, true));
    }

    #[tokio::test]
    async fn a_storage_error_is_retried_and_leaves_the_file_unmeasured() {
        let Some(pool) = platform::testing::database().await else { return };
        let id = file(&pool, "IMAGE", "image/png", 100).await;
        let got = measure_and_store(&pool, id, |_, _, _| std::future::ready(Err(StorageError::Status(503)))).await;
        assert!(matches!(got, Err(Failure::Retry(_))));
        assert_eq!(stored(&pool, id).await, (None, None, false));
    }

    #[tokio::test]
    async fn completing_an_image_or_video_announces_it_for_the_media_role() {
        let Some(pool) = platform::testing::database().await else { return };
        let mut tx = pool.begin().await.unwrap();
        let (image, audio) = (Uuid::now_v7(), Uuid::now_v7());
        announce(&mut tx, image, "IMAGE").await.unwrap();
        announce(&mut tx, audio, "AUDIO").await.unwrap();
        tx.commit().await.unwrap();
        let due = outbox::claim(&pool, Target::RustMedia, 10, std::time::Duration::from_secs(60)).await.unwrap();
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].kind, READY);
        assert_eq!(due[0].payload, serde_json::json!({ "mediaId": image }));
        assert!(outbox::claim(&pool, Target::Rust, 10, std::time::Duration::from_secs(60)).await.unwrap().is_empty());
    }
}
