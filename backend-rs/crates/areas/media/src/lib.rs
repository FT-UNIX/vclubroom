//! Uploaded files (ARCHITECTURE.md §1): upload slots and their completion ([`uploads`], the API role), the orphan
//! cleanup (the media role), and what other areas need: attaching an upload to what it was made for and the address
//! of a file: a public one's plain address, a private one's signed download address ([`views`], for the forum's
//! attachments since E61-S09; the other private callers are still Java's).

pub mod retention;
pub mod scrub;
pub mod uploads;

pub mod dimensions;
pub mod magic;
pub mod sizes;

use std::collections::HashMap;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use platform::http::extract::{Body, PathParam};
use platform::http::{ApiProblem, ApiRoutes, Me, Scope};
use platform::objects::ObjectStore;
use platform::state::AppState;
use platform::storage::PublicFiles;
use sqlx::{PgConnection, PgExecutor};
use time::OffsetDateTime;
use uuid::Uuid;

/// What an upload was made for: Java's `MediaPurpose`, the ones moved areas attach.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Purpose {
    Emoji,
    EventCover,
    PostAttachment,
    /// A conversation message's file (E61-S09a); later club chat's too.
    ChatAttachment,
    /// A group conversation's picture (E61-S09a).
    GroupPicture,
    /// Someone's uploaded profile picture (#597 A).
    ProfilePicture,
    /// A profile look's banner (#1320).
    ProfileBanner,
}

impl Purpose {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Emoji => "EMOJI",
            Self::EventCover => "EVENT_COVER",
            Self::PostAttachment => "POST_ATTACHMENT",
            Self::ChatAttachment => "CHAT_ATTACHMENT",
            Self::GroupPicture => "GROUP_PICTURE",
            Self::ProfilePicture => "PROFILE_PICTURE",
            Self::ProfileBanner => "PROFILE_BANNER",
        }
    }
}

/// The media role's kind for a file to delete from storage once its row is DELETED ([`discard`]).
pub const DISCARDED: &str = "media.discarded";

/// Java's `MediaCatalog.discard`: the owner's file is gone for good. Its row becomes DELETED in the caller's
/// transaction, and the media role deletes the file once that commits (outbox `rust_media`), as Java deletes it after
/// the commit. Someone else's file, or one already deleted, is left alone.
///
/// # Errors
/// The database's.
pub async fn discard(conn: &mut PgConnection, id: Uuid, owner: Uuid) -> Result<(), sqlx::Error> {
    let gone = sqlx::query!(
        "UPDATE media.media_objects SET status = 'DELETED', version = version + 1
         WHERE id = $1 AND owner_id = $2 AND status <> 'DELETED'
         RETURNING bucket, storage_key",
        id,
        owner
    )
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(file) = gone {
        let payload = serde_json::json!({ "mediaId": id, "bucket": file.bucket, "key": file.storage_key });
        platform::outbox::append(conn, platform::outbox::Target::RustMedia, DISCARDED, &payload).await?;
    }
    Ok(())
}

/// Java's public purposes: their files are at a plain address, nothing signed.
const PUBLIC: [&str; 6] = ["CLUB_AVATAR", "CLUB_BANNER", "EVENT_COVER", "PROFILE_BANNER", "PROFILE_PICTURE", "EMOJI"];

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    /// 422 `MEDIA_NOT_ATTACHABLE`, with Java's words.
    NotAttachable(String),
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl From<uploads::Error> for ApiProblem {
    fn from(e: uploads::Error) -> Self {
        match e {
            uploads::Error::Db(e) => e.into(),
            uploads::Error::Storage(e) => Self::internal("object storage", &e),
            uploads::Error::Refused(p) => ApiProblem(p),
        }
    }
}

/// Upload slots and their completion: the media area for tokens.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().post("/api/media/uploads", Scope::MediaWrite, create_upload).post(
        "/api/media/{mediaId}/complete",
        Scope::MediaWrite,
        complete_upload,
    )
}

async fn create_upload(
    State(state): State<AppState>,
    Me(me): Me,
    Body(new): Body<Option<uploads::NewUpload>>,
) -> Result<(StatusCode, Json<uploads::Slot>), ApiProblem> {
    let new = new.unwrap_or_default().validate().map_err(ApiProblem)?;
    let slot = uploads::create_slot(&state.pool, storage(&state)?, me.0, new, OffsetDateTime::now_utc()).await?;
    Ok((StatusCode::CREATED, Json(slot)))
}

async fn complete_upload(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
) -> Result<Json<uploads::Completed>, ApiProblem> {
    Ok(Json(uploads::complete(&state.pool, storage(&state)?, me.0, id).await?))
}

/// The object store, which the `api` role always has (`server` builds it for `api` and `media`): a 500 otherwise.
fn storage(state: &AppState) -> Result<&platform::objects::ObjectStore, ApiProblem> {
    state.objects.as_ref().ok_or_else(|| {
        tracing::error!("an upload route ran in a role without object storage");
        ApiProblem::from(domain::problem::Problem::new(500, "INTERNAL_ERROR", "Something went wrong on our side."))
    })
}

