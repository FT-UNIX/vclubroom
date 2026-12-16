//! How a person logs in (#597 B1; Java's `SignInMethodsController`, `SignInMethodsService`): Login with 42 and a
//! password, either of which may go as long as the other stays. Linking and unlinking 42 stay Java's until the sessions
//! move (C1): starting a link writes the session Java's OAuth callback reads, and nginx routes a path, not a method.
//!
//! #1332 (SF-5): removing the password logs out the person's other devices, as a password change does.
//! #1372: removing the password takes a recent "Confirm it's you" (the session's last proof, under 10 minutes) in place
//! of a password, and asks for one (403 `SIGN_IN_AGAIN`) without it; a password alone no longer does for an account
//! with two-factor on.

use domain::problem::Problem;
use platform::kv::ConnectionManager;
use serde::Serialize;
use serde_json::json;
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::credentials::{self, Cause, Kept};
use crate::names::micros;
use crate::notices::{self, Notice, ZONE_NOTE};
use crate::password_check;
use crate::revocation;
use crate::secrets;

/// `FRESH_SIGN_IN` (and `IdentityConfirmation.FRESH`).
const FRESH: Duration = Duration::minutes(10);
/// `LocalAccountService.MIN_PASSWORD` (UTF-16 units), `MAX_PASSWORD_BYTES`.
const MIN_PASSWORD: usize = 10;
const MAX_PASSWORD_BYTES: usize = 72;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    UserNotFound,
    Password(password_check::Refusal),
    /// No password, no sign-in from the last 10 minutes (the first password).
    SignInAgain,
    /// #1372: neither a recent confirmation nor (without two-factor) the password: "Confirm it's you".
    ConfirmFirst,
    /// The password is the last way in: link 42 first.
    LastMethodPassword,
    WeakPassword,
    PasswordTooLong,
    /// #597 C2 (PUT /api/me/password, Java's `LocalAccountService.changeOwnPassword`): a merged-away account.
    AccountMerged,
    /// … an account without a password.
    NoPassword,
    /// … the current password wrong (counted): this route's own words and status.
    WrongCurrentPassword,
    /// PUT …/temporary-password on an account that isn't on a temporary one.
    NoTemporaryPassword,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        match self {
            Self::UserNotFound => Problem::new(404, "USER_NOT_FOUND", "We couldn't find that person."),
            Self::Password(p) => p.problem(),
            Self::SignInAgain => Problem::new(
                403,
                "SIGN_IN_AGAIN",
                "Sign in again first: this needs a sign-in from the last 10 minutes.",
            ),
            Self::ConfirmFirst => Problem::new(403, "SIGN_IN_AGAIN", "Confirm it's you first."),
            Self::LastMethodPassword => {
                Problem::new(422, "LAST_SIGN_IN_METHOD", "Link 42 first, so you can still log in.")
            }
            Self::WeakPassword => Problem::new(400, "WEAK_PASSWORD", "Passwords need at least 10 characters."),
            Self::AccountMerged => {
                Problem::new(422, "ACCOUNT_MERGED", "This account was merged into another one and can't be changed.")
            }
            Self::NoPassword => {
                Problem::new(422, "NO_PASSWORD", "This account has no password yet: set one in Sign-in methods.")
            }
            Self::WrongCurrentPassword => Problem::new(422, "WRONG_PASSWORD", "Your current password is not right."),
            Self::NoTemporaryPassword => {
                Problem::new(422, "NO_TEMPORARY_PASSWORD", "Change your password in Sign-in methods.")
            }
            Self::PasswordTooLong => Problem::new(
                400,
                "PASSWORD_TOO_LONG",
                "Passwords can be at most 72 bytes: about 72 letters, fewer with accents or emoji.",
            ),
        }
    }

    #[must_use]
    pub fn retry_after(&self) -> Option<i64> {
        match self {
            Self::Password(p) => p.retry_after(),
            _ => None,
        }
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    /// Redis's, as text (the session store, the password throttle).
    Redis(String),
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

impl From<password_check::Error> for Error {
    fn from(e: password_check::Error) -> Self {
        match e {
            password_check::Error::Redis(e) => Self::Redis(e.to_string()),
            password_check::Error::Refused(r) => Self::Refused(Refusal::Password(r)),
        }
    }
}

/// Java's `SignInMethods` (#1332: with what still works after a password change).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)] // Java's record, field for field
pub struct SignInMethods {
    pub forty_two_linked: bool,
    pub forty_two_login: Option<String>,
    pub password_set: bool,
    pub can_unlink_forty_two: bool,
    pub can_remove_password: bool,
    pub tokens_left: i64,
    pub apps_left: i64,
    pub calendar_link_kept: bool,
}

/// The session a change comes from: its sign-in, its last proof (sign-in or confirmation), and its id, kept signed in.
#[derive(Debug, Clone, Default)]
pub struct ThisSession {
    pub signed_in_at: Option<OffsetDateTime>,
    pub last_proof: Option<OffsetDateTime>,
    pub kept: Option<revocation::Kept>,
}

struct Account {
    ft_login: Option<String>,
    linked: bool,
    password_hash: Option<String>,
    two_factor_on: bool,
}

async fn load(conn: &mut PgConnection, user: Uuid) -> Result<Account, Error> {
    let a = sqlx::query!(
        r#"SELECT u.ft_login, u.ft_id IS NOT NULL AS "linked!", u.password_hash,
                  EXISTS (SELECT 1 FROM identity.two_factor t WHERE t.user_id = u.id AND t.confirmed_at IS NOT NULL)
                    AS "two_factor_on!"
             FROM identity.users u WHERE u.id = $1 FOR UPDATE OF u"#,
        user
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Refusal::UserNotFound)?;
    Ok(Account {
        ft_login: a.ft_login,
        linked: a.linked,
        password_hash: a.password_hash,
        two_factor_on: a.two_factor_on,
    })
}

fn view(a: &Account, kept: Kept) -> SignInMethods {
    let password_set = a.password_hash.is_some();
    SignInMethods {
        forty_two_linked: a.linked,
        forty_two_login: a.ft_login.clone(),
        password_set,
        can_unlink_forty_two: a.linked && password_set,
        can_remove_password: a.linked && password_set,
        tokens_left: kept.tokens,
        apps_left: kept.apps,
        calendar_link_kept: kept.calendar_link,
    }
}

/// How the person can log in now.
///
/// # Errors
/// `USER_NOT_FOUND`; the database's.
pub async fn of(conn: &mut PgConnection, user: Uuid) -> Result<SignInMethods, Error> {
    Ok(view(&load(conn, user).await?, Kept::default()))
}

/// Java's `prove`, for a password change: the current password, or for a first one a sign-in from the last 10 minutes.
async fn prove(
    redis: &ConnectionManager,
    user: Uuid,
    a: &Account,
    password: Option<&str>,
    session: &ThisSession,
    now: OffsetDateTime,
) -> Result<(), Error> {
    if a.password_hash.is_some() {
        password_check::check(redis, user, a.password_hash.as_deref(), password).await?;
    } else if session.signed_in_at.is_none_or(|at| at < now - FRESH) {
        return Err(Refusal::SignInAgain.into());
    }
    Ok(())
}

/// #1372: a "Confirm it's you" from the last 10 minutes; else, without two-factor, the password as before.
async fn prove_or_confirmed(
    redis: &ConnectionManager,
    user: Uuid,
    a: &Account,
    password: Option<&str>,
    session: &ThisSession,
    now: OffsetDateTime,
) -> Result<(), Error> {
    if session.last_proof.is_some_and(|at| at >= now - FRESH) {
        return Ok(());
    }
    match password.filter(|p| !p.is_empty()) {
        Some(p) if a.password_hash.is_some() && !a.two_factor_on => {
            password_check::check(redis, user, a.password_hash.as_deref(), Some(p)).await?;
            Ok(())
        }
        _ => Err(Refusal::ConfirmFirst.into()),
    }
}

async fn end_other_sessions(
    redis: &ConnectionManager,
    conn: &mut PgConnection,
    user: Uuid,
    session: &ThisSession,
) -> Result<(), Error> {
    revocation::revoke_all_except(redis, conn, user, session.kept.as_ref()).await.map(|_| ()).map_err(Error::Redis)
}

/// What a password change asks.
#[derive(Debug, Clone, Default)]
pub struct PasswordChange<'a> {
    pub current: Option<&'a str>,
    pub new: Option<&'a str>,
    /// null or absent: true.
    pub log_out_others: bool,
    /// A change only: tokens, apps and the calendar link go too.
    pub remove_access: bool,
}

