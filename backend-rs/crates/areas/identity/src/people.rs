//! Finding people and profiles' own facts (#597 A; Java's `UserController`, `UserDirectoryService`, `MeController`'s
//! profile and welcome). Only the public summary of anyone, never an email. Blocking itself is social's (#1320); a
//! block only keeps people out of each other's search here.

use domain::problem::Problem;
use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::UserSummary;
use crate::names::micros;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    UserNotFound,
    /// #1630 (NX-3): missing or merged away, by id.
    ProfileUnavailable,
    BioTooLong,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        match self {
            Self::UserNotFound => Problem::new(404, "USER_NOT_FOUND", "We couldn't find that person."),
            Self::ProfileUnavailable => unavailable(),
            Self::BioTooLong => Problem::new(400, "BIO_TOO_LONG", "Use 500 characters or fewer."),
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

/// #1629 (SE-1): people I may find, the exact person first: the exact Clubroom name or shown 42 login, then a name that
/// starts with the query, then a display name with a word that starts with it, then one containing it; ties by name.
/// "@rui" finds rui. Active accounts only, a 42 login only where it shows, and nobody across a block either way, all
/// left out in the query, before the limit (at most 20). Under two characters: nobody. `%`, `_` and `\` are literal.
///
/// # Errors
/// The database's.
pub async fn search(
    conn: &mut PgConnection,
    me: Uuid,
    query: &str,
    limit: i64,
) -> Result<Vec<UserSummary>, sqlx::Error> {
    let mut q = domain::text::java_strip(query).to_lowercase();
    if let Some(rest) = q.strip_prefix('@') {
        q = rest.to_owned();
    }
    if domain::text::java_len(&q) < 2 {
        return Ok(Vec::new());
    }
    let escaped = q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
    let ids = sqlx::query_scalar!(
        r#"WITH shown AS (SELECT COALESCE((SELECT s.value FROM identity.platform_settings s
                                           WHERE s.key = 'ft_logins_on_profiles'), 'SHOWN') = 'SHOWN' AS platform)
           SELECT u.id FROM identity.users u, shown
           WHERE u.status = 'ACTIVE'
             AND NOT EXISTS (SELECT 1 FROM identity.blocks b
                             WHERE (b.blocker_id = $3 AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = $3))
             AND (lower(u.handle) LIKE $1 || '%' ESCAPE '\'
                  OR lower(u.display_name) LIKE '%' || $1 || '%' ESCAPE '\'
                  OR (lower(u.ft_login) LIKE $1 || '%' ESCAPE '\'
                      AND (u.ft_login_override = 'SHOWN'
                           OR (u.ft_login_override IS NULL AND (shown.platform OR u.show_ft_login)))))
           ORDER BY CASE
                      WHEN lower(u.handle) = $2 THEN 0
                      WHEN lower(u.ft_login) = $2
                           AND (u.ft_login_override = 'SHOWN'
                                OR (u.ft_login_override IS NULL AND (shown.platform OR u.show_ft_login))) THEN 0
                      WHEN lower(u.handle) LIKE $1 || '%' ESCAPE '\' THEN 1
                      WHEN lower(u.display_name) LIKE $1 || '%' ESCAPE '\'
                           OR lower(u.display_name) LIKE '% ' || $1 || '%' ESCAPE '\' THEN 2
                      ELSE 3
                    END, lower(u.handle)
           LIMIT $4"#,
        escaped,
        q,
        me,
        limit.clamp(1, 20)
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut found = crate::summaries(&mut *conn, &ids).await?;
    Ok(ids.into_iter().filter_map(|id| found.remove(&id)).collect())
}