/// Attaches uploads, in the caller's transaction: each must be its owner's, made for this purpose, and uploaded and
/// not attached yet (READY). #1512: never one already attached, so a file from a post a moderator removed can't come
/// back on a new one without a new upload (edits never attach: they keep their own files). The rows are locked, as Java's `findAllForUpdate`; the version moves for Java's
/// optimistic lock.
///
/// # Errors
/// [`Error::NotAttachable`] at the first file that isn't, or when some don't exist.
pub async fn attach(
    conn: &mut PgConnection,
    ids: &[Uuid],
    owner: Uuid,
    purpose: Purpose,
    now: OffsetDateTime,
) -> Result<(), Error> {
    if ids.is_empty() {
        return Ok(());
    }
    let rows = sqlx::query!(
        "SELECT id, owner_id, purpose, status FROM media.media_objects WHERE id = ANY($1) FOR UPDATE",
        ids
    )
    .fetch_all(&mut *conn)
    .await?;
    let found: HashMap<Uuid, _> = rows.into_iter().map(|r| (r.id, r)).collect();
    let mut distinct = ids.to_vec();
    distinct.sort_unstable();
    distinct.dedup();
    if found.len() != distinct.len() {
        return Err(Error::NotAttachable("Some media do not exist.".into()));
    }
    for id in ids {
        let file = &found[id];
        let ours = file.owner_id == owner && file.purpose == purpose.as_str();
        if !ours || file.status != "READY" {
            return Err(Error::NotAttachable(format!("Media {id} cannot be attached here.")));
        }
        sqlx::query!(
            "UPDATE media.media_objects SET status = 'ATTACHED', attached_at = $2, version = version + 1
             WHERE id = $1 AND status = 'READY'",
            id,
            now
        )
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// The addresses of public files that aren't deleted, by id; a private or deleted one is left out.
///
/// # Errors
/// The database's.
pub async fn public_urls(
    db: impl PgExecutor<'_>,
    files: &PublicFiles,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, String>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query!(
        "SELECT id, bucket, storage_key, purpose FROM media.media_objects WHERE id = ANY($1) AND status <> 'DELETED'",
        ids
    )
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .filter(|r| PUBLIC.contains(&r.purpose.as_str()))
        .map(|r| (r.id, files.url(&r.bucket, &r.storage_key)))
        .collect())
}

/// A public file as Java shows it (`MediaView`): no name, which can carry personal details on a public file.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: Uuid,
    /// `IMAGE`, `VIDEO` or `AUDIO`.
    pub kind: String,
    pub content_type: String,
    pub size_bytes: i64,
    /// As displayed, once measured (E62-S03); null before, and for audio or a header that couldn't be read.
    pub width: Option<i32>,
    pub height: Option<i32>,
    pub url: String,
    /// Only private attachments carry their file's name; never these.
    pub name: Option<String>,
}

/// Public files that aren't deleted, as Java's `MediaCatalog.resolve` shows them, by id. A private or deleted one is
/// left out: the areas that call this show public files only (an event's cover).
///
/// # Errors
/// The database's.
pub async fn public_views(
    db: impl PgExecutor<'_>,
    files: &PublicFiles,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, View>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query!(
        "SELECT id, kind, content_type, size_bytes, width, height, bucket, storage_key, purpose FROM media.media_objects
         WHERE id = ANY($1) AND status <> 'DELETED'",
        ids
    )
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .filter(|r| PUBLIC.contains(&r.purpose.as_str()))
        .map(|r| {
            let url = files.url(&r.bucket, &r.storage_key);
            (
                r.id,
                View {
                    id: r.id,
                    kind: r.kind,
                    content_type: r.content_type,
                    size_bytes: r.size_bytes,
                    width: r.width,
                    height: r.height,
                    url,
                    name: None,
                },
            )
        })
        .collect())
}

/// How long a private file's address works (Java's `app.media.download-url-ttl`).
pub const DOWNLOAD_TTL: std::time::Duration = std::time::Duration::from_mins(15);

/// Files that aren't deleted, as Java's `MediaCatalog.resolve` shows them, by id: a public one at its plain address,
/// a private one (an attachment) at a signed address good for [`DOWNLOAD_TTL`], with its file's name. Without storage
/// (a role that has none) private files are left out.
///
/// # Errors
/// The database's.
pub async fn views(
    db: impl PgExecutor<'_>,
    files: &PublicFiles,
    objects: Option<&ObjectStore>,
    ids: &[Uuid],
    now: OffsetDateTime,
) -> Result<HashMap<Uuid, View>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query!(
        "SELECT id, kind, content_type, size_bytes, width, height, bucket, storage_key, purpose, original_filename
         FROM media.media_objects WHERE id = ANY($1) AND status <> 'DELETED'",
        ids
    )
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|r| {
            let public = PUBLIC.contains(&r.purpose.as_str());
            let url = if public {
                files.url(&r.bucket, &r.storage_key)
            } else {
                let signed = objects?.presign_download(&r.bucket, &r.storage_key, DOWNLOAD_TTL, now);
                signed.map_err(|e| tracing::warn!(error = %e, media = %r.id, "can't sign a download")).ok()?
            };
            let view = View {
                id: r.id,
                kind: r.kind,
                content_type: r.content_type,
                size_bytes: r.size_bytes,
                width: r.width,
                height: r.height,
                url,
                name: if public { None } else { r.original_filename },
            };
            Some((r.id, view))
        })
        .collect())
}

#[cfg(feature = "testing")]
pub mod testing {
    use platform::db::PgPool;
    use uuid::Uuid;

    /// An uploaded image (READY) of that owner and purpose, as Java's upload completion leaves it.
    ///
    /// # Panics
    /// The insert fails.
    pub async fn upload(pool: &PgPool, owner: Uuid, purpose: &str) -> Uuid {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO media.media_objects (id, owner_id, purpose, kind, content_type, size_bytes, bucket, storage_key,
                                              status, created_at)
             VALUES ($1, $2, $3, 'IMAGE', 'image/png', 70, 'media-public', $4, 'READY', now())",
        )
        .bind(id)
        .bind(owner)
        .bind(purpose)
        .bind(format!("test/{id}.png"))
        .execute(pool)
        .await
        .expect("an upload");
        id
    }
}
