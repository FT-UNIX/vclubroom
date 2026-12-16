//! #597 C3: the emailed one-time links (Java's `PasswordResetService`): "Forgot password?" and the login link an admin
//! sends while restoring access. Both live in `identity.password_resets` (purpose `RESET` or `SIGN_IN`), kept by the
//! SHA-256 of their token, 30 minutes, once.
//!
//! A reset request never says whether an account exists. Caps, as Java's (#1238, #1546): one link per two minutes, 3
//! an hour and 6 a day for an account from one address (its keyed hash), and 20 a day for the account from anywhere.
//! Using a reset link sets the password and ends every session, token and app access and the other links.
//!
//! A login link is only peeked at until it's used (#1221: mail scanners open links). #1400 (the owner's A shape, for
//! two-factor): with a second factor, the link is held by the sign-in waiting for its code and used when the code is
//! right, so a sign-in that stops at the code leaves it working.

use std::sync::OnceLock;

use platform::address::AddressHasher;
use platform::kv::ConnectionManager;
use serde_json::json;
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::credentials::{self, Cause};
use crate::notices::{self, Notice};
use crate::secrets::token_hash;
use crate::{revocation, sessions, sign_in_methods};

/// How long a link works.
pub const VALID: Duration = Duration::minutes(30);
const ONE_PER: Duration = Duration::minutes(2);
const PER_HOUR: i64 = 3;
const PER_DAY: i64 = 6;
/// #1546: the account's ceiling from every address together.
const ACCOUNT_PER_DAY: i64 = 20;

static HASHER: OnceLock<AddressHasher> = OnceLock::new();

/// The key request addresses are hashed with (`APP_TWO_FACTOR_KEY`, as Java's `AddressHasher`), at start-up.
pub fn configure(secret: Option<&str>) {
    let _ = HASHER.set(AddressHasher::new(secret));
}

/// The kept form of a requester's address: only its keyed hash is stored (#1546).
#[must_use]
pub fn from(address: std::net::IpAddr) -> String {
    HASHER.get_or_init(|| AddressHasher::new(None)).hash(address)
}

