//! Custom emoji (ARCHITECTURE.md §1): a club's set, managed by whoever holds Manage emoji (owners do), and the
//! Community's, managed by admins. Names are 2 to 32 of a-z, 0-9 and _, unique within the set; at most 50 per set.
//! Moved from Java in E61-S06 (Java's `EmojiService`). Java still checks a `:name:` belongs to a set, for reactions
//! and reports, reading the same table.

pub mod http;
pub mod lookups;

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use clubs::{Actor, Permission};
use domain::problem::Problem;
use domain::text::java_strip;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, PathParam, Scope};
use platform::storage::PublicFiles;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// The most emoji in one set.
pub const MAX_PER_SET: i64 = 50;

/// Why emoji said no: Java's codes, statuses and words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    ClubNotFound,
    NotAMember,
    ManageClub,
    ManageCommunity,
    ClubNotActive,
    NameInvalid,
    ImageRequired,
    LimitReached,
    NotFound,
}

impl Refusal {
    #[must_use]
    pub fn problem(self) -> Problem {
        let (status, code, detail) = match self {
            Self::ClubNotFound => (404, "CLUB_NOT_FOUND", "This club isn't available."),
            Self::NotAMember => (403, "NOT_A_MEMBER", "Only the club's members see its emoji."),
            Self::ManageClub => (403, "EMOJI_MANAGE_REQUIRED", "You need Manage emoji in this club."),
            Self::ManageCommunity => (403, "EMOJI_MANAGE_REQUIRED", "Only admins manage the Community's emoji."),
            Self::ClubNotActive => (422, "CLUB_NOT_ACTIVE", "This club is archived."),
            Self::NameInvalid => (400, "EMOJI_NAME_INVALID", "Names are 2 to 32 characters: a to z, 0 to 9 and _."),
            Self::ImageRequired => (400, "EMOJI_IMAGE_REQUIRED", "Upload an image for the emoji."),
            Self::LimitReached => (422, "EMOJI_LIMIT_REACHED", "A set has at most 50 emoji. Remove one first."),
            Self::NotFound => (404, "EMOJI_NOT_FOUND", "This emoji doesn't exist."),
        };
        Problem::new(status, code, detail)
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
    /// 422 `EMOJI_NAME_TAKEN`: the name, for Java's words.
    NameTaken(String),
    /// 422 `MEDIA_NOT_ATTACHABLE`, with media's words.
    MediaNotAttachable(String),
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
            media::Error::NotAttachable(detail) => Self::MediaNotAttachable(detail),
        }
    }
}

impl From<Error> for ApiProblem {
    fn from(e: Error) -> Self {
        match e {
            Error::Db(e) => e.into(),
            Error::Refused(r) => r.problem().into(),
            Error::NameTaken(name) => {
                Problem::new(422, "EMOJI_NAME_TAKEN", format!("There's already an emoji called :{name}:.")).into()
            }
            Error::MediaNotAttachable(detail) => Problem::new(422, "MEDIA_NOT_ATTACHABLE", detail).into(),
        }
    }
}

/// This area's routes: a club's set in the clubs area for tokens; the Community's for the app's own sessions only, as
/// Java's `NOT_FOR_TOKENS`.
pub fn routes() -> ApiRoutes<AppState> {
    let session = Access::SessionOnly;
    ApiRoutes::new()
        .get("/api/clubs/{clubId}/emoji", Scope::ClubsRead, club_set)
        .post("/api/clubs/{clubId}/emoji", Scope::ClubsWrite, add_to_club)
        .get("/api/community/emoji", session, community_set)
        .post("/api/community/emoji", session, add_to_community)
        .delete("/api/emoji/{emojiId}", Scope::ClubsWrite, remove_emoji)
}

struct Row {
    id: Uuid,
    club_id: Option<Uuid>,
    name: String,
    media_id: Uuid,
    poster_id: Option<Uuid>,
    animated: bool,
    created_by: Uuid,
    created_at: OffsetDateTime,
}

/// Whether this person may add and remove emoji in that set (the Community's: admins).
///
/// # Errors
/// The database's.
pub async fn can_manage(conn: &mut PgConnection, actor: Actor, club: Option<Uuid>) -> Result<bool, sqlx::Error> {
    match club {
        None => Ok(actor.admin),
        Some(club) => clubs::has_permission(conn, club, actor, Permission::EmojiManage).await,
    }
}

async fn require_manager(conn: &mut PgConnection, actor: Actor, club: Option<Uuid>) -> Result<(), Error> {
    if can_manage(conn, actor, club).await? {
        Ok(())
    } else if club.is_some() {
        Err(Refusal::ManageClub.into())
    } else {
        Err(Refusal::ManageCommunity.into())
    }
}

