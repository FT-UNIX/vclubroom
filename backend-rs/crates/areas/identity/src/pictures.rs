//! Settings › Profile › picture (#597 A; Java's `ProfilePictureService` and `User`'s picture rules, E42-S01): the 42
//! picture (the default), initials, or a picture I uploaded. An upload is kept while another source shows, so it can
//! come back; only a new upload or "Delete uploaded picture" removes it, and then the file goes for good
//! ([`media::discard`]). E42-S02: while an admin's removal of the 42 picture holds, it can't be chosen.

use domain::problem::Problem;
use platform::storage::PublicFiles;
use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::names::micros;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    UserNotFound,
    NoFortyTwoPicture,
    FortyTwoPictureRemoved,
    NoUploadedPicture,
    InvalidSource,
    MediaIdRequired,
    /// media's words (422 `MEDIA_NOT_ATTACHABLE`).
    NotAttachable(String),
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        match self {
            Self::UserNotFound => Problem::new(404, "USER_NOT_FOUND", "We couldn't find that person."),
            Self::NoFortyTwoPicture => {
                Problem::new(422, "NO_FORTY_TWO_PICTURE", "There's no 42 picture to use. Link 42 first.")
            }
            Self::FortyTwoPictureRemoved => Problem::new(
                422,
                "FORTY_TWO_PICTURE_REMOVED",
                "Your 42 picture isn't there any more. Upload one instead.",
            ),
            Self::NoUploadedPicture => Problem::new(422, "NO_UPLOADED_PICTURE", "Upload a picture first."),
            Self::InvalidSource => Problem::new(
                400,
                "PICTURE_SOURCE_INVALID",
                "Choose where the profile picture comes from: FORTY_TWO, UPLOAD or INITIALS.",
            ),
            Self::MediaIdRequired => Problem::new(400, "MEDIA_ID_REQUIRED", "Upload the picture first."),
            Self::NotAttachable(words) => Problem::new(422, "MEDIA_NOT_ATTACHABLE", words.clone()),
        }
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl From<Refusal> for Error {
    fn from(r: Refusal) -> Self {
        Self::Refused(r)
    }
}

impl From<media::Error> for Error {
    fn from(e: media::Error) -> Self {
        match e {
            media::Error::Db(e) => Self::Db(e),
            media::Error::NotAttachable(words) => Self::Refused(Refusal::NotAttachable(words)),
        }
    }
}

/// source: `FORTY_TWO`, `UPLOAD` or `INITIALS`. url: what everyone sees (null: initials). The others: what I can switch
/// to (Java's `MyPicture`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyPicture {
    pub source: String,
    pub url: Option<String>,
    pub forty_two_url: Option<String>,
    pub uploaded_url: Option<String>,
}

struct Pictures {
    avatar_source: Option<String>,
    ft_avatar_url: Option<String>,
    ft_avatar_removed_url: Option<String>,
    avatar_media_id: Option<Uuid>,
    avatar_upload_url: Option<String>,
    avatar_url: Option<String>,
}

impl Pictures {
    fn forty_two_removed(&self) -> bool {
        self.ft_avatar_removed_url.is_some() && self.ft_avatar_removed_url == self.ft_avatar_url
    }

    /// What everyone sees, from the choice: never chosen means the 42 picture when there is one (the default).
    fn shown(&self) -> Option<String> {
        match self.avatar_source.as_deref().unwrap_or("FORTY_TWO") {
            "UPLOAD" => self.avatar_upload_url.clone(),
            "INITIALS" => None,
            _ => {
                if self.forty_two_removed() {
                    None
                } else {
                    self.ft_avatar_url.clone()
                }
            }
        }
    }

    fn view(&self) -> MyPicture {
        let source = match self.avatar_source.as_deref() {
            Some(s) => s.to_owned(),
            None if self.ft_avatar_url.is_some() && !self.forty_two_removed() => "FORTY_TWO".to_owned(),
            None => "INITIALS".to_owned(),
        };
        MyPicture {
            source,
            url: self.avatar_url.clone(),
            forty_two_url: if self.forty_two_removed() { None } else { self.ft_avatar_url.clone() },
            uploaded_url: self.avatar_upload_url.clone(),
        }
    }
}

