//! A person's own second factor (#597 B1; Java's `TwoFactorController`, `TwoFactorService`, `IdentityConfirmation`'s
//! first factor): setting it up, turning it on, new recovery codes, turning it off. Signing in with it stays Java's
//! until the sessions move (C1).
//!
//! Wrong codes count on the account's row: five in a row lock it for 15 minutes, and a third lock in a day tells the
//! administrators. The count, the lock and the alert are kept even though the request answers 400 (Java's
//! `noRollbackFor = WrongCode`): [`Refusal::keeps_changes`] says the caller commits before answering.

use std::fmt::Write as _;
use std::sync::OnceLock;

use domain::problem::Problem;
use platform::kv::ConnectionManager;
use ring::rand::{SecureRandom, SystemRandom};
use serde::Serialize;
use serde_json::json;
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::names::micros;
use crate::notices::{self, Notice};
use crate::password_check;
use crate::secrets::{self, TwoFactorKey};

/// `TwoFactorService.ISSUER`.
const ISSUER: &str = "Clubroom";
/// `FRESH_SIGN_IN`: how recent a sign-in stands in for a password, for an account without one.
const FRESH: Duration = Duration::minutes(10);
/// `TwoFactor.MAX_FAILED_ATTEMPTS`, `LOCK`.
const MAX_FAILED: i32 = 5;
const LOCK: Duration = Duration::minutes(15);
/// `REPEATED_LOCKOUTS` in `REPEATED_WINDOW`: the administrators are told.
const REPEATED_LOCKOUTS: i64 = 3;
const REPEATED_WINDOW: Duration = Duration::hours(24);
/// `RecoveryCode.PER_SET`, `ALPHABET` (31 characters: no 0, o, 1, l, i).
const PER_SET: usize = 10;
const ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";

/// This server's second-factor settings (Java's `TwoFactorCipher`): the key, and whether administrators must have it.
#[derive(Debug)]
pub struct Settings {
    pub key: Option<TwoFactorKey>,
    /// `app.two-factor.required-for-admins` (default true); it applies only with a key.
    pub required_for_admins: bool,
}

static SETTINGS: OnceLock<Settings> = OnceLock::new();

/// Reads `APP_TWO_FACTOR_KEY` and `APP_TWO_FACTOR_REQUIRED_FOR_ADMINS` once, at startup.
///
/// # Errors
/// A key that isn't 32 bytes in base64: the server doesn't start, as Java doesn't.
pub fn configure(var: impl Fn(&str) -> Option<String>) -> Result<(), String> {
    let key = TwoFactorKey::parse(var("APP_TWO_FACTOR_KEY").as_deref())?;
    crate::links::configure(var("APP_TWO_FACTOR_KEY").as_deref()); // #597 C3: reset requests' address hashes, as Java's
    let required_for_admins =
        var("APP_TWO_FACTOR_REQUIRED_FOR_ADMINS").is_none_or(|v| !v.trim().eq_ignore_ascii_case("false"));
    let _ = SETTINGS.set(Settings { key, required_for_admins });
    Ok(())
}

/// The settings [`configure`] read; none configured (a test that didn't) is no key.
#[must_use]
pub fn settings() -> &'static Settings {
    SETTINGS.get_or_init(|| Settings { key: None, required_for_admins: true })
}