/// A club's set (its members and admins see it) or the Community's (anyone signed in), by name; and whether this
/// person manages it.
///
/// # Errors
/// [`Refusal::ClubNotFound`], [`Refusal::NotAMember`], or the database's.
pub async fn set(
    conn: &mut PgConnection,
    files: &PublicFiles,
    actor: Actor,
    club: Option<Uuid>,
) -> Result<http::EmojiSet, Error> {
    if let Some(club) = club {
        clubs::find(&mut *conn, club).await?.ok_or(Refusal::ClubNotFound)?;
        if !actor.admin && !clubs::is_active_member(&mut *conn, club, actor.user).await? {
            return Err(Refusal::NotAMember.into());
        }
    }
    let manager = can_manage(conn, actor, club).await?;
    let rows = sqlx::query_as!(
        Row,
        "SELECT id, club_id, name, media_id, poster_id, animated, created_by, created_at FROM emoji.emoji
         WHERE club_id IS NOT DISTINCT FROM $1 ORDER BY name",
        club
    )
    .fetch_all(&mut *conn)
    .await?;
    let emoji = views(conn, files, rows, manager).await?;
    Ok(http::EmojiSet { emoji, can_manage: manager, max: MAX_PER_SET })
}

/// Adds an emoji to a club's set or the Community's, attaching its image (and still first frame).
///
/// # Errors
/// A [`Refusal`], [`Error::NameTaken`], [`Error::MediaNotAttachable`], or the database's.
pub async fn add(
    conn: &mut PgConnection,
    files: &PublicFiles,
    actor: Actor,
    club: Option<Uuid>,
    new: Option<http::NewEmoji>,
    now: OffsetDateTime,
) -> Result<http::EmojiView, Error> {
    require_manager(conn, actor, club).await?;
    if let Some(club) = club {
        let found = clubs::find(&mut *conn, club).await?.ok_or(Refusal::ClubNotFound)?;
        if !found.is_active() {
            return Err(Refusal::ClubNotActive.into());
        }
    }
    let new = new.unwrap_or_default();
    let name = java_strip(new.name.as_deref().unwrap_or("")).replace(':', "").to_lowercase();
    if !valid_name(&name) {
        return Err(Refusal::NameInvalid.into());
    }
    let image = new.media_id.ok_or(Refusal::ImageRequired)?;
    let count = sqlx::query_scalar!(
        r#"SELECT count(*) AS "count!" FROM emoji.emoji WHERE club_id IS NOT DISTINCT FROM $1"#,
        club
    )
    .fetch_one(&mut *conn)
    .await?;
    if count >= MAX_PER_SET {
        return Err(Refusal::LimitReached.into());
    }
    let attached: Vec<Uuid> = std::iter::once(image).chain(new.poster_id).collect();
    media::attach(conn, &attached, actor.user, media::Purpose::Emoji, now).await?;
    let row = Row {
        id: Uuid::now_v7(),
        club_id: club,
        name,
        media_id: image,
        poster_id: new.poster_id,
        animated: new.animated.unwrap_or(false),
        created_by: actor.user,
        created_at: now,
    };
    let inserted = sqlx::query!(
        "INSERT INTO emoji.emoji (id, club_id, name, media_id, poster_id, animated, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        row.id,
        row.club_id,
        row.name,
        row.media_id,
        row.poster_id,
        row.animated,
        row.created_by,
        row.created_at
    )
    .execute(&mut *conn)
    .await;
    match inserted {
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => return Err(Error::NameTaken(row.name)),
        other => {
            other?;
        }
    }
    admin::audit::record(conn, entry(actor, "EMOJI_ADDED", &row), now).await?;
    let mut views = views(conn, files, vec![row], true).await?;
    // Java's get(0): the image was attached just now, so it resolves.
    views.pop().ok_or_else(|| Error::Db(sqlx::Error::RowNotFound))
}

/// Removes an emoji: whoever manages its set, or any admin. Where it was used, it shows as `:name:` from then on.
///
/// # Errors
/// [`Refusal::NotFound`], [`Refusal::ManageClub`] or [`Refusal::ManageCommunity`], or the database's.
pub async fn remove(conn: &mut PgConnection, actor: Actor, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let row = sqlx::query_as!(
        Row,
        "SELECT id, club_id, name, media_id, poster_id, animated, created_by, created_at FROM emoji.emoji WHERE id = $1",
        id
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Refusal::NotFound)?;
    if !actor.admin {
        require_manager(conn, actor, row.club_id).await?;
    }
    sqlx::query!("DELETE FROM emoji.emoji WHERE id = $1", id).execute(&mut *conn).await?;
    admin::audit::record(conn, entry(actor, "EMOJI_REMOVED", &row), now).await?;
    Ok(())
}