async fn load(conn: &mut PgConnection, user: Uuid) -> Result<Pictures, Error> {
    let found = sqlx::query_as!(
        Pictures,
        "SELECT avatar_source, ft_avatar_url, ft_avatar_removed_url, avatar_media_id, avatar_upload_url, avatar_url
         FROM identity.users WHERE id = $1 FOR UPDATE",
        user
    )
    .fetch_optional(&mut *conn)
    .await?;
    found.ok_or_else(|| Refusal::UserNotFound.into())
}

async fn store(conn: &mut PgConnection, user: Uuid, p: &Pictures, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE identity.users SET avatar_source = $2, avatar_media_id = $3, avatar_upload_url = $4, avatar_url = $5,
                updated_at = $6, version = version + 1
         WHERE id = $1",
        user,
        p.avatar_source,
        p.avatar_media_id,
        p.avatar_upload_url,
        p.avatar_url,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// My picture and what I can switch to.
///
/// # Errors
/// `USER_NOT_FOUND`; the database's.
pub async fn mine(conn: &mut PgConnection, user: Uuid) -> Result<MyPicture, Error> {
    Ok(load(conn, user).await?.view())
}

/// Use the 42 picture, my uploaded one, or initials.
///
/// # Errors
/// `USER_NOT_FOUND`, `NO_FORTY_TWO_PICTURE`, `FORTY_TWO_PICTURE_REMOVED`, `NO_UPLOADED_PICTURE`,
/// `PICTURE_SOURCE_INVALID`; the database's.
pub async fn choose(
    conn: &mut PgConnection,
    user: Uuid,
    source: Option<&str>,
    now: OffsetDateTime,
) -> Result<MyPicture, Error> {
    let mut p = load(conn, user).await?;
    let source = source.unwrap_or_default();
    match source {
        "FORTY_TWO" => {
            if p.ft_avatar_url.is_none() {
                return Err(Refusal::NoFortyTwoPicture.into());
            }
            if p.forty_two_removed() {
                return Err(Refusal::FortyTwoPictureRemoved.into());
            }
        }
        "UPLOAD" => {
            if p.avatar_media_id.is_none() {
                return Err(Refusal::NoUploadedPicture.into());
            }
        }
        "INITIALS" => {}
        _ => return Err(Refusal::InvalidSource.into()),
    }
    p.avatar_source = Some(source.to_owned());
    p.avatar_url = p.shown();
    store(conn, user, &p, now).await?;
    Ok(p.view())
}

/// A new picture, uploaded already cropped (`PROFILE_PICTURE`): it shows at once, and the one it replaces goes.
///
/// # Errors
/// `MEDIA_ID_REQUIRED`, `USER_NOT_FOUND`, `MEDIA_NOT_ATTACHABLE`; the database's.
pub async fn upload(
    conn: &mut PgConnection,
    files: &PublicFiles,
    user: Uuid,
    media: Option<Uuid>,
    now: OffsetDateTime,
) -> Result<MyPicture, Error> {
    let Some(media) = media else { return Err(Refusal::MediaIdRequired.into()) };
    let mut p = load(conn, user).await?;
    media::attach(&mut *conn, &[media], user, media::Purpose::ProfilePicture, now).await?;
    let url = media::public_urls(&mut *conn, files, &[media]).await?.remove(&media);
    let replaced = p.avatar_media_id.filter(|old| *old != media);
    p.avatar_media_id = Some(media);
    p.avatar_upload_url = url;
    p.avatar_source = Some("UPLOAD".to_owned());
    p.avatar_url = p.shown();
    store(conn, user, &p, now).await?;
    if let Some(old) = replaced {
        media::discard(&mut *conn, old, user).await?;
    }
    Ok(p.view())
}

/// "Delete uploaded picture": gone for good; initials show if it was the one showing.
///
/// # Errors
/// `USER_NOT_FOUND`; the database's.
pub async fn delete_upload(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> Result<MyPicture, Error> {
    let mut p = load(conn, user).await?;
    let removed = p.avatar_media_id.take();
    p.avatar_upload_url = None;
    if p.avatar_source.as_deref() == Some("UPLOAD") {
        p.avatar_source = Some("INITIALS".to_owned());
    }
    p.avatar_url = p.shown();
    store(conn, user, &p, now).await?;
    if let Some(old) = removed {
        media::discard(&mut *conn, old, user).await?;
    }
    Ok(p.view())
}
