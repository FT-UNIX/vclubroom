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

/// #1512 (the code review): how many uploads one person may have waiting to be sent (PENDING) from the last
/// [`BUDGET_WINDOW`], and their bytes. A PENDING upload goes after [`PENDING_TTL`], so the budget comes back on its own.
pub const BUDGET_FILES: i64 = 20;
pub const BUDGET_BYTES: i64 = 500 * 1024 * 1024;
pub const BUDGET_WINDOW: time::Duration = time::Duration::hours(1);

/// A pending file and a URL to upload it to; `MEDIA_TOO_MANY_PENDING` past the owner's budget ([`BUDGET_FILES`]),
/// decided under a lock on the owner so two requests at once can't both squeeze in.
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
    let mut tx = pool.begin().await?;
    sqlx::query!("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 1512))", owner.to_string())
        .execute(&mut *tx)
        .await?;
    let waiting = sqlx::query!(
        r#"SELECT count(*) AS "files!", COALESCE(sum(size_bytes), 0)::bigint AS "bytes!" FROM media.media_objects
           WHERE owner_id = $1 AND status = 'PENDING' AND created_at > $2"#,
        owner,
        now - BUDGET_WINDOW
    )
    .fetch_one(&mut *tx)
    .await?;
    if waiting.files >= BUDGET_FILES || waiting.bytes.saturating_add(size_bytes) > BUDGET_BYTES {
        return Err(rule(
            "MEDIA_TOO_MANY_PENDING",
            "You have too many files waiting to be sent. Send or remove some first, or try again in an hour.",
        ));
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
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let upload = objects.presign_upload(bucket, &key, &content_type, size_bytes, UPLOAD_URL_TTL, now)?;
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
///
/// #1468, #1512: the file moves to its final key, which its upload link (good for a few more minutes) can't write to,
/// and the upload's key is removed: what was checked is what's shown, and nobody can swap or grow it after posting. A
/// picture loses its metadata on the way ([`crate::scrub`]) and must fit its purpose's pixel budget
/// ([`pixel_budget`]); every file must start as its type's files do ([`crate::magic`]). Any of those failing is
/// `MEDIA_REJECTED`, like a mismatched type: Java took the file as it came.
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
        tracing::info!(media = %id, "upload refused: it doesn't match its declared type or size");
        return Err(rule("MEDIA_REJECTED", REJECTED));
    }
    if file.status != "PENDING" {
        return Err(rule("MEDIA_NOT_PENDING", "Upload already completed."));
    }
    let key = final_key(&file.storage_key);
    let len = u64::try_from(stored.size_bytes).unwrap_or(0);
    let (size, stripped) = if file.kind == "IMAGE" {
        let original = objects.read_range(&file.bucket, &file.storage_key, 0..len).await?;
        let purpose = UploadPurpose::parse(&file.purpose).unwrap_or(UploadPurpose::PostAttachment);
        let clean = match checked_picture(purpose, &file.content_type, &original).await {
            Ok(clean) => clean,
            Err(Unkept::Rejected(why)) => {
                return reject(tx, objects, id, &file.bucket, &file.storage_key, None, why).await;
            }
            Err(Unkept::TooManyPixels(budget)) => {
                // the upload goes as any refused one; the answer is the budget's (a storage error stays one)
                return match reject(tx, objects, id, &file.bucket, &file.storage_key, None, "too many pixels").await {
                    Ok(_) | Err(Error::Refused(_)) => Err(too_many_pixels(budget)),
                    Err(other) => Err(other),
                };
            }
        };
        let size = i64::try_from(clean.len()).unwrap_or(i64::MAX);
        objects.put(&file.bucket, &key, &file.content_type, clean).await?;
        (size, Some(OffsetDateTime::now_utc()))
    } else {
        // Copied in storage, then checked there: whatever the link wrote meanwhile, the copy is what's kept
        objects.copy(&file.bucket, &file.storage_key, &key).await?;
        let copied = objects.head(&file.bucket, &key).await?.map(|s| s.size_bytes);
        let head_len = (crate::magic::NEEDED as u64).min(len);
        let head = objects.read_range(&file.bucket, &key, 0..head_len).await?;
        if copied != Some(stored.size_bytes) || !crate::magic::matches(&file.content_type, &head) {
            let why = "The uploaded file does not match the declared type or size.";
            return reject(tx, objects, id, &file.bucket, &file.storage_key, Some(&key), why).await;
        }
        (stored.size_bytes, None)
    };
    objects.delete(&file.bucket, &file.storage_key).await?;
    sqlx::query!(
        "UPDATE media.media_objects SET status = 'READY', size_bytes = $2, content_type = $3, storage_key = $4,
                metadata_stripped_at = $5, version = version + 1
         WHERE id = $1",
        id,
        size,
        file.content_type,
        key,
        stripped
    )
    .execute(&mut *tx)
    .await?;
    crate::sizes::announce(&mut tx, id, &file.kind).await?;
    tx.commit().await?;
    Ok(Completed { id, kind: file.kind, content_type: file.content_type, size_bytes: size, status: "READY".to_owned() })
}