/// A first password, or a new one. A change logs the other devices out and, when asked, removes what works without the
/// password; a first password logs them out unless asked not to.
///
/// # Errors
/// `USER_NOT_FOUND`, the proof's, `WEAK_PASSWORD`, `PASSWORD_TOO_LONG`; the database's, Redis's.
pub async fn set_password(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    user: Uuid,
    change: &PasswordChange<'_>,
    session: &ThisSession,
    now: OffsetDateTime,
) -> Result<SignInMethods, Error> {
    let mut a = load(conn, user).await?;
    let first = a.password_hash.is_none();
    prove(redis, user, &a, change.current, session, now).await?;
    let hash = new_password_hash(change.new)?;
    sqlx::query!(
        "UPDATE identity.users SET password_hash = $2, password_must_change = false, updated_at = $3,
                version = version + 1 WHERE id = $1",
        user,
        hash,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    a.password_hash = Some(hash);
    if !first || change.log_out_others {
        end_other_sessions(redis, conn, user, session).await?;
    }
    let mut kept = Kept::default();
    if !first {
        if change.remove_access {
            credentials::revoke_tokens_and_apps(conn, user, Cause::Changed, now).await?;
        } else {
            kept = credentials::kept(conn, user, now).await?;
        }
    }
    let what = if first { "PASSWORD_SET" } else { "PASSWORD_CHANGED" };
    tell(conn, user, what, a.ft_login.as_deref(), kept, now).await?;
    Ok(view(&a, kept))
}

/// #597 C2: PUT /api/me/password (Java's `LocalAccountService.changeOwnPassword`): the current password (this route's
/// own 422 `WRONG_PASSWORD` when wrong; a pause is a pause), a new one; the other devices are logged out, this one
/// stays; with `remove_access` tokens and apps go too. What's kept is counted before anything is revoked.
///
/// # Errors
/// `USER_NOT_FOUND`, `ACCOUNT_MERGED`, `NO_PASSWORD`, `PASSWORD_PAUSED`, `WRONG_PASSWORD`, the password rules; the
/// database's, Redis's.
pub async fn change_own_password(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    user: Uuid,
    change: &PasswordChange<'_>,
    session: &ThisSession,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let merged =
        sqlx::query_scalar!(r#"SELECT merged_into IS NOT NULL AS "m!" FROM identity.users WHERE id = $1"#, user)
            .fetch_optional(&mut *conn)
            .await?
            .ok_or(Refusal::UserNotFound)?;
    if merged {
        return Err(Refusal::AccountMerged.into());
    }
    let a = load(conn, user).await?;
    let Some(hash) = a.password_hash.as_deref() else { return Err(Refusal::NoPassword.into()) };
    match password_check::check(redis, user, Some(hash), change.current).await {
        Ok(()) => {}
        Err(password_check::Error::Refused(password_check::Refusal::Wrong)) => {
            return Err(Refusal::WrongCurrentPassword.into());
        }
        Err(e) => return Err(e.into()),
    }
    let new = new_password_hash(change.new)?;
    sqlx::query!(
        "UPDATE identity.users SET password_hash = $2, password_must_change = false, updated_at = $3,
                version = version + 1 WHERE id = $1",
        user,
        new,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    let kept = if change.remove_access { Kept::default() } else { credentials::kept(conn, user, now).await? };
    end_other_sessions(redis, conn, user, session).await?;
    if change.remove_access {
        credentials::revoke_tokens_and_apps(conn, user, Cause::Changed, now).await?;
    }
    tell(conn, user, "PASSWORD_CHANGED", a.ft_login.as_deref(), kept, now).await?;
    Ok(())
}

/// #597 C2: PUT …/temporary-password (Java's `AccessRestoreService.replaceTemporaryPassword`), the forced change's
/// exit: only on a temporary password; the new one replaces it, and nothing else changes (this session stays, nobody is
/// told).
///
/// # Errors
/// `USER_NOT_FOUND`, `NO_TEMPORARY_PASSWORD`, the password rules; the database's.
pub async fn replace_temporary_password(
    conn: &mut PgConnection,
    user: Uuid,
    new: Option<&str>,
    now: OffsetDateTime,
) -> Result<SignInMethods, Error> {
    let must_change =
        sqlx::query_scalar!("SELECT password_must_change FROM identity.users WHERE id = $1 FOR UPDATE", user)
            .fetch_optional(&mut *conn)
            .await?
            .ok_or(Refusal::UserNotFound)?;
    if !must_change {
        return Err(Refusal::NoTemporaryPassword.into());
    }
    let hash = new_password_hash(new)?;
    sqlx::query!(
        "UPDATE identity.users SET password_hash = $2, password_must_change = false, updated_at = $3,
                version = version + 1 WHERE id = $1",
        user,
        hash,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    of(conn, user).await
}

/// Removes the password: 42 stays the way in; the other devices are logged out. `password_must_change` stays as it
/// was (Java's, #1651).
///
/// # Errors
/// `USER_NOT_FOUND`, the proof's, `LAST_SIGN_IN_METHOD`; the database's, Redis's.
pub async fn remove_password(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    user: Uuid,
    password: Option<&str>,
    session: &ThisSession,
    now: OffsetDateTime,
) -> Result<SignInMethods, Error> {
    let mut a = load(conn, user).await?;
    prove_or_confirmed(redis, user, &a, password, session, now).await?;
    if !a.linked {
        return Err(Refusal::LastMethodPassword.into());
    }
    sqlx::query!(
        "UPDATE identity.users SET password_hash = NULL, updated_at = $2, version = version + 1 WHERE id = $1",
        user,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    end_other_sessions(redis, conn, user, session).await?;
    tell(conn, user, "PASSWORD_REMOVED", a.ft_login.as_deref(), Kept::default(), now).await?;
    a.password_hash = None;
    Ok(view(&a, Kept::default()))
}

/// Java's `LocalAccountService.encode`: at least 10 characters (UTF-16 units), at most 72 bytes.
///
/// # Errors
/// `WEAK_PASSWORD`, `PASSWORD_TOO_LONG`.
pub fn new_password_hash(raw: Option<&str>) -> Result<String, Refusal> {
    let raw = raw.filter(|p| domain::text::java_len(p) >= MIN_PASSWORD).ok_or(Refusal::WeakPassword)?;
    if raw.len() > MAX_PASSWORD_BYTES {
        return Err(Refusal::PasswordTooLong);
    }
    secrets::hash_password(raw).map_err(|_| Refusal::PasswordTooLong)
}

/// `SignInMethodChanged`'s notice (#1332's words for a password change).
pub(crate) async fn tell(
    conn: &mut PgConnection,
    user: Uuid,
    change: &str,
    ft_login: Option<&str>,
    kept: Kept,
    at: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let title = match change {
        "FORTY_TWO_LINKED" => {
            format!("42 was linked to your account{}", ft_login.map(|l| format!(" ({l})")).unwrap_or_default())
        }
        "FORTY_TWO_UNLINKED" => "42 was unlinked from your account".to_owned(),
        "PASSWORD_SET" => "A password was added to your account".to_owned(),
        "PASSWORD_REMOVED" => "The password was removed from your account".to_owned(),
        _ => "Your password was changed".to_owned(),
    };
    let body = if change == "PASSWORD_CHANGED" {
        let mut body =
            format!("On {}{ZONE_NOTE}. If this wasn't you, change your password and tell us.", notices::when(at));
        if kept.any() {
            body.push('\n');
            body.push_str(&credentials::left_line(kept));
        }
        body
    } else {
        format!("This happened on {}. If this wasn't you, change your password and tell us.", notices::day(at))
    };
    let notice = Notice {
        kind: "SIGN_IN_METHOD_CHANGED",
        title,
        body,
        link: "/settings/security".to_owned(),
        data: json!({ "change": change }),
        dedup_key: format!("SIGN_IN_METHOD_CHANGED:{user}:{}", notices::millis(at)),
    };
    notices::send(conn, notice, &[user]).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_passwords_follow_java_s_two_rules() {
        assert_eq!(new_password_hash(None), Err(Refusal::WeakPassword));
        assert_eq!(new_password_hash(Some("123456789")), Err(Refusal::WeakPassword));
        assert_eq!(new_password_hash(Some(&"é".repeat(37))), Err(Refusal::PasswordTooLong), "74 bytes");
        let hash = new_password_hash(Some("long enough")).unwrap();
        assert!(secrets::password_matches("long enough", &hash, false));
    }
}