impl Settings {
    /// `requiredForAdmins()`: the rule holds only where a key makes it possible.
    #[must_use]
    pub fn admins_must(&self) -> bool {
        self.key.is_some() && self.required_for_admins
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    UserNotFound,
    Password(password_check::Refusal),
    SignInAgain,
    /// `PROOF_REQUIRED`: with a password, an empty one; without, no recent Login with 42.
    ProofRequired {
        has_password: bool,
    },
    /// #597 C2: confirm-identity's own `PROOF_REQUIRED` words (Java's `IdentityConfirmation`).
    Proof(&'static str),
    Unavailable,
    AlreadyOn,
    NotStarted,
    NotOn,
    RequiredForAdmins,
    /// Minutes left on the lock (Java's `secondsLeft / 60 + 1`, so a new lock says 16).
    Locked(i64),
    CodeWrong,
    RecoveryCodeWrong,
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
                "Sign in again to set up two-factor sign-in: it needs a sign-in from the last 10 minutes.",
            ),
            Self::ProofRequired { has_password: true } => {
                Problem::new(400, "PROOF_REQUIRED", "Enter your password and a two-factor code.")
            }
            Self::Proof(words) => Problem::new(400, "PROOF_REQUIRED", *words),
            Self::ProofRequired { has_password: false } => {
                Problem::new(400, "PROOF_REQUIRED", "Log in with 42 again, then enter a two-factor code.")
            }
            Self::Unavailable => {
                Problem::new(503, "TWO_FACTOR_UNAVAILABLE", "Two-factor sign-in isn't available on this server yet.")
            }
            Self::AlreadyOn => Problem::new(409, "TWO_FACTOR_ALREADY_ON", "Two-factor sign-in is already on."),
            Self::NotStarted => {
                Problem::new(409, "TWO_FACTOR_NOT_STARTED", "Start the setup again: scan the new QR code.")
            }
            Self::NotOn => Problem::new(409, "TWO_FACTOR_NOT_ON", "Two-factor sign-in isn't on."),
            Self::RequiredForAdmins => Problem::new(
                403,
                "TWO_FACTOR_REQUIRED_FOR_ADMINS",
                "Admins must keep two-factor login on. Another admin can reset it if you lose your phone.",
            ),
            Self::Locked(minutes) => Problem::new(
                422,
                "TWO_FACTOR_LOCKED",
                format!(
                    "Too many wrong codes. Try again in {minutes} {}.",
                    if *minutes == 1 { "minute" } else { "minutes" }
                ),
            ),
            Self::CodeWrong => Problem::new(
                400,
                "TWO_FACTOR_CODE_WRONG",
                "That code isn't right. Check the time on your phone, or wait for the next code.",
            ),
            Self::RecoveryCodeWrong => Problem::new(
                400,
                "TWO_FACTOR_RECOVERY_CODE_WRONG",
                "That recovery code isn't right, or was already used.",
            ),
        }
    }

    /// A wrong code's count (and any lock and alert) is kept: commit, then answer.
    #[must_use]
    pub fn keeps_changes(&self) -> bool {
        matches!(self, Self::CodeWrong | Self::RecoveryCodeWrong)
    }

    /// `Retry-After` for a paused password.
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
    Redis(redis::RedisError),
    /// A stored secret this key can't open (another key, a damaged row): a 500, as Java's.
    Sealed(secrets::OpenError),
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
            password_check::Error::Redis(e) => Self::Redis(e),
            password_check::Error::Refused(r) => Self::Refused(Refusal::Password(r)),
        }
    }
}

/// Java's `TwoFactorStatus`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub available: bool,
    pub enabled: bool,
    #[serde(with = "platform::instant::option")]
    pub enabled_at: Option<OffsetDateTime>,
    pub recovery_codes_left: i64,
}

/// Java's `TwoFactorSetup`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub otpauth_uri: String,
    pub secret: String,
}

/// What a first factor needs from the session: when it signed in with 42, if it did (Java's `fortyTwoAt`).
#[derive(Debug, Clone, Copy, Default)]
pub struct FirstFactor<'a> {
    pub password: Option<&'a str>,
    pub forty_two_at: Option<OffsetDateTime>,
}

struct Account {
    login: String,
    password_hash: Option<String>,
    admin: bool,
}

async fn account(conn: &mut PgConnection, user: Uuid) -> Result<Account, Error> {
    let found = sqlx::query!(
        r#"SELECT login, password_hash, platform_role = 'ADMIN' AS "admin!" FROM identity.users WHERE id = $1"#,
        user
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Refusal::UserNotFound)?;
    Ok(Account { login: found.login, password_hash: found.password_hash, admin: found.admin })
}