/// Why a link did nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// `RESET_LINK_INVALID`: unknown, used, expired, or the account isn't active.
    ResetLinkInvalid,
    /// The new password's: `WEAK_PASSWORD`, `PASSWORD_TOO_LONG`.
    Password(sign_in_methods::Refusal),
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> domain::problem::Problem {
        match self {
            Self::ResetLinkInvalid => domain::problem::Problem::new(
                400,
                "RESET_LINK_INVALID",
                "This link has expired or was already used. Ask for a new one.",
            ),
            Self::Password(r) => r.problem(),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("refused: {0:?}")]
    Refused(Refusal),
    #[error("the database: {0}")]
    Db(#[from] sqlx::Error),
    #[error("Redis: {0}")]
    Redis(String),
}

/// "Forgot password?" by login or email: a link to every active account that has a password and an email and isn't
/// past its caps; nothing (and the same answer) otherwise. `from`: the requester's [`from`].
///
/// # Errors
/// The database's.
pub async fn request(
    conn: &mut PgConnection,
    login_or_email: Option<&str>,
    from: &str,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let Some(key) = login_or_email.map(str::trim).filter(|k| !k.is_empty()) else {
        return Ok(());
    };
    let candidates: Vec<Uuid> = if key.contains('@') {
        sqlx::query_scalar!(
            "SELECT id FROM identity.users WHERE lower(email) = lower($1)
               AND status = 'ACTIVE' AND password_hash IS NOT NULL AND email IS NOT NULL",
            key
        )
        .fetch_all(&mut *conn)
        .await?
    } else {
        sqlx::query_scalar!(
            "SELECT id FROM identity.users WHERE lower(login) = lower($1)
               AND status = 'ACTIVE' AND password_hash IS NOT NULL AND email IS NOT NULL",
            key
        )
        .fetch_all(&mut *conn)
        .await?
    };
    for user in candidates {
        if too_many(conn, user, from, now).await? {
            continue; // the same answer either way (R8F-3)
        }
        let token = sessions::new_cookie();
        let expires = now + VALID;
        sqlx::query!(
            "INSERT INTO identity.password_resets (token_hash, user_id, created_at, expires_at, requested_from)
             VALUES ($1, $2, $3, $4, $5)",
            token_hash(&token),
            user,
            now,
            expires,
            from
        )
        .execute(&mut *conn)
        .await?;
        // AO-6 (2026-12-15, #1695): email only; notify blanks the link once it's sent (#1543)
        let notice = Notice {
            kind: "PASSWORD_RESET_LINK",
            title: "Reset your password".to_owned(),
            body: "We got a request to reset your Clubroom password. If it was you, use the link within 30 minutes. \
                   If it wasn't, ignore this email: your password stays as it is."
                .to_owned(),
            link: format!("/reset-password?token={token}"),
            data: json!({}),
            dedup_key: format!("PASSWORD_RESET_LINK:{user}:{}", notices::millis(expires)),
        };
        notices::send(conn, notice, &[user]).await?;
    }
    Ok(())
}

/// #1238 (PF-12), #1546: past one per two minutes, 3 an hour or 6 a day from this address, or 20 a day from anywhere.
async fn too_many(conn: &mut PgConnection, user: Uuid, from: &str, now: OffsetDateTime) -> Result<bool, sqlx::Error> {
    let c = sqlx::query!(
        r#"SELECT count(*) FILTER (WHERE mine AND created_at > $1) AS "spaced!",
                  count(*) FILTER (WHERE mine AND created_at > $2) AS "hour!",
                  count(*) FILTER (WHERE mine) AS "day!",
                  count(*) AS "everywhere!"
             FROM (SELECT created_at, requested_from IS NOT DISTINCT FROM $3 AS mine FROM identity.password_resets
                    WHERE user_id = $4 AND purpose = 'RESET' AND created_at > $5) r"#,
        now - ONE_PER,
        now - Duration::hours(1),
        from,
        user,
        now - Duration::days(1)
    )
    .fetch_one(&mut *conn)
    .await?;
    Ok(c.spaced > 0 || c.hour >= PER_HOUR || c.day >= PER_DAY || c.everywhere >= ACCOUNT_PER_DAY)
}

/// Sets a new password with a reset link: the link is used, the account's other links too, every session in both
/// stores ends, tokens and app access go (#1399), and the person is told. In the caller's transaction (a refusal
/// leaves the link working).
///
/// # Errors
/// [`Refusal::ResetLinkInvalid`], the password's refusals; the database's, Redis's.
pub async fn reset(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    token: Option<&str>,
    new_password: Option<&str>,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let invalid = || Error::Refused(Refusal::ResetLinkInvalid);
    let token = token.ok_or_else(invalid)?;
    let user: Uuid = sqlx::query_scalar!(
        "UPDATE identity.password_resets SET used_at = $1
          WHERE token_hash = $2 AND used_at IS NULL AND expires_at > $1 AND purpose = 'RESET'
          RETURNING user_id",
        now,
        token_hash(token)
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(invalid)?;
    let ft_login = sqlx::query_scalar!("SELECT ft_login FROM identity.users WHERE id = $1 AND status = 'ACTIVE'", user)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(invalid)?;
    let hash = sign_in_methods::new_password_hash(new_password).map_err(|r| Error::Refused(Refusal::Password(r)))?;
    // version moves as Java's @Version does: a Java save that loaded the account before this would write the old
    // password back (the code review); updated_at at Java's precision, as the other password writes
    sqlx::query!(
        "UPDATE identity.users SET password_hash = $2, password_must_change = false, updated_at = $3,
                version = version + 1 WHERE id = $1",
        user,
        hash,
        crate::names::micros(now)
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!("UPDATE identity.password_resets SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL", user, now)
        .execute(&mut *conn)
        .await?;
    credentials::revoke_tokens_and_apps(conn, user, Cause::Reset, now).await?;
    let kept = credentials::kept(conn, user, now).await?;
    sign_in_methods::tell(conn, user, "PASSWORD_CHANGED", ft_login.as_deref(), kept, now).await?;
    revocation::revoke_all(redis, conn, user).await.map_err(Error::Redis)?;
    Ok(())
}

/// A login link's owner and login, when it's unused, unexpired and their account is active; nothing is used up.
///
/// # Errors
/// The database's.
pub async fn peek_sign_in_link(
    conn: &mut PgConnection,
    token: Option<&str>,
    now: OffsetDateTime,
) -> Result<Option<(Uuid, String)>, sqlx::Error> {
    let Some(token) = token else { return Ok(None) };
    let found = sqlx::query!(
        r#"SELECT u.id, u.login FROM identity.password_resets r JOIN identity.users u ON u.id = r.user_id
            WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > $2 AND r.purpose = 'SIGN_IN'
              AND u.status = 'ACTIVE'"#,
        token_hash(token),
        now
    )
    .fetch_optional(&mut *conn)
    .await?;
    Ok(found.map(|f| (f.id, f.login)))
}

/// Uses a login link, by its hash, for `user`: every other session of theirs ends before the link's own starts (#411),
/// and tokens and app access made since go (#1399). False when it's no longer usable (used, expired, replaced, or not
/// theirs).
///
/// # Errors
/// The database's, Redis's.
pub async fn use_sign_in_link(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    link_hash: &str,
    user: Uuid,
    now: OffsetDateTime,
) -> Result<bool, Error> {
    let consumed = sqlx::query_scalar!(
        "UPDATE identity.password_resets SET used_at = $1
          WHERE token_hash = $2 AND user_id = $3 AND used_at IS NULL AND expires_at > $1 AND purpose = 'SIGN_IN'
          RETURNING user_id",
        now,
        link_hash,
        user
    )
    .fetch_optional(&mut *conn)
    .await?;
    if consumed.is_none() {
        return Ok(false);
    }
    credentials::revoke_tokens_and_apps(conn, user, Cause::LoginLink, now).await?;
    revocation::revoke_all(redis, conn, user).await.map_err(Error::Redis)?;
    Ok(true)
}

/// The field a sign-in waiting for its code keeps a held login link's hash in (#1400).
pub const HELD_LINK: &str = "linkHash";

/// Keeps a login link's hash on the sign-in waiting for its code (#1400): used when the code is right.
///
/// # Errors
/// Redis's.
pub async fn hold(redis: &ConnectionManager, record: &sessions::Record, link_hash: &str) -> redis::RedisResult<()> {
    redis::cmd("HSET")
        .arg(revocation::keys::rust_session(&record.hash))
        .arg(HELD_LINK)
        .arg(link_hash)
        .query_async::<()>(&mut redis.clone())
        .await
}