fn valid_name(name: &str) -> bool {
    (2..=32).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn entry<'a>(actor: Actor, action: &'a str, row: &Row) -> admin::audit::Entry<'a> {
    let details = match row.club_id {
        None => serde_json::json!({ "set": "community" }),
        Some(club) => serde_json::json!({ "clubId": club }),
    };
    admin::audit::Entry {
        actor: actor.user,
        action,
        target_type: "EMOJI",
        target_id: row.id.to_string(),
        label: Some(format!(":{}:", row.name)),
        details,
    }
}

/// The emoji whose image still exists; who added them and when only for whoever manages the set.
async fn views(
    conn: &mut PgConnection,
    files: &PublicFiles,
    rows: Vec<Row>,
    manager: bool,
) -> Result<Vec<http::EmojiView>, sqlx::Error> {
    let ids: Vec<Uuid> = rows.iter().flat_map(|r| std::iter::once(r.media_id).chain(r.poster_id)).collect();
    let urls = media::public_urls(&mut *conn, files, &ids).await?;
    let adders = if manager && !rows.is_empty() {
        let people: HashSet<Uuid> = rows.iter().map(|r| r.created_by).collect();
        identity::summaries(&mut *conn, &people.into_iter().collect::<Vec<_>>()).await?
    } else {
        HashMap::new()
    };
    Ok(rows
        .into_iter()
        .filter_map(|r| {
            let url = urls.get(&r.media_id)?.clone();
            Some(http::EmojiView {
                id: r.id,
                club_id: r.club_id,
                name: r.name,
                url,
                poster_url: r.poster_id.and_then(|p| urls.get(&p).cloned()),
                animated: r.animated,
                added_by: if manager { adders.get(&r.created_by).cloned() } else { None },
                added_at: manager.then_some(r.created_at),
            })
        })
        .collect())
}

type Answer<T> = Result<Json<T>, ApiProblem>;

async fn club_set(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
) -> Answer<http::EmojiSet> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(set(&mut conn, &state.public_files, actor, Some(club)).await?))
}

async fn community_set(State(state): State<AppState>, actor: Actor) -> Answer<http::EmojiSet> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(set(&mut conn, &state.public_files, actor, None).await?))
}

async fn add_to(state: &AppState, actor: Actor, club: Option<Uuid>, new: Option<http::NewEmoji>) -> Created {
    let mut tx = state.pool.begin().await?;
    let view = add(&mut tx, &state.public_files, actor, club, new, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view)))
}

type Created = Result<(StatusCode, Json<http::EmojiView>), ApiProblem>;

async fn add_to_club(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Body(new): Body<Option<http::NewEmoji>>,
) -> Created {
    add_to(&state, actor, Some(club), new).await
}

async fn add_to_community(
    State(state): State<AppState>,
    actor: Actor,
    Body(new): Body<Option<http::NewEmoji>>,
) -> Created {
    add_to(&state, actor, None, new).await
}

async fn remove_emoji(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    remove(&mut tx, actor, id, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The name in a custom emoji token, `:name:` (Java's `EmojiCatalog.TOKEN`: 2 to 32 of a-z, 0-9 and _), or None.
#[must_use]
pub fn token_name(value: &str) -> Option<&str> {
    let name = value.strip_prefix(':')?.strip_suffix(':')?;
    let ok = (2..=32).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
    ok.then_some(name)
}

/// Whether `:name:` is an emoji of that set (`club` None: the Community's), as Java's `EmojiCatalog.exists`.
///
/// # Errors
/// The database's.
pub async fn exists(conn: &mut PgConnection, club: Option<Uuid>, token: &str) -> Result<bool, sqlx::Error> {
    let Some(name) = token_name(token) else {
        return Ok(false);
    };
    let found = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM emoji.emoji WHERE club_id IS NOT DISTINCT FROM $1 AND name = $2) AS "found!""#,
        club,
        name
    )
    .fetch_one(conn)
    .await?;
    Ok(found)
}

#[cfg(test)]
mod tests {
    #[test]
    fn tokens_are_java_s() {
        assert_eq!(super::token_name(":party_parrot:"), Some("party_parrot"));
        assert_eq!(super::token_name(":ab:"), Some("ab"));
        for not in [":a:", ":Party:", "party", ":with space:", "::", ":é_x:"] {
            assert_eq!(super::token_name(not), None, "{not}");
        }
        assert_eq!(super::token_name(&format!(":{}:", "a".repeat(33))), None);
    }

    use super::*;

    #[test]
    fn names_are_java_s() {
        for ok in ["ok", "party_parrot", "a1", &"x".repeat(32)] {
            assert!(valid_name(ok), "{ok}");
        }
        for bad in ["", "a", "Ok", "a-b", "é_é", &"x".repeat(33)] {
            assert!(!valid_name(bad), "{bad}");
        }
    }
}