/// Whether it's on, and how many recovery codes are left.
///
/// # Errors
/// The database's.
pub async fn status(conn: &mut PgConnection, user: Uuid) -> Result<Status, sqlx::Error> {
    let on = sqlx::query_scalar!("SELECT confirmed_at FROM identity.two_factor WHERE user_id = $1", user)
        .fetch_optional(&mut *conn)
        .await?
        .flatten();
    let left = if on.is_some() {
        sqlx::query_scalar!(
            r#"SELECT count(*) AS "n!" FROM identity.two_factor_recovery_codes WHERE user_id = $1 AND used_at IS NULL"#,
            user
        )
        .fetch_one(&mut *conn)
        .await?
    } else {
        0
    };
    Ok(Status { available: settings().key.is_some(), enabled: on.is_some(), enabled_at: on, recovery_codes_left: left })
}

/// Starts (or restarts) the setup: the password, or for an account without one a sign-in from the last 10 minutes,
/// comes first (a wrong password counts even when the setup then can't start).
///
/// # Errors
/// `USER_NOT_FOUND`, `PASSWORD_PAUSED`, `PASSWORD_WRONG`, `SIGN_IN_AGAIN`, `TWO_FACTOR_UNAVAILABLE`,
/// `TWO_FACTOR_ALREADY_ON`; the database's, Redis's.
///
/// # Panics
/// When the system has no random numbers to give.
pub async fn start(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    key: Option<&TwoFactorKey>,
    user: Uuid,
    password: Option<&str>,
    signed_in_at: Option<OffsetDateTime>,
    now: OffsetDateTime,
) -> Result<Setup, Error> {
    let me = account(conn, user).await?;
    if me.password_hash.is_some() {
        password_check::check(redis, user, me.password_hash.as_deref(), password).await?;
    } else if signed_in_at.is_none_or(|at| at < now - FRESH) {
        return Err(Refusal::SignInAgain.into());
    }
    let key = key.ok_or(Refusal::Unavailable)?;
    let mut secret = [0u8; 20];
    SystemRandom::new().fill(&mut secret).expect("the system's random numbers");
    let sealed = key.seal(user, &secret);
    let on = sqlx::query_scalar!("SELECT confirmed_at FROM identity.two_factor WHERE user_id = $1 FOR UPDATE", user)
        .fetch_optional(&mut *conn)
        .await?;
    match on {
        Some(Some(_)) => return Err(Refusal::AlreadyOn.into()),
        Some(None) => {
            sqlx::query!(
                "UPDATE identity.two_factor SET secret = $2, created_at = $3, last_used_step = 0, failed_attempts = 0,
                        locked_until = NULL WHERE user_id = $1",
                user,
                sealed,
                micros(now)
            )
            .execute(&mut *conn)
            .await?;
        }
        None => {
            sqlx::query!(
                "INSERT INTO identity.two_factor (user_id, secret, created_at, confirmed_at, last_used_step,
                                                  failed_attempts)
                 VALUES ($1, $2, $3, NULL, 0, 0)",
                user,
                sealed,
                micros(now)
            )
            .execute(&mut *conn)
            .await?;
        }
    }
    let base32 = secrets::base32(&secret);
    let enc = |s: &str| url_encode(s);
    let otpauth_uri = format!(
        "otpauth://totp/{}:{}?secret={base32}&issuer={}&algorithm=SHA1&digits=6&period=30",
        enc(ISSUER),
        enc(&me.login),
        enc(ISSUER)
    );
    Ok(Setup { otpauth_uri, secret: base32 })
}

