//! Logging in with a password (#597 C2; Java's `AuthController.login`, `LoginThrottle` and `SecondFactorSessions`), with
//! Java's answers. Wrong passwords count in the same Redis keys as Java's and Settings' checks ([`password_check`]):
//! ten in 15 minutes pause password logins for 15 minutes; tries during the pause are refused before any password is
//! looked at and don't extend it. A right one makes a new session: signed in, or (two-factor on) waiting for the code.

use domain::problem::Problem;
use platform::kv::ConnectionManager;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::notices::{self, Notice, ZONE_NOTE};
use crate::password_check::{self, Counted};
use crate::secrets;
use crate::sessions::{self, Record};

/// Why a login was refused, in Java's words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// 429 with `Retry-After` (seconds left).
    Paused(i64),
    /// 401: a wrong password, or no such account: the same answer.
    InvalidCredentials,
    /// 403: the right password, on a disabled account.
    Disabled,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        match self {
            Self::Paused(left) => password_check::Refusal::Paused(*left).problem(),
            Self::InvalidCredentials => Problem::new(401, "INVALID_CREDENTIALS", "Invalid username or password."),
            Self::Disabled => Problem::new(
                403,
                "ACCOUNT_DISABLED",
                "This account is disabled. If you think that's a mistake, tell us.",
            ),
        }
    }

    #[must_use]
    pub fn retry_after(&self) -> Option<i64> {
        match self {
            Self::Paused(left) => Some(*left),
            _ => None,
        }
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Redis(redis::RedisError),
    Refused(Refusal),
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl From<redis::RedisError> for Error {
    fn from(e: redis::RedisError) -> Self {
        Self::Redis(e)
    }
}

impl From<Refusal> for Error {
    fn from(r: Refusal) -> Self {
        Self::Refused(r)
    }
}

/// A login that worked: the new session's cookie and record, and whether it still waits for the second factor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoggedIn {
    pub user: Uuid,
    pub cookie: String,
    pub record: Record,
    pub second_factor_waiting: bool,
}

struct Account {
    id: Uuid,
    status: String,
    password_hash: String,
}

/// The account a name signs in to: an account with a password, by its sign-in login, else by its Clubroom name (#597
/// C2, the code review: login first, then the name). Java asks for both at once and fails on two different accounts
/// (one's login, another's name); never here.
async fn account(conn: &mut PgConnection, name: &str) -> Result<Option<Account>, sqlx::Error> {
    let by_login = sqlx::query_as!(
        Account,
        r#"SELECT id, status, password_hash AS "password_hash!" FROM identity.users
            WHERE lower(login) = lower($1) AND password_hash IS NOT NULL"#,
        name
    )
    .fetch_optional(&mut *conn)
    .await?;
    if by_login.is_some() {
        return Ok(by_login);
    }
    sqlx::query_as!(
        Account,
        r#"SELECT id, status, password_hash AS "password_hash!" FROM identity.users
            WHERE lower(handle) = lower($1) AND password_hash IS NOT NULL"#,
        name
    )
    .fetch_optional(&mut *conn)
    .await
}

/// Java's `LoginThrottle.subject`: the typed name's own key, and the account's id when the (normalised) name is one.
struct Subject {
    name: String,
    account: Option<Uuid>,
}

impl Subject {
    fn counted(&self) -> String {
        self.account.map_or_else(|| self.name.clone(), |id| id.to_string())
    }
}

/// POST /api/auth/login's work (the route checks both fields aren't blank first). `noop_allowed`: `{noop}` passwords
/// (never in production).
///
/// # Errors
/// [`Refusal`]s; the database's, Redis's.
pub async fn login(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    username: &str,
    password: &str,
    user_agent: Option<&str>,
    noop_allowed: bool,
    now: OffsetDateTime,
) -> Result<LoggedIn, Error> {
    let normalized = password_check::normalized_name(username);
    let subject = Subject {
        name: password_check::name_subject(username),
        account: account(conn, &normalized).await?.map(|a| a.id),
    };
    if let Some(left) = password_check::paused_for(redis, &subject.name).await? {
        return Err(Refusal::Paused(left).into());
    }
    // Spring's own lookup takes the name as typed (only its case is ignored), as here
    let found = account(conn, username).await?;
    if !found.as_ref().is_some_and(|a| a.password_hash.starts_with("{bcrypt}")) {
        secrets::spend_a_check(password); // C2's review: no answer by timing to "is there such an account?"
    }
    let Some(found) = found.filter(|a| secrets::password_matches(password, &a.password_hash, noop_allowed)) else {
        wrong(conn, redis, &subject, now).await?;
        return Err(Refusal::InvalidCredentials.into());
    };
    password_check::right_for(redis, &subject.counted()).await?;
    if found.status != "ACTIVE" {
        return Err(Refusal::Disabled.into());
    }
    let waiting = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM identity.two_factor WHERE user_id = $1 AND confirmed_at IS NOT NULL) AS "on!""#,
        found.id
    )
    .fetch_one(&mut *conn)
    .await?;
    let (cookie, record) = sessions::create(redis, found.id, "pwd", waiting, now, user_agent).await?;
    if !waiting {
        logged_in(conn, found.id, now).await?;
    }
    Ok(LoggedIn { user: found.id, cookie, record, second_factor_waiting: waiting })
}

/// Java's `recordLogin`: when they last logged in.
///
/// # Errors
/// The database's.
pub async fn logged_in(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE identity.users SET last_login_at = $2, version = version + 1 WHERE id = $1",
        user,
        crate::names::micros(now)
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Java's `LoginThrottle.wrong`: the count, and at the tenth an account's typed name is paused too and its owner told.
async fn wrong(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    subject: &Subject,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let counted = password_check::wrong_for(redis, &subject.counted()).await?;
    if counted != Counted::Counted
        && let Some(owner) = subject.account
    {
        password_check::pause_for(redis, &subject.name).await?;
        paused_notice(conn, owner, now).await?;
    }
    Ok(())
}

/// #1165 (AW-3): `SIGN_IN_PAUSED` in the design lead's words, once a club day (Java's key).
async fn paused_notice(conn: &mut PgConnection, owner: Uuid, at: OffsetDateTime) -> Result<(), sqlx::Error> {
    let two_factor_on = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM identity.two_factor WHERE user_id = $1 AND confirmed_at IS NOT NULL) AS "on!""#,
        owner
    )
    .fetch_one(&mut *conn)
    .await?;
    let tail = if two_factor_on {
        "Two-factor login is on, so a password alone isn't enough."
    } else {
        "If it wasn't, your account is still safe; turning on two-factor login in Settings › Account and security \
         makes it safer."
    };
    let club_day = notices::club_day(at);
    let notice = Notice {
        kind: "SIGN_IN_PAUSED",
        title: "Someone tried to log in to your account".to_owned(),
        body: format!(
            "There were 10 wrong passwords for your account on {}{ZONE_NOTE}, so we paused password logins for 15 \
             minutes. If this was you, wait or reset your password. {tail}",
            notices::when(at)
        ),
        link: "/settings/security".to_owned(),
        data: serde_json::json!({}),
        dedup_key: format!("SIGN_IN_PAUSED:{owner}:{club_day}"),
    };
    notices::send(conn, notice, &[owner]).await
}
