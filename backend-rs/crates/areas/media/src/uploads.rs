//! Upload slots and their completion (Java's `MediaUploadService`): the browser PUTs the bytes straight to storage
//! with a presigned URL, never through here; completing checks what storage actually holds, since the size isn't
//! part of the signature.

use std::collections::BTreeMap;
use std::time::Duration;

use domain::problem::{FieldError, Problem};
use domain::text::{java_len, java_strip};
use platform::objects::{ObjectStore, StorageError};
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

/// How long an upload URL works (`app.media.upload-url-ttl`).
pub const UPLOAD_URL_TTL: Duration = Duration::from_mins(10);
pub const PUBLIC_BUCKET: &str = "media-public";
pub const PRIVATE_BUCKET: &str = "media-private";

/// A kind of file and what it may be (`app.media.limits`), in Java's order: a content type's kind is the first that
/// lists it.
pub const KINDS: [(&str, i64, &[&str]); 3] = [
    ("IMAGE", 10_485_760, &["image/jpeg", "image/png", "image/webp", "image/gif"]),
    ("AUDIO", 52_428_800, &["audio/mpeg", "audio/ogg", "audio/wav", "audio/webm"]),
    // 90 MiB: Cloudflare refuses request bodies over 100 MB.
    ("VIDEO", 94_371_840, &["video/mp4", "video/webm"]),
];

/// What a file is for (Java's `MediaPurpose`): its bucket, the kinds it takes, and any tighter limit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum UploadPurpose {
    PostAttachment,
    ChatAttachment,
    ClubAvatar,
    ClubBanner,
    EventCover,
    ProfileBanner,
    ProfilePicture,
    GroupPicture,
    Emoji,
}

impl UploadPurpose {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PostAttachment => "POST_ATTACHMENT",
            Self::ChatAttachment => "CHAT_ATTACHMENT",
            Self::ClubAvatar => "CLUB_AVATAR",
            Self::ClubBanner => "CLUB_BANNER",
            Self::EventCover => "EVENT_COVER",
            Self::ProfileBanner => "PROFILE_BANNER",
            Self::ProfilePicture => "PROFILE_PICTURE",
            Self::GroupPicture => "GROUP_PICTURE",
            Self::Emoji => "EMOJI",
        }
    }

    const fn is_public(self) -> bool {
        matches!(
            self,
            Self::ClubAvatar
                | Self::ClubBanner
                | Self::EventCover
                | Self::ProfileBanner
                | Self::ProfilePicture
                | Self::Emoji
        )
    }

    fn allows(self, kind: &str) -> bool {
        matches!(self, Self::PostAttachment | Self::ChatAttachment) || kind == "IMAGE"
    }

    fn allows_content_type(self, content_type: &str) -> bool {
        self != Self::Emoji || ["image/png", "image/gif", "image/webp"].contains(&content_type)
    }

    fn max_bytes(self, kind_limit: i64) -> i64 {
        if self == Self::Emoji { kind_limit.min(256 * 1024) } else { kind_limit }
    }

    fn parse(text: &str) -> Option<Self> {
        serde_json::from_value(serde_json::Value::String(text.to_owned())).ok()
    }
}

/// `POST /api/media/uploads`'s body, as Java binds it: a missing or null size is 0.
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewUpload {
    pub purpose: Option<UploadPurpose>,
    pub file_name: Option<String>,
    pub content_type: Option<String>,
    #[serde(default, deserialize_with = "null_is_zero")]
    pub size_bytes: i64,
}