/// Java's `URLEncoder.encode(…, UTF-8)` with `+` as `%20`: letters, digits and `.-*_` stay; every other byte is `%XX`.
fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'*' | b'_') {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

/// Java's `IdentityConfirmation.confirmFirstFactor` (with a code to come): the password, or for an account without one
/// a Login with 42 from the last 10 minutes.
///
/// # Errors
/// `USER_NOT_FOUND`, `PROOF_REQUIRED`, `PASSWORD_PAUSED`, `PASSWORD_WRONG`; the database's, Redis's.
pub async fn prove_first(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    user: Uuid,
    first: FirstFactor<'_>,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let me = account(conn, user).await?;
    if me.password_hash.is_some() {
        if first.password.is_none_or(str::is_empty) {
            return Err(Refusal::ProofRequired { has_password: true }.into());
        }
        password_check::check(redis, user, me.password_hash.as_deref(), first.password).await?;
    } else if first.forty_two_at.is_none_or(|at| at < now - FRESH) {
        return Err(Refusal::ProofRequired { has_password: false }.into());
    }
    Ok(())
}

/// #597 C2: POST /api/me/confirm-identity's check (Java's `IdentityConfirmation.confirm`): the first factor (the
/// password, or for an account without one a Login with 42 from the last 10 minutes), then, with two-factor on, a code
/// or a recovery code (used up). The caller marks the session's proof fresh.
///
/// # Errors
/// `USER_NOT_FOUND`, `PROOF_REQUIRED`, `PASSWORD_PAUSED`, `PASSWORD_WRONG`, `TWO_FACTOR_NOT_ON`, `TWO_FACTOR_LOCKED`, a
/// wrong code (kept: the caller commits); the database's, Redis's.
#[allow(clippy::too_many_arguments)] // Java's inputs, one by one
pub async fn confirm_identity(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    key: Option<&TwoFactorKey>,
    user: Uuid,
    password: Option<&str>,
    code: Option<&str>,
    forty_two_at: Option<OffsetDateTime>,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let on = locked_row(conn, user).await?.is_some_and(|r| r.confirmed_at.is_some());
    let me = account(conn, user).await?;
    let has_password = me.password_hash.is_some();
    if has_password {
        if password.is_none_or(str::is_empty) {
            let words = if on { "Enter your password and a two-factor code." } else { "Enter your password." };
            return Err(Refusal::Proof(words).into());
        }
        password_check::check(redis, user, me.password_hash.as_deref(), password).await?;
    } else if forty_two_at.is_none_or(|at| at < now - FRESH) {
        let words = if on {
            "Log in with 42 again, then enter a two-factor code."
        } else {
            "Log in with 42 again to confirm it's you."
        };
        return Err(Refusal::Proof(words).into());
    }
    if !on {
        return Ok(());
    }
    let Some(code) = code.filter(|c| !c.trim().is_empty()) else {
        let words = if has_password { "Enter a two-factor code too." } else { "Enter a two-factor code." };
        return Err(Refusal::Proof(words).into());
    };
    let row = locked_row(conn, user).await?.filter(|r| r.confirmed_at.is_some()).ok_or(Refusal::NotOn)?;
    app_or_recovery_code(conn, key, user, &row, code, now).await
}

struct Row {
    secret: Vec<u8>,
    confirmed_at: Option<OffsetDateTime>,
    last_used_step: i64,
    failed_attempts: i32,
    locked_until: Option<OffsetDateTime>,
}

async fn locked_row(conn: &mut PgConnection, user: Uuid) -> Result<Option<Row>, sqlx::Error> {
    sqlx::query_as!(
        Row,
        "SELECT secret, confirmed_at, last_used_step, failed_attempts, locked_until FROM identity.two_factor
          WHERE user_id = $1 FOR UPDATE",
        user
    )
    .fetch_optional(&mut *conn)
    .await
}

/// Turns it on with a first code from the app (never a recovery code); the first set of recovery codes.
///
/// # Errors
/// `TWO_FACTOR_NOT_STARTED` (none started, or already on), `TWO_FACTOR_LOCKED`, `TWO_FACTOR_UNAVAILABLE`,
/// `TWO_FACTOR_CODE_WRONG` (kept: see [`Refusal::keeps_changes`]); the database's.
pub async fn confirm(
    conn: &mut PgConnection,
    key: Option<&TwoFactorKey>,
    user: Uuid,
    code: &str,
    now: OffsetDateTime,
) -> Result<Vec<String>, Error> {
    let row = locked_row(conn, user).await?.filter(|r| r.confirmed_at.is_none()).ok_or(Refusal::NotStarted)?;
    app_code(conn, key, user, &row, code, now).await?;
    // the code review (Java's User::twoFactorSetUp): the first admin's last setup step is done with it
    sqlx::query!("UPDATE identity.users SET admin_setup = NULL WHERE id = $1 AND admin_setup = 'TWO_FACTOR'", user)
        .execute(&mut *conn)
        .await?;
    new_recovery_codes(conn, user, now).await
}

/// A new set of recovery codes, for an app code or an unused recovery code; the old set goes.
///
/// # Errors
/// `TWO_FACTOR_NOT_ON`, `TWO_FACTOR_LOCKED`, a wrong code (kept); the database's.
pub async fn new_codes(
    conn: &mut PgConnection,
    key: Option<&TwoFactorKey>,
    user: Uuid,
    code: &str,
    now: OffsetDateTime,
) -> Result<Vec<String>, Error> {
    let row = locked_row(conn, user).await?.filter(|r| r.confirmed_at.is_some()).ok_or(Refusal::NotOn)?;
    app_or_recovery_code(conn, key, user, &row, code, now).await?;
    new_recovery_codes(conn, user, now).await
}

/// Turns it off, for an app code or an unused recovery code; never for an administrator where they must keep it
/// (checked first).
///
/// # Errors
/// `TWO_FACTOR_REQUIRED_FOR_ADMINS`, `TWO_FACTOR_NOT_ON`, `TWO_FACTOR_LOCKED`, a wrong code (kept); the database's.
pub async fn turn_off(
    conn: &mut PgConnection,
    key: Option<&TwoFactorKey>,
    admins_must: bool,
    user: Uuid,
    code: &str,
    now: OffsetDateTime,
) -> Result<(), Error> {
    if admins_must && account(conn, user).await?.admin {
        return Err(Refusal::RequiredForAdmins.into());
    }
    let row = locked_row(conn, user).await?.filter(|r| r.confirmed_at.is_some()).ok_or(Refusal::NotOn)?;
    app_or_recovery_code(conn, key, user, &row, code, now).await?;
    sqlx::query!("DELETE FROM identity.two_factor_recovery_codes WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM identity.two_factor WHERE user_id = $1", user).execute(&mut *conn).await?;
    Ok(())
}

/// Whether an administrator must still set it up (Java's `adminNeedsSetup`).
///
/// # Errors
/// The database's.
pub async fn admin_needs_setup(conn: &mut PgConnection, admins_must: bool, user: Uuid) -> Result<bool, sqlx::Error> {
    if !admins_must {
        return Ok(false);
    }
    sqlx::query_scalar!(
        r#"SELECT u.platform_role = 'ADMIN' AND NOT EXISTS (SELECT 1 FROM identity.two_factor t
                                                  WHERE t.user_id = u.id AND t.confirmed_at IS NOT NULL) AS "needs!"
             FROM identity.users u WHERE u.id = $1"#,
        user
    )
    .fetch_optional(&mut *conn)
    .await
    .map(|n| n.unwrap_or(false))
}