/// Where a completed file lives: next to its upload's key, which its upload link can't write to.
fn final_key(upload_key: &str) -> String {
    format!("{upload_key}{FINAL}")
}

/// The end of a completed file's key ([`final_key`]); the upload's key is the rest.
pub const FINAL: &str = "-final";

/// A refused upload (`MEDIA_REJECTED`): its files go, its row is kept as DELETED (even though the answer is a
/// refusal), as for a mismatched type.
async fn reject(
    mut tx: sqlx::Transaction<'_, sqlx::Postgres>,
    objects: &ObjectStore,
    id: Uuid,
    bucket: &str,
    upload_key: &str,
    copied: Option<&str>,
    why: &str,
) -> Result<Completed, Error> {
    objects.delete(bucket, upload_key).await?;
    if let Some(copied) = copied {
        objects.delete(bucket, copied).await?;
    }
    sqlx::query!("UPDATE media.media_objects SET status = 'DELETED', version = version + 1 WHERE id = $1", id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    tracing::info!(media = %id, "upload refused: {why}"); // the why stays here; the person gets the words
    Err(rule("MEDIA_REJECTED", REJECTED))
}

/// S1468-1: what a refused upload says (failure-copy), whatever the reason was.
pub const REJECTED: &str = "This file can't be used. Try a different one.";

/// #1512: the most pixels a picture for this purpose may have, and the longest side, so a small file can't make
/// every viewer's browser decode a huge one: emoji 512 × 512, attachments about 50 megapixels, the rest 4096².
#[must_use]
pub const fn pixel_budget(purpose: UploadPurpose) -> (u64, u32) {
    match purpose {
        UploadPurpose::Emoji => (512 * 512, 512),
        UploadPurpose::PostAttachment | UploadPurpose::ChatAttachment => (50_000_000, crate::dimensions::MAX_SIDE),
        _ => (4096 * 4096, crate::dimensions::MAX_SIDE),
    }
}

/// Why a picture can't be kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unkept {
    /// Not the picture its type says, or unreadable: answered as any refused upload (`MEDIA_REJECTED`).
    Rejected(&'static str),
    /// Over its purpose's pixel budget: its own code, with the budget (#1512).
    TooManyPixels(u64),
}

/// The budget in megapixels as the app shows it, never above the real one: "50", "16.7", "0.26".
fn megapixels(pixels: u64) -> String {
    #[allow(clippy::cast_precision_loss)] // a picture's pixel count
    let mp = pixels as f64 / 1_000_000.0;
    let shown = if mp >= 1.0 { (mp * 10.0).floor() / 10.0 } else { (mp * 100.0).floor() / 100.0 };
    let text = format!("{shown}");
    text.strip_suffix(".0").map_or(text.clone(), str::to_owned)
}

/// 422 `MEDIA_TOO_MANY_PIXELS` (#1512): the limit in megapixels first in the detail, for the app's LIMITS, and in
/// `limit`; the person's words are the app's ("This picture is too big to use. Choose one under {n} megapixels.").
fn too_many_pixels(budget: u64) -> Error {
    let mp = megapixels(budget);
    Error::Refused(Box::new(
        Problem::new(422, "MEDIA_TOO_MANY_PIXELS", format!("{mp} megapixels at most for this picture."))
            .with("limit", mp),
    ))
}

/// The picture to keep: without its metadata, the type it says, and within its purpose's pixel budget; or why not.
async fn checked_picture(purpose: UploadPurpose, content_type: &str, original: &[u8]) -> Result<Vec<u8>, Unkept> {
    let mismatch = Unkept::Rejected("The uploaded file does not match the declared type or size.");
    if !crate::magic::matches(content_type, original) {
        return Err(mismatch);
    }
    let clean = crate::scrub::strip(content_type, original).map_err(|_| mismatch)?;
    let len = clean.len() as u64;
    let read = |range: std::ops::Range<u64>| {
        let part =
            usize::try_from(range.start).ok().zip(usize::try_from(range.end).ok()).and_then(|(a, b)| clean.get(a..b));
        std::future::ready(Ok::<_, std::convert::Infallible>(part.map(<[u8]>::to_vec).unwrap_or_default()))
    };
    // A size that can't be told (a side past dimensions::MAX_SIDE, a header it can't read) can't be within budget
    let Ok(Some(size)) = crate::dimensions::measure(content_type, len, read).await else { return Err(mismatch) };
    let (most, longest) = pixel_budget(purpose);
    if u64::from(size.width) * u64::from(size.height) > most || size.width.max(size.height) > longest {
        return Err(Unkept::TooManyPixels(most));
    }
    Ok(clean)
}

/// What [`strip_existing`] did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Stripped {
    /// Pictures rewritten without their metadata.
    pub cleaned: u64,
    /// Pictures that had none: marked, not rewritten.
    pub already_clean: u64,
    /// Not there any more, or not what their type says: marked and left as they are.
    pub skipped: u64,
}

