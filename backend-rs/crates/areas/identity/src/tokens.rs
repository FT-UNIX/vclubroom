//! Personal access tokens (#597 B1; Java's `TokenController`, `AccessTokenService`): people's own tokens for their
//! scripts. Only a hash is kept; the raw token is shown once. Managed from the app only, never with a token.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use domain::problem::Problem;
use platform::http::Scope;
use ring::rand::{SecureRandom, SystemRandom};
use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::names::micros;
use crate::notices;
use crate::secrets::token_hash;

/// `PersonalAccessToken.PREFIX`.
pub const PREFIX: &str = "vcr_pat_";
/// `AccessTokenService.MAX_ACTIVE`.
pub const MAX_ACTIVE: i64 = 5;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    ScopesInvalid,
    ExpiryPast,
    LimitReached,
    NotFound,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        match self {
            Self::ScopesInvalid => {
                Problem::new(400, "TOKEN_SCOPES_INVALID", "Choose one or more scopes from the list.")
            }
            Self::ExpiryPast => Problem::new(400, "TOKEN_EXPIRY_PAST", "The expiry date must be in the future."),
            Self::LimitReached => Problem::new(
                422,
                "TOKEN_LIMIT_REACHED",
                format!("You already have {MAX_ACTIVE} active tokens. Revoke one to create another."),
            ),
            Self::NotFound => Problem::new(404, "TOKEN_NOT_FOUND", "This token isn't available."),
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

/// Java's `TokenView`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TokenView {
    pub id: Uuid,
    pub name: String,
    pub scopes: Vec<String>,
    pub last_four: String,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    #[serde(with = "platform::instant::option")]
    pub expires_at: Option<OffsetDateTime>,
    #[serde(with = "platform::instant::option")]
    pub last_used_at: Option<OffsetDateTime>,
    pub expired: bool,
}

/// Java's `CreatedToken`: the raw token, this once.
#[derive(Debug, Clone, Serialize)]
pub struct CreatedToken {
    pub token: String,
    pub details: TokenView,
}

struct Row {
    id: Uuid,
    name: String,
    scopes: String,
    last_four: String,
    created_at: OffsetDateTime,
    expires_at: Option<OffsetDateTime>,
    last_used_at: Option<OffsetDateTime>,
}

fn view(r: Row, now: OffsetDateTime) -> TokenView {
    TokenView {
        id: r.id,
        name: r.name,
        scopes: r.scopes.split(' ').filter(|s| !s.is_empty()).map(str::to_owned).collect(),
        last_four: r.last_four,
        created_at: r.created_at,
        expires_at: r.expires_at,
        last_used_at: r.last_used_at,
        expired: r.expires_at.is_some_and(|at| at <= now),
    }
}

/// The person's tokens that aren't revoked, newest first; expired ones stay, marked.
///
/// # Errors
/// The database's.
pub async fn list(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> Result<Vec<TokenView>, sqlx::Error> {
    let rows = sqlx::query_as!(
        Row,
        "SELECT id, name, scopes, last_four, created_at, expires_at, last_used_at
           FROM identity.personal_access_tokens WHERE user_id = $1 AND revoked_at IS NULL
          ORDER BY created_at DESC",
        user
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows.into_iter().map(|r| view(r, now)).collect())
}

/// A new token: the scopes asked for, in the catalogue's order; at most [`MAX_ACTIVE`] working at once. The person is
/// told (`TOKEN_CREATED`, with the name as it was sent). The proof (a recent sign-in or confirmation) is the route's.
///
/// # Errors
/// `TOKEN_SCOPES_INVALID`, `TOKEN_EXPIRY_PAST`, `TOKEN_LIMIT_REACHED`; the database's.
pub async fn create(
    conn: &mut PgConnection,
    user: Uuid,
    name: &str,
    scopes: &[String],
    expires_at: Option<OffsetDateTime>,
    now: OffsetDateTime,
) -> Result<CreatedToken, Error> {
    if scopes.is_empty() || scopes.iter().any(|s| Scope::parse(s).is_none()) {
        return Err(Refusal::ScopesInvalid.into());
    }
    if expires_at.is_some_and(|at| at <= now) {
        return Err(Refusal::ExpiryPast.into());
    }
    let active = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM identity.personal_access_tokens
            WHERE user_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $2)"#,
        user,
        now
    )
    .fetch_one(&mut *conn)
    .await?;
    if active >= MAX_ACTIVE {
        return Err(Refusal::LimitReached.into());
    }
    let stored: Vec<&str> =
        Scope::ALL.iter().map(|s| s.as_str()).filter(|s| scopes.iter().any(|asked| asked == s)).collect();
    let raw = new_token();
    let last_four = raw[raw.len() - 4..].to_owned();
    let row = Row {
        id: Uuid::new_v4(),
        name: domain::text::java_strip(name).to_owned(),
        scopes: stored.join(" "),
        last_four,
        created_at: micros(now),
        expires_at: expires_at.map(micros),
        last_used_at: None,
    };
    sqlx::query!(
        "INSERT INTO identity.personal_access_tokens (id, user_id, name, token_hash, last_four, scopes, created_at,
                                                      expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        row.id,
        user,
        row.name,
        token_hash(&raw),
        row.last_four,
        row.scopes,
        row.created_at,
        row.expires_at
    )
    .execute(&mut *conn)
    .await?;
    notices::security_action(conn, user, "TOKEN_CREATED", Some(name), now).await?;
    Ok(CreatedToken { token: raw, details: view(row, now) })
}

/// Revokes one of the person's own working tokens.
///
/// # Errors
/// `TOKEN_NOT_FOUND` (someone else's, revoked or missing alike); the database's.
pub async fn revoke(conn: &mut PgConnection, user: Uuid, token: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let done = sqlx::query!(
        "UPDATE identity.personal_access_tokens SET revoked_at = $3
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
        token,
        user,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    if done.rows_affected() == 0 {
        return Err(Refusal::NotFound.into());
    }
    Ok(())
}

/// [`PREFIX`] and 32 random bytes in unpadded base64url: 51 characters.
fn new_token() -> String {
    let mut bytes = [0u8; 32];
    SystemRandom::new().fill(&mut bytes).expect("the system's random numbers");
    format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_is_its_prefix_and_43_characters() {
        let t = new_token();
        assert_eq!(t.len(), 51);
        assert!(
            t.starts_with(PREFIX)
                && t[PREFIX.len()..].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        );
    }
}