fn locked(row: &Row, now: OffsetDateTime) -> Result<(), Refusal> {
    match row.locked_until.filter(|until| *until > now) {
        Some(until) => Err(Refusal::Locked(((until - now).whole_seconds() / 60 + 1).max(1))),
        None => Ok(()),
    }
}

/// Java's `checkAppOrRecoveryCode`: six digits once all whitespace is gone is an app code, anything else a recovery
/// code.
async fn app_or_recovery_code(
    conn: &mut PgConnection,
    key: Option<&TwoFactorKey>,
    user: Uuid,
    row: &Row,
    code: &str,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let bare: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if bare.len() == 6 && bare.bytes().all(|b| b.is_ascii_digit()) {
        return app_code(conn, key, user, row, code, now).await;
    }
    use_recovery_code(conn, user, row, code, now).await
}

/// #597 C2: the code at sign-in (Java's `TwoFactorService.verify`): a recovery code when one is given, else the app's
/// code. Its wrong-code count and lock are Settings' own.
///
/// # Errors
/// `TWO_FACTOR_NOT_ON`, `TWO_FACTOR_LOCKED`, a wrong code or recovery code (kept: the caller commits); the database's.
pub async fn verify_sign_in(
    conn: &mut PgConnection,
    key: Option<&TwoFactorKey>,
    user: Uuid,
    code: Option<&str>,
    recovery: Option<&str>,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let row = locked_row(conn, user).await?.filter(|r| r.confirmed_at.is_some()).ok_or(Refusal::NotOn)?;
    if let Some(recovery) = recovery.filter(|r| !r.trim().is_empty()) {
        return use_recovery_code(conn, user, &row, recovery, now).await;
    }
    app_code(conn, key, user, &row, code.unwrap_or_default(), now).await
}