/// #1468's one-off for pictures uploaded before it, run by an admin (`strip-metadata`): each READY or ATTACHED image
/// not yet stripped, `batch` at a time, rewritten in place (its address is stored in other places, such as a
/// profile's picture) and marked, so a second run, or one cut short, only does what's left. A storage error stops it.
///
/// # Errors
/// The database's or storage's.
pub async fn strip_existing(pool: &PgPool, objects: &ObjectStore, batch: i64) -> Result<Stripped, Error> {
    let mut done = Stripped::default();
    // The code review: keyset paging, not a fresh scan of the whole table per batch
    let mut after: Option<(OffsetDateTime, Uuid)> = None;
    loop {
        let files = sqlx::query!(
            "SELECT id, content_type, bucket, storage_key, created_at FROM media.media_objects
             WHERE kind = 'IMAGE' AND status IN ('READY', 'ATTACHED') AND metadata_stripped_at IS NULL
               AND ($2::timestamptz IS NULL OR (created_at, id) > ($2::timestamptz, $3::uuid))
             ORDER BY created_at, id LIMIT $1",
            batch,
            after.map(|a| a.0),
            after.map(|a| a.1)
        )
        .fetch_all(pool)
        .await?;
        if files.is_empty() {
            return Ok(done);
        }
        after = files.last().map(|f| (f.created_at, f.id));
        for file in files {
            let found = objects.head(&file.bucket, &file.storage_key).await?;
            let original = match found {
                Some(found) => {
                    let len = u64::try_from(found.size_bytes).unwrap_or(0);
                    match objects.read_range(&file.bucket, &file.storage_key, 0..len).await {
                        Ok(bytes) => Some(bytes),
                        Err(StorageError::Status(404) | StorageError::Short) => None,
                        Err(e) => return Err(e.into()),
                    }
                }
                None => None,
            };
            let mut size = None;
            match original.as_deref().map(|o| (o, crate::scrub::strip(&file.content_type, o))) {
                Some((o, Ok(clean))) if clean != o && !decodes_alike(o, &clean) => {
                    // the code review: the original stays rather than be replaced by something that doesn't draw
                    tracing::warn!(id = %file.id, "a rewrite that doesn't decode like its original: left as it is");
                    done.skipped += 1;
                }
                Some((o, Ok(clean))) if clean != o => {
                    size = Some(i64::try_from(clean.len()).unwrap_or(i64::MAX));
                    objects.put(&file.bucket, &file.storage_key, &file.content_type, clean).await?;
                    // the code review: the row may have gone while we wrote; then so does the file
                    let still = sqlx::query_scalar!(
                        r#"SELECT EXISTS (SELECT 1 FROM media.media_objects WHERE id = $1 AND status <> 'DELETED') AS "still!""#,
                        file.id
                    )
                    .fetch_one(pool)
                    .await?;
                    if !still {
                        objects.delete(&file.bucket, &file.storage_key).await?;
                        continue;
                    }
                    done.cleaned += 1;
                }
                Some((_, Ok(_))) => done.already_clean += 1,
                Some((_, Err(e))) => {
                    tracing::warn!(id = %file.id, %e, "a picture that isn't what its type says: left as it is");
                    done.skipped += 1;
                }
                None => done.skipped += 1,
            }
            sqlx::query!(
                "UPDATE media.media_objects SET metadata_stripped_at = now(), size_bytes = COALESCE($2, size_bytes),
                        version = version + 1
                 WHERE id = $1",
                file.id,
                size
            )
            .execute(pool)
            .await?;
        }
    }
}