fn null_is_zero<'de, D: serde::Deserializer<'de>>(d: D) -> Result<i64, D::Error> {
    Ok(<Option<i64> as serde::Deserialize>::deserialize(d)?.unwrap_or(0))
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Slot {
    pub media_id: Uuid,
    pub upload_url: String,
    pub method: &'static str,
    /// What the PUT must send exactly (they're signed); browsers set `host` themselves.
    pub headers: BTreeMap<String, Vec<String>>,
    #[serde(serialize_with = "platform::instant::serialize")]
    pub expires_at: OffsetDateTime,
}

/// A file as Java's `MediaResponse` shows it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Completed {
    pub id: Uuid,
    pub kind: String,
    pub content_type: String,
    pub size_bytes: i64,
    pub status: String,
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Storage(StorageError),
    Refused(Box<Problem>),
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl From<StorageError> for Error {
    fn from(e: StorageError) -> Self {
        Self::Storage(e)
    }
}

fn rule(code: &str, detail: impl Into<String>) -> Error {
    Error::Refused(Box::new(Problem::new(422, code, detail)))
}

impl NewUpload {
    /// Java's bean validation, in Java's words.
    ///
    /// # Errors
    /// 400 `VALIDATION_FAILED`, listing each field.
    pub fn validate(self) -> Result<(UploadPurpose, String, String, i64), Box<Problem>> {
        let mut errors = Vec::new();
        let mut fail = |field: &str, message: &str| {
            errors.push(FieldError { field: field.to_owned(), message: message.to_owned() });
        };
        if self.purpose.is_none() {
            fail("purpose", "must not be null");
        }
        if self.file_name.as_deref().is_none_or(|n| java_strip(n).is_empty()) {
            fail("fileName", "must not be blank");
        }
        if self.file_name.as_deref().is_some_and(|n| java_len(n) > 255) {
            fail("fileName", "size must be between 0 and 255");
        }
        if self.content_type.as_deref().is_none_or(|t| java_strip(t).is_empty()) {
            fail("contentType", "must not be blank");
        }
        if self.size_bytes <= 0 {
            fail("sizeBytes", "must be greater than 0");
        }
        match (self.purpose, self.file_name, self.content_type) {
            (Some(purpose), Some(name), Some(kind)) if errors.is_empty() => Ok((purpose, name, kind, self.size_bytes)),
            _ => Err(Box::new(Problem::validation_failed(errors))),
        }
    }
}

fn kind_of(content_type: &str) -> Result<(&'static str, i64), Error> {
    KINDS
        .iter()
        .find(|(_, _, types)| types.contains(&content_type))
        .map(|(kind, max, _)| (*kind, *max))
        .ok_or_else(|| rule("MEDIA_TYPE_NOT_ALLOWED", format!("Unsupported file type {content_type}")))
}

fn kind_limit(kind: &str) -> i64 {
    KINDS.iter().find(|(k, _, _)| *k == kind).map_or(0, |(_, max, _)| *max)
}

/// A pending file and a URL to upload it to.
///
/// # Errors
/// Java's refusals (422), the database's or storage's.
pub async fn create_slot(
    pool: &PgPool,
    objects: &ObjectStore,
    owner: Uuid,
    (purpose, file_name, content_type, size_bytes): (UploadPurpose, String, String, i64),
    now: OffsetDateTime,
) -> Result<Slot, Error> {
    let (kind, kind_max) = kind_of(&content_type)?;
    if !purpose.allows(kind) {
        return Err(rule("MEDIA_KIND_NOT_ALLOWED", format!("{kind} is not allowed for {}", purpose.as_str())));
    }
    if !purpose.allows_content_type(&content_type) {
        return Err(rule("MEDIA_KIND_NOT_ALLOWED", format!("{content_type} is not allowed for {}", purpose.as_str())));
    }
    let max = purpose.max_bytes(kind_max);
    if size_bytes > max {
        return Err(rule("MEDIA_TOO_LARGE", format!("Maximum size for {kind} is {max} bytes.")));
    }
    let bucket = if purpose.is_public() { PUBLIC_BUCKET } else { PRIVATE_BUCKET };
    let id = Uuid::now_v7();
    // {purpose}/{yyyy}/{MM}/{id}: readable in the bucket, unique because of the id.
    let key = format!("{}/{}/{:02}/{id}", purpose.as_str().to_ascii_lowercase(), now.year(), u8::from(now.month()));
    sqlx::query!(
        "INSERT INTO media.media_objects (id, owner_id, purpose, kind, content_type, size_bytes, original_filename,
                                          bucket, storage_key, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING', $10)",
        id,
        owner,
        purpose.as_str(),
        kind,
        content_type,
        size_bytes,
        file_name,
        bucket,
        key,
        now
    )
    .execute(pool)
    .await?;
    let upload = objects.presign_upload(bucket, &key, &content_type, UPLOAD_URL_TTL, now)?;
    Ok(Slot {
        media_id: id,
        upload_url: upload.url,
        method: "PUT",
        headers: upload.headers,
        expires_at: upload.expires_at,
    })
}

/// Marks an uploaded file READY once storage holds it with the declared type and an allowed size; a file that
/// doesn't match is deleted from storage and marked DELETED (kept even though the answer is a refusal).
///
/// # Errors
/// 404 `MEDIA_NOT_FOUND` (not there, or someone else's), 422 `MEDIA_NOT_UPLOADED`, `MEDIA_REJECTED` or
/// `MEDIA_NOT_PENDING`, as Java's checks in Java's order; the database's or storage's.
pub async fn complete(pool: &PgPool, objects: &ObjectStore, owner: Uuid, id: Uuid) -> Result<Completed, Error> {
    let mut tx = pool.begin().await?;
    let file = sqlx::query!(
        "SELECT purpose, kind, content_type, bucket, storage_key, status FROM media.media_objects
         WHERE id = $1 AND owner_id = $2 FOR UPDATE",
        id,
        owner
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| Error::Refused(Box::new(Problem::new(404, "MEDIA_NOT_FOUND", "Media not found"))))?;
    let stored = objects
        .head(&file.bucket, &file.storage_key)
        .await?
        .ok_or_else(|| rule("MEDIA_NOT_UPLOADED", "The file was not uploaded."))?;
    let max = UploadPurpose::parse(&file.purpose).map_or(0, |p| p.max_bytes(kind_limit(&file.kind)));
    let type_ok = stored.content_type.as_deref() == Some(file.content_type.as_str());
    // An empty file can't be a picture or a recording either (and the table refuses a size of 0).
    if stored.size_bytes > max || stored.size_bytes <= 0 || !type_ok {
        objects.delete(&file.bucket, &file.storage_key).await?;
        sqlx::query!("UPDATE media.media_objects SET status = 'DELETED', version = version + 1 WHERE id = $1", id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Err(rule("MEDIA_REJECTED", "The uploaded file does not match the declared type or size."));
    }
    if file.status != "PENDING" {
        return Err(rule("MEDIA_NOT_PENDING", "Upload already completed."));
    }
    sqlx::query!(
        "UPDATE media.media_objects SET status = 'READY', size_bytes = $2, content_type = $3, version = version + 1
         WHERE id = $1",
        id,
        stored.size_bytes,
        file.content_type
    )
    .execute(&mut *tx)
    .await?;
    crate::sizes::announce(&mut tx, id, &file.kind).await?;
    tx.commit().await?;
    Ok(Completed {
        id,
        kind: file.kind,
        content_type: file.content_type,
        size_bytes: stored.size_bytes,
        status: "READY".to_owned(),
    })
}

/// Uploads never completed (PENDING) or never used (READY) for [`ORPHAN_TTL`], at most this many a run.
pub const ORPHAN_BATCH: i64 = 100;
/// `app.media.orphan-ttl`.
pub const ORPHAN_TTL: time::Duration = time::Duration::hours(24);
/// `app.media.orphan-cleanup-interval`.
pub const ORPHAN_EVERY: Duration = Duration::from_hours(1);

/// Deletes orphaned uploads from storage, then marks them DELETED; a file storage won't delete stays as it is and is
/// tried again next run. Rows are claimed with skip locked, so several instances (and Java's job, during the
/// overlap) each take different ones. Returns how many went.
///
/// # Errors
/// The database's.
pub async fn clean_up_orphans(pool: &PgPool, objects: &ObjectStore, now: OffsetDateTime) -> Result<usize, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let orphans = sqlx::query!(
        "SELECT id, bucket, storage_key FROM media.media_objects
         WHERE status IN ('PENDING', 'READY') AND created_at < $1
         ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED",
        now - ORPHAN_TTL,
        ORPHAN_BATCH
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut deleted = 0;
    for orphan in orphans {
        match objects.delete(&orphan.bucket, &orphan.storage_key).await {
            Ok(()) => {
                sqlx::query!(
                    "UPDATE media.media_objects SET status = 'DELETED', version = version + 1 WHERE id = $1",
                    orphan.id
                )
                .execute(&mut *tx)
                .await?;
                deleted += 1;
            }
            Err(error) => tracing::warn!(id = %orphan.id, bucket = orphan.bucket, key = orphan.storage_key, %error,
                "couldn't delete an orphaned upload"),
        }
    }
    tx.commit().await?;
    Ok(deleted)
}

/// The media role's storage work: makes the buckets (Java's `BucketInitializer`, which stays too), then cleans up
/// orphans every [`ORPHAN_EVERY`], the first after one interval as Java's.
pub async fn clean_up_periodically(pool: PgPool, objects: ObjectStore, stop: impl Future<Output = ()>) {
    for bucket in [PUBLIC_BUCKET, PRIVATE_BUCKET] {
        if let Err(error) = objects.ensure_bucket(bucket).await {
            tracing::warn!(bucket, %error, "couldn't make sure the bucket is there");
        }
    }
    let mut tick = tokio::time::interval(ORPHAN_EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tick.tick().await;
    tokio::pin!(stop);
    loop {
        tokio::select! {
            () = &mut stop => return,
            _ = tick.tick() => {}
        }
        match clean_up_orphans(&pool, &objects, OffsetDateTime::now_utc()).await {
            Ok(0) => {}
            Ok(n) => tracing::info!(deleted = n, "media: orphaned uploads deleted"),
            Err(error) => tracing::error!(?error, "media: the orphan cleanup failed"),
        }
    }
}

/// How often the media role checks storage for the status page.
const STORAGE_CHECK_EVERY: Duration = Duration::from_secs(30);

/// Keeps `storageReachable` in this process's beat up to date (the status page's "Pictures and files"), as Java's
/// `S3StorageProbe` does for its own beat.
pub async fn report_storage_periodically(
    objects: ObjectStore,
    signals: platform::heartbeat::Signals,
    stop: impl Future<Output = ()>,
) {
    let mut tick = tokio::time::interval(STORAGE_CHECK_EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tokio::pin!(stop);
    loop {
        tokio::select! {
            () = &mut stop => return,
            _ = tick.tick() => {}
        }
        let reachable = objects.bucket_exists(PUBLIC_BUCKET).await.is_ok_and(|there| there);
        signals.set("storageReachable", reachable);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The limits are Java's `app.media.limits` (application.yml), kind by kind, in its order.
    #[test]
    fn the_limits_are_java_s() {
        let yml = include_str!("../../../../../backend/src/main/resources/application.yml");
        let limits = &yml[yml.find("    limits:\n").expect("app.media.limits")..];
        let mut at = 0;
        for (kind, max, types) in KINDS {
            let i = limits[at..].find(&format!("      {kind}:\n")).map_or_else(|| panic!("{kind}"), |i| at + i);
            let block = &limits[i..];
            assert!(block.contains(&format!("max-bytes: {max}")), "{kind}'s size");
            assert!(block.contains(&format!("content-types: [{}]", types.join(", "))), "{kind}'s types");
            at = i + 1;
        }
        assert!(yml.contains(&format!("public-bucket: {PUBLIC_BUCKET}")));
        assert!(yml.contains(&format!("private-bucket: {PRIVATE_BUCKET}")));
        assert!(yml.contains("upload-url-ttl: 10m") && yml.contains("orphan-ttl: 24h"));
    }

    #[test]
    fn purposes_are_java_s() {
        let java = include_str!("../../../../../backend/src/main/java/pt/vclubroom/media/api/MediaPurpose.java");
        let all = [
            UploadPurpose::PostAttachment,
            UploadPurpose::ChatAttachment,
            UploadPurpose::ClubAvatar,
            UploadPurpose::ClubBanner,
            UploadPurpose::EventCover,
            UploadPurpose::ProfileBanner,
            UploadPurpose::ProfilePicture,
            UploadPurpose::GroupPicture,
            UploadPurpose::Emoji,
        ];
        for purpose in all {
            let line = java.lines().find(|l| l.trim_start().starts_with(&format!("{}(", purpose.as_str())));
            let line = line.unwrap_or_else(|| panic!("{}", purpose.as_str()));
            assert_eq!(line.contains("(true,"), purpose.is_public(), "{}'s bucket", purpose.as_str());
            assert_eq!(line.contains("allOf"), purpose.allows("VIDEO"), "{}'s kinds", purpose.as_str());
        }
        assert_eq!(UploadPurpose::parse("EMOJI"), Some(UploadPurpose::Emoji));
        assert_eq!(UploadPurpose::parse("emoji"), None);
    }

    #[test]
    fn a_body_is_checked_as_java_s_bean_validation() {
        let body: NewUpload = serde_json::from_str(r#"{"fileName":" ","contentType":"","sizeBytes":null}"#).unwrap();
        let problem = body.validate().unwrap_err();
        let fields: Vec<_> = problem.errors.iter().map(|e| (e.field.as_str(), e.message.as_str())).collect();
        assert_eq!(
            fields,
            [
                ("purpose", "must not be null"),
                ("fileName", "must not be blank"),
                ("contentType", "must not be blank"),
                ("sizeBytes", "must be greater than 0")
            ]
        );
        let long: NewUpload = serde_json::from_value(
            serde_json::json!({"purpose":"EMOJI","fileName":"a".repeat(256),"contentType":"image/png","sizeBytes":1}),
        )
        .unwrap();
        assert_eq!(long.validate().unwrap_err().errors[0].message, "size must be between 0 and 255");
    }
}