/// Java's `useRecoveryCode`: an unused one, used up by this; a wrong one counts as a wrong code.
async fn use_recovery_code(
    conn: &mut PgConnection,
    user: Uuid,
    row: &Row,
    code: &str,
    now: OffsetDateTime,
) -> Result<(), Error> {
    locked(row, now)?;
    let spent = sqlx::query!(
        "UPDATE identity.two_factor_recovery_codes SET used_at = $3
          WHERE id = (SELECT id FROM identity.two_factor_recovery_codes
                       WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL LIMIT 1)",
        user,
        secrets::recovery_code_hash(code),
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    if spent.rows_affected() == 0 {
        return wrong(conn, user, row, Refusal::RecoveryCodeWrong, now).await;
    }
    sqlx::query!("UPDATE identity.two_factor SET failed_attempts = 0, locked_until = NULL WHERE user_id = $1", user)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Java's `checkAppCode`: not while locked; within the drift, after the last step used.
async fn app_code(
    conn: &mut PgConnection,
    key: Option<&TwoFactorKey>,
    user: Uuid,
    row: &Row,
    code: &str,
    now: OffsetDateTime,
) -> Result<(), Error> {
    locked(row, now)?;
    let key = key.ok_or(Refusal::Unavailable)?;
    let secret = key.open(user, &row.secret).map_err(Error::Sealed)?;
    let Some(step) = secrets::matching_step(&secret, code, secrets::step_at(now.unix_timestamp()), row.last_used_step)
    else {
        return wrong(conn, user, row, Refusal::CodeWrong, now).await;
    };
    sqlx::query!(
        "UPDATE identity.two_factor SET last_used_step = $2, failed_attempts = 0, locked_until = NULL,
                confirmed_at = coalesce(confirmed_at, $3) WHERE user_id = $1",
        user,
        step,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Java's `wrong`: one more; the fifth locks for 15 minutes and is written down, and a third lock in a day tells the
/// administrators. Answers `refusal`, which the caller commits.
async fn wrong(
    conn: &mut PgConnection,
    user: Uuid,
    row: &Row,
    refusal: Refusal,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let failed = row.failed_attempts + 1;
    if failed < MAX_FAILED {
        sqlx::query!("UPDATE identity.two_factor SET failed_attempts = $2 WHERE user_id = $1", user, failed)
            .execute(&mut *conn)
            .await?;
        return Err(refusal.into());
    }
    let now = micros(now);
    sqlx::query!(
        "UPDATE identity.two_factor SET failed_attempts = 0, locked_until = $2 WHERE user_id = $1",
        user,
        now + LOCK
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!("INSERT INTO identity.two_factor_lockouts (user_id, locked_at) VALUES ($1, $2)", user, now)
        .execute(&mut *conn)
        .await?;
    let lockouts = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM identity.two_factor_lockouts WHERE user_id = $1 AND locked_at > $2"#,
        user,
        now - REPEATED_WINDOW
    )
    .fetch_one(&mut *conn)
    .await?;
    if lockouts == REPEATED_LOCKOUTS {
        tell_admins_of_lockouts(conn, user, lockouts, now).await?;
    }
    Err(refusal.into())
}

/// `TwoFactorLockedOutRepeatedly`'s notice, to every active administrator.
async fn tell_admins_of_lockouts(
    conn: &mut PgConnection,
    user: Uuid,
    lockouts: i64,
    at: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let who = sqlx::query!("SELECT display_name, handle FROM identity.users WHERE id = $1", user)
        .fetch_optional(&mut *conn)
        .await?
        .map_or_else(|| "An account".to_owned(), |u| format!("{} (@{})", u.display_name, u.handle));
    let admins: Vec<Uuid> =
        sqlx::query_scalar!("SELECT id FROM identity.users WHERE platform_role = 'ADMIN' AND status = 'ACTIVE'")
            .fetch_all(&mut *conn)
            .await?;
    let notice = Notice {
        kind: "TWO_FACTOR_LOCKOUTS",
        title: "Repeated wrong two-factor codes".to_owned(),
        body: format!(
            "{who}'s code checks locked {lockouts} times in a day: someone may be guessing codes with the password. \
             Check with them, and disable the account in Admin › People if needed."
        ),
        link: format!("/admin/people/{user}"),
        data: json!({ "userId": user }),
        dedup_key: format!("TWO_FACTOR_LOCKOUTS:{user}:{}", notices::day(at)),
    };
    notices::send(conn, notice, &admins).await
}

/// A fresh set of [`PER_SET`] codes (`xxxxx-xxxxx`); every earlier code of theirs goes, used or not.
async fn new_recovery_codes(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> Result<Vec<String>, Error> {
    sqlx::query!("DELETE FROM identity.two_factor_recovery_codes WHERE user_id = $1", user).execute(&mut *conn).await?;
    let codes: Vec<String> = (0..PER_SET).map(|_| recovery_code()).collect();
    for code in &codes {
        sqlx::query!(
            "INSERT INTO identity.two_factor_recovery_codes (id, user_id, code_hash, created_at, used_at)
             VALUES ($1, $2, $3, $4, NULL)",
            Uuid::new_v4(),
            user,
            secrets::recovery_code_hash(code),
            micros(now)
        )
        .execute(&mut *conn)
        .await?;
    }
    Ok(codes)
}

/// Ten characters drawn uniformly from [`ALPHABET`], a hyphen after the fifth.
fn recovery_code() -> String {
    let rng = SystemRandom::new();
    let mut out = String::with_capacity(11);
    while out.len() < 11 {
        if out.len() == 5 {
            out.push('-');
        }
        let mut byte = [0u8; 1];
        rng.fill(&mut byte).expect("the system's random numbers");
        // uniform: only bytes below the largest multiple of 31 are used
        let limit = u8::try_from(256 / ALPHABET.len() * ALPHABET.len()).unwrap_or(u8::MAX);
        if byte[0] < limit {
            out.push(char::from(ALPHABET[usize::from(byte[0]) % ALPHABET.len()]));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_codes_are_ten_unambiguous_characters_with_a_hyphen() {
        for _ in 0..50 {
            let c = recovery_code();
            assert_eq!(c.len(), 11, "{c}");
            assert_eq!(&c[5..6], "-");
            assert!(c.bytes().enumerate().all(|(i, b)| i == 5 || ALPHABET.contains(&b)), "{c}");
        }
    }

    #[test]
    fn setup_links_encode_as_java_s_url_encoder() {
        assert_eq!(url_encode("Clubroom"), "Clubroom");
        assert_eq!(url_encode("ana silva+1@x"), "ana%20silva%2B1%40x");
        assert_eq!(url_encode("joão"), "jo%C3%A3o");
    }

    #[test]
    fn a_new_lock_says_16_minutes_as_java_s_does() {
        let now = OffsetDateTime::UNIX_EPOCH;
        let row = Row {
            secret: Vec::new(),
            confirmed_at: None,
            last_used_step: 0,
            failed_attempts: 0,
            locked_until: Some(now + LOCK),
        };
        assert_eq!(locked(&row, now), Err(Refusal::Locked(16)));
        assert_eq!(
            locked(&Row { locked_until: Some(now + Duration::seconds(30)), ..row }, now),
            Err(Refusal::Locked(1))
        );
    }
}