/// Anyone's summary, whatever their status.
///
/// # Errors
/// `USER_NOT_FOUND`; the database's.
pub async fn by_id(conn: &mut PgConnection, user: Uuid) -> Result<UserSummary, Error> {
    // #1630 (PF-1, NX-3): an account merged into another (by id: an old notice, DM row or report) answers as a missing
    // one; a block isn't a reason (U-152 A)
    let merged = sqlx::query_scalar!(
        r#"SELECT NOT EXISTS (SELECT 1 FROM identity.users WHERE id = $1 AND merged_into IS NULL) AS "gone!""#,
        user
    )
    .fetch_one(&mut *conn)
    .await?;
    if merged {
        return Err(Refusal::ProfileUnavailable.into());
    }
    crate::summaries(&mut *conn, &[user]).await?.remove(&user).ok_or_else(|| Refusal::ProfileUnavailable.into())
}

/// Settings › Profile (E24-S01): plain text, up to 500 characters (stripped); blank clears it.
///
/// # Errors
/// `BIO_TOO_LONG`, `USER_NOT_FOUND`; the database's.
pub async fn change_bio(
    conn: &mut PgConnection,
    user: Uuid,
    bio: Option<&str>,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let stripped = bio.map(domain::text::java_strip);
    if stripped.is_some_and(|b| domain::text::java_len(b) > 500) {
        return Err(Refusal::BioTooLong.into());
    }
    let kept = stripped.filter(|b| !b.trim().is_empty());
    let done = sqlx::query!(
        "UPDATE identity.users SET bio = $2, updated_at = $3, version = version + 1 WHERE id = $1",
        user,
        kept,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    if done.rows_affected() == 0 {
        return Err(Refusal::UserNotFound.into());
    }
    Ok(())
}

/// E37-S02: the welcome after a prepared account's first sign-in with 42 was seen.
///
/// # Errors
/// The database's.
pub async fn welcome_seen(conn: &mut PgConnection, user: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE identity.users SET welcome_pending = false, version = version + 1 WHERE id = $1 AND welcome_pending",
        user
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// What a profile page shows about the person themselves (Java's `UserProfile`); active false: a disabled account.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: Uuid,
    pub login: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub bio: Option<String>,
    #[serde(with = "platform::instant")]
    pub joined_at: OffsetDateTime,
    pub active: bool,
    pub label: Option<crate::Label>,
    pub forty_two_login: Option<String>,
}

/// The profile at /u/{login} (by Clubroom name, any case); a merged account's old name leads on to the account it went
/// into (E37-S04). None: missing (#1630, NX-3). Across a block the profile shows as to anyone else (U-152 A).
///
/// # Errors
/// The database's.
pub async fn profile_by_login(conn: &mut PgConnection, login: &str) -> Result<Option<Profile>, sqlx::Error> {
    let found =
        sqlx::query!("SELECT id, merged_into FROM identity.users WHERE lower(handle) = lower($1) LIMIT 1", login)
            .fetch_optional(&mut *conn)
            .await?;
    let Some(found) = found else { return Ok(None) };
    let id = match found.merged_into {
        Some(into) => {
            let kept =
                sqlx::query_scalar!(r#"SELECT EXISTS (SELECT 1 FROM identity.users WHERE id = $1) AS "e!""#, into)
                    .fetch_one(&mut *conn)
                    .await?;
            if kept { into } else { found.id }
        }
        None => found.id,
    };
    let Some(summary) = crate::summaries(&mut *conn, &[id]).await?.remove(&id) else { return Ok(None) };
    let row = sqlx::query!("SELECT bio, created_at, status FROM identity.users WHERE id = $1", id)
        .fetch_one(&mut *conn)
        .await?;
    let active = row.status == "ACTIVE";
    Ok(Some(Profile {
        id,
        login: summary.login,
        display_name: summary.display_name,
        avatar_url: summary.avatar_url,
        bio: if active { row.bio } else { None },
        joined_at: row.created_at,
        active,
        label: summary.label,
        forty_two_login: summary.forty_two_login,
    }))
}

/// #1630 (NX-3): the one answer for a profile someone can't see, whatever the reason.
#[must_use]
pub fn unavailable() -> Problem {
    Problem::new(404, "USER_NOT_FOUND", "This profile isn't available.")
}
