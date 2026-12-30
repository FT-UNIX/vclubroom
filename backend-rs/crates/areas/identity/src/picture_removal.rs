//! An admin removing a reported profile picture (E42-S02; #598 F3, Java's `ProfilePictures.current` and
//! `removeByAdmin` with `User.removePictureByAdmin`). The picture a report names is the one showing when it was made:
//! an upload by its media id, or the 42 picture (`FORTY_TWO`) by its address. An upload is forgotten (its file goes);
//! a 42 picture is held back until it changes on 42. Either way initials show if it was showing.
//!
//! Until #597 ports the rest of profile pictures, "which picture shows" is written here too ([`showing`]); it moves to
//! that module's rules when they land.

use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// The picture showing now: what a report about it keeps.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picture {
    /// The upload's media id, or `FORTY_TWO`.
    pub reference: String,
    pub url: String,
}

/// Why the removal didn't happen: Java's codes and words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// 404 `USER_NOT_FOUND`.
    UserNotFound,
    /// 409 `PICTURE_CHANGED`: they changed or removed it since the report.
    PictureChanged,
}

impl Refusal {
    #[must_use]
    pub fn problem(self) -> domain::problem::Problem {
        match self {
            Self::UserNotFound => domain::problem::Problem::new(404, "USER_NOT_FOUND", "We couldn't find that person."),
            Self::PictureChanged => domain::problem::Problem::new(
                409,
                "PICTURE_CHANGED",
                "That picture isn't theirs any more: they changed or removed it since the report.",
            ),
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

/// A removed upload's stored file: deleted once the transaction commits (Java's `MediaCatalog.discard`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredFile {
    pub bucket: String,
    pub key: String,
}

/// The picture someone shows now, if any.
///
/// # Errors
/// The database's.
pub async fn current(conn: &mut PgConnection, user: Uuid) -> Result<Option<Picture>, sqlx::Error> {
    let row = sqlx::query!("SELECT avatar_url, avatar_source, avatar_media_id FROM identity.users WHERE id = $1", user)
        .fetch_optional(conn)
        .await?;
    Ok(row.and_then(|r| {
        let url = r.avatar_url?;
        let reference = if r.avatar_source.as_deref() == Some("UPLOAD") {
            r.avatar_media_id.map_or_else(|| "null".to_owned(), |id| id.to_string()) // Java's String.valueOf
        } else {
            "FORTY_TWO".to_owned()
        };
        Some(Picture { reference, url })
    }))
}

/// What everyone sees, from the choice: never chosen means the 42 picture when there is one (the default), unless an
/// admin removed that very picture.
fn showing(
    source: Option<&str>,
    upload_url: Option<&str>,
    ft_url: Option<&str>,
    ft_removed_url: Option<&str>,
) -> Option<String> {
    match source.unwrap_or("FORTY_TWO") {
        "UPLOAD" => upload_url.map(str::to_owned),
        "INITIALS" => None,
        _ if ft_removed_url.is_some() && ft_removed_url == ft_url => None,
        _ => ft_url.map(str::to_owned),
    }
}

/// Removes the picture a report named (`reference` and `url` as it was then), in the caller's transaction. Answers the
/// upload's stored file to delete after commit, if it was an upload that this person still owned.
///
/// # Errors
/// [`Refusal::UserNotFound`]; [`Refusal::PictureChanged`] when that picture isn't theirs any more; the database's.
pub async fn remove_by_admin(
    conn: &mut PgConnection,
    user: Uuid,
    reference: &str,
    url: &str,
    now: OffsetDateTime,
) -> Result<Option<StoredFile>, Error> {
    let u = sqlx::query!(
        "SELECT avatar_source, ft_avatar_url, ft_avatar_removed_url, avatar_media_id, avatar_upload_url
         FROM identity.users WHERE id = $1 FOR UPDATE",
        user
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Error::Refused(Refusal::UserNotFound))?;
    let mut source = u.avatar_source;
    let (mut ft_removed, mut media, mut upload_url) = (u.ft_avatar_removed_url, u.avatar_media_id, u.avatar_upload_url);
    let mut removed = None;
    if reference == "FORTY_TWO" {
        if u.ft_avatar_url.as_deref() != Some(url) {
            return Err(Error::Refused(Refusal::PictureChanged));
        }
        ft_removed.clone_from(&u.ft_avatar_url);
        if source.is_none() || source.as_deref() == Some("FORTY_TWO") {
            source = Some("INITIALS".to_owned());
        }
    } else {
        if media.is_none_or(|m| m.to_string() != reference) {
            return Err(Error::Refused(Refusal::PictureChanged));
        }
        removed = media.take();
        upload_url = None;
        if source.as_deref() == Some("UPLOAD") {
            source = Some("INITIALS".to_owned());
        }
    }
    let avatar = showing(source.as_deref(), upload_url.as_deref(), u.ft_avatar_url.as_deref(), ft_removed.as_deref());
    sqlx::query!(
        "UPDATE identity.users SET avatar_source = $2, ft_avatar_removed_url = $3, avatar_media_id = $4,
           avatar_upload_url = $5, avatar_url = $6, updated_at = $7, version = version + 1
         WHERE id = $1",
        user,
        source,
        ft_removed,
        media,
        upload_url,
        avatar,
        now
    )
    .execute(&mut *conn)
    .await?;
    let Some(removed) = removed else { return Ok(None) };
    // Java's discard: only the owner's, and not already gone
    let file = sqlx::query_as!(
        StoredFile,
        "UPDATE media.media_objects SET status = 'DELETED', version = version + 1
         WHERE id = $1 AND owner_id = $2 AND status <> 'DELETED'
         RETURNING bucket, storage_key AS key",
        removed,
        user
    )
    .fetch_optional(&mut *conn)
    .await?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::showing;

    #[test]
    fn the_chosen_picture_shows() {
        let ft = Some("https://42/a.jpg");
        assert_eq!(showing(None, None, ft, None).as_deref(), ft);
        assert_eq!(showing(None, None, ft, ft), None, "the 42 picture an admin removed");
        assert_eq!(showing(Some("INITIALS"), Some("u"), ft, None), None);
        assert_eq!(showing(Some("UPLOAD"), Some("u"), ft, ft).as_deref(), Some("u"));
    }
}