/// The code review on #1468: a rewrite replaces an original only if it decodes, to the same size.
fn decodes_alike(original: &[u8], clean: &[u8]) -> bool {
    let reader =
        |bytes: &[u8]| image::ImageReader::new(std::io::Cursor::new(bytes.to_vec())).with_guessed_format().ok();
    let Some(before) = reader(original).and_then(|r| r.into_dimensions().ok()) else { return false };
    reader(clean).and_then(|r| r.decode().ok()).is_some_and(|picture| (picture.width(), picture.height()) == before)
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
         WHERE (status = 'READY' AND created_at < $1) OR (status = 'PENDING' AND created_at < $3)
         ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED",
        now - ORPHAN_TTL,
        ORPHAN_BATCH,
        now - PENDING_TTL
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
    sweep_upload_keys(pool, objects, now).await;
    Ok(deleted)
}

/// #1512: how long a slot waits for its upload before it goes (its link works for [`UPLOAD_URL_TTL`]).
pub const PENDING_TTL: time::Duration = time::Duration::hours(1);

/// #1512: a completed file's upload key, written again by its link in the minutes it still worked, is never shown
/// but could be fetched by whoever knows it; each run removes those of files whose links have since expired. Three
/// hours back, so a run that's late or skipped once still covers them. A failure waits for the next run.
async fn sweep_upload_keys(pool: &PgPool, objects: &ObjectStore, now: OffsetDateTime) {
    let expired = time::Duration::try_from(UPLOAD_URL_TTL).unwrap_or(time::Duration::ZERO);
    let done = sqlx::query!(
        "SELECT bucket, storage_key FROM media.media_objects
         WHERE storage_key LIKE '%-final' AND created_at BETWEEN $1 AND $2",
        now - time::Duration::hours(3),
        now - expired
    )
    .fetch_all(pool)
    .await;
    let done = match done {
        Ok(done) => done,
        Err(error) => return tracing::warn!(%error, "couldn't list completed uploads"),
    };
    for file in done {
        let upload = file.storage_key.strip_suffix(FINAL).unwrap_or(&file.storage_key);
        if let Err(error) = objects.delete(&file.bucket, upload).await {
            tracing::warn!(bucket = file.bucket, key = upload, %error, "couldn't remove an upload's key");
        }
    }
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

    /// #1512: the budget's own code, its limit in megapixels first in the detail and in `limit`, never above the
    /// real one.
    #[test]
    fn too_many_pixels_says_the_limit_first() {
        assert_eq!(megapixels(50_000_000), "50");
        assert_eq!(megapixels(4096 * 4096), "16.7");
        assert_eq!(megapixels(512 * 512), "0.26");
        let Error::Refused(problem) = too_many_pixels(4096 * 4096) else { panic!("a refusal") };
        assert_eq!((problem.status, problem.code.as_str()), (422, "MEDIA_TOO_MANY_PIXELS"));
        assert!(problem.detail.as_deref().unwrap_or("").starts_with("16.7 megapixels"));
        assert_eq!(problem.extensions.get("limit").map(String::as_str), Some("16.7"));
    }
    use super::*;

    /// A PNG with this header and nothing in it: enough for the checks, which never decode pixels.
    fn png_of(width: u32, height: u32) -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        b.extend(width.to_be_bytes());
        b.extend(height.to_be_bytes());
        b.extend([8, 6, 0, 0, 0, 0, 0, 0, 0]); // depth, colour, compression, filter, interlace; the CRC
        b.extend(b"\0\0\0\0IEND\xae\x42\x60\x82");
        b
    }

    /// #1512: a small file can't claim a huge picture, each purpose with its budget.
    #[tokio::test]
    async fn a_picture_past_its_pixel_budget_is_refused() {
        let bomb = png_of(20_000, 20_000);
        assert!(bomb.len() < 100);
        for purpose in [UploadPurpose::PostAttachment, UploadPurpose::ProfilePicture, UploadPurpose::Emoji] {
            assert!(checked_picture(purpose, "image/png", &bomb).await.is_err(), "{purpose:?}");
        }
        let photo = png_of(6000, 4000); // 24 MP: an attachment, not a profile picture
        assert!(checked_picture(UploadPurpose::ChatAttachment, "image/png", &photo).await.is_ok());
        assert!(checked_picture(UploadPurpose::ClubBanner, "image/png", &photo).await.is_err());
        assert!(checked_picture(UploadPurpose::ClubBanner, "image/png", &png_of(4096, 4096)).await.is_ok());
        assert!(checked_picture(UploadPurpose::Emoji, "image/png", &png_of(512, 512)).await.is_ok());
        assert_eq!(
            checked_picture(UploadPurpose::Emoji, "image/png", &png_of(513, 100)).await.err(),
            Some(Unkept::TooManyPixels(512 * 512)),
            "the budget, for MEDIA_TOO_MANY_PIXELS"
        );
        // Past dimensions::MAX_SIDE its size can't be told, so it's refused too
        assert!(checked_picture(UploadPurpose::PostAttachment, "image/png", &png_of(40_000, 10)).await.is_err());
    }

    /// #1512: a picture must start as its type's files do: a page sent as a PNG isn't one.
    #[tokio::test]
    async fn a_picture_that_is_something_else_is_refused() {
        let page = b"<html><script>alert(1)</script></html>".to_vec();
        assert!(checked_picture(UploadPurpose::PostAttachment, "image/png", &page).await.is_err());
        assert!(checked_picture(UploadPurpose::PostAttachment, "image/jpeg", &png_of(10, 10)).await.is_err());
    }

    #[test]
    fn a_completed_file_has_its_own_key() {
        assert_eq!(final_key("post_attachment/2026/12/x"), "post_attachment/2026/12/x-final");
        assert_eq!(final_key("k").strip_suffix(FINAL), Some("k"));
    }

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
