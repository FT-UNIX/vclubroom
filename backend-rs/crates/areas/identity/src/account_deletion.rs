//! #1226 (U-93 A, DL-8): an account becomes a "Deleted account" placeholder (Java's `AccountDeletionService`). The
//! row and its id stay, so the messages and posts it leaves behind keep an author; its sign-in methods and personal
//! fields go, its Clubroom name (and login) stay reserved for 90 days (U-95 A), and a 42 account leaves a one-way
//! fingerprint for a year (U-205 A, U-206 A). Identity's own records go here, in the caller's transaction; the other
//! areas' (memberships, goals' joins, social) go when the [`ACCOUNT_DELETED`] outbox row is handled.

use std::sync::OnceLock;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use domain::problem::Problem;
use platform::outbox::{self, Target};
use redis::aio::ConnectionManager;
use ring::hmac;
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

/// What the placeholder is called, everywhere.
pub const PLACEHOLDER: &str = "Deleted account";
/// U-95 A: how long the Clubroom name stays reserved.
pub const NAME_RESERVED: Duration = Duration::days(90);
/// U-205 A: how long the 42 fingerprint is kept.
pub const FINGERPRINT_KEPT: Duration = Duration::days(365);
/// The outbox row the other areas' clean-up reads (Java's `AccountDeleted` event).
pub const ACCOUNT_DELETED: &str = "identity.account_deleted";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    ReasonRequired,
    /// `ticketNumber` given, but not a Help request's number.
    TicketNumberInvalid,
    UserNotFound,
    Yourself,
    AlreadyDeleted,
    Merged,
    Admin,
    /// The person's Clubroom name, to type.
    ConfirmationMismatch(String),
}

impl Refusal {
    /// Java's codes and words (account deletion's refusals, in the design lead's words).
    #[must_use]
    pub fn problem(&self) -> Problem {
        let (status, code, detail): (u16, &str, String) = match self {
            Self::ReasonRequired => (400, "REASON_REQUIRED", "Add a reason. It goes in the audit log.".into()),
            Self::TicketNumberInvalid => {
                (400, "TICKET_NUMBER_INVALID", "Use the Help request's number, like T-142.".into())
            }
            Self::UserNotFound => (404, "USER_NOT_FOUND", "User not found".into()),
            Self::Yourself => (422, "CANNOT_CHANGE_SELF", "Ask another admin to delete your own account.".into()),
            Self::AlreadyDeleted => (422, "ACCOUNT_DELETED", "This account was deleted.".into()),
            Self::Merged => {
                (422, "ACCOUNT_MERGED", "This account was merged into another one. Delete that one instead.".into())
            }
            Self::Admin => (422, "ACCOUNT_IS_ADMIN", "This person is an admin. Remove their admin role first.".into()),
            Self::ConfirmationMismatch(handle) => (400, "CONFIRMATION_MISMATCH", format!("Type {handle} to confirm.")),
        };
        Problem::new(status, code, detail)
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    /// Ending the sessions: Redis's, as a string.
    Sessions(String),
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

/// The [`ACCOUNT_DELETED`] row's payload (Java's `AccountDeleted` event).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountDeleted {
    pub user_id: Uuid,
    pub by: Uuid,
    #[serde(with = "platform::instant")]
    pub at: OffsetDateTime,
}

/// What was deleted, for the audit line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Deleted {
    pub user: Uuid,
    /// The reason, stripped.
    pub reason: String,
    /// The Help request it answers (RB-2), for the audit line's `ticketNumber`.
    pub ticket_number: Option<i64>,
}

/// The optional Help request number (RB-2): a positive whole number, as JSON's number or its digits in a string (as
/// Java's `Long` reads it), "T-" in front or not (WQ-7: Help shows "T-142"); absent or null is none.
///
/// # Errors
/// [`Refusal::TicketNumberInvalid`] for anything else: zero, a negative, a fraction, a word.
pub fn ticket_number(raw: Option<&serde_json::Value>) -> Result<Option<i64>, Refusal> {
    let number = match raw {
        None | Some(serde_json::Value::Null) => return Ok(None),
        Some(serde_json::Value::Number(n)) => n.as_i64(),
        Some(serde_json::Value::String(s)) => {
            let s = s.trim();
            // WQ-7: as Help shows it, "T-142" (any case), or the digits alone
            let digits = s.get(..2).filter(|t| t.eq_ignore_ascii_case("T-")).map_or(s, |_| &s[2..]);
            digits.parse::<i64>().ok()
        }
        Some(_) => None,
    };
    number.filter(|n| *n > 0).map(Some).ok_or(Refusal::TicketNumberInvalid)
}

/// What the admin sent: the Clubroom name, typed (an "@" in front and any case are fine), the reason for the audit
/// log, and the Help request it answers (RB-2), as JSON.
#[derive(Debug, Clone, Copy, Default)]
pub struct Request<'a> {
    pub confirm_name: Option<&'a str>,
    pub reason: Option<&'a str>,
    pub ticket_number: Option<&'a serde_json::Value>,
}

/// An admin (or the runbook) deletes someone's account. In the caller's transaction, but the sessions end at once, as
/// Java's do.
///
/// # Errors
/// A [`Refusal`] in Java's order (the reason first, then the account), the database's, or Redis's.
pub async fn delete(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    admin: Uuid,
    user: Uuid,
    request: Request<'_>,
    now: OffsetDateTime,
) -> Result<Deleted, Error> {
    let reason =
        request.reason.map(domain::text::java_strip).filter(|r| !r.is_empty()).ok_or(Refusal::ReasonRequired)?;
    let ticket_number = ticket_number(request.ticket_number)?;
    let found = sqlx::query!(
        r#"SELECT handle, login, status, merged_into, platform_role = 'ADMIN' AS "admin!", ft_id
           FROM identity.users WHERE id = $1 FOR UPDATE"#,
        user
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Refusal::UserNotFound)?;
    if admin == user {
        return Err(Refusal::Yourself.into());
    }
    if found.status == "DELETED" {
        return Err(Refusal::AlreadyDeleted.into());
    }
    if found.merged_into.is_some() {
        return Err(Refusal::Merged.into());
    }
    if found.admin {
        return Err(Refusal::Admin.into()); // DL-4
    }
    let typed = request.confirm_name.map(domain::text::java_strip).map(|t| t.strip_prefix('@').unwrap_or(t));
    if typed.is_none_or(|t| t.to_lowercase() != found.handle.to_lowercase()) {
        return Err(Refusal::ConfirmationMismatch(found.handle).into());
    }
    let mut names = vec![found.handle.to_lowercase()];
    if !names.contains(&found.login.to_lowercase()) {
        names.push(found.login.to_lowercase());
    }
    for name in &names {
        sqlx::query!(
            "INSERT INTO identity.retired_handles (handle, user_id, until) VALUES ($1, $2, $3)
             ON CONFLICT (handle) DO UPDATE SET user_id = excluded.user_id, until = excluded.until",
            name,
            user,
            now + NAME_RESERVED
        )
        .execute(&mut *conn)
        .await?;
    }
    if let Some(fingerprint) = found.ft_id.and_then(fingerprint) {
        // U-205 A, U-206 A
        sqlx::query!(
            "INSERT INTO identity.erased_accounts (fingerprint, handle, was_disabled, erased_at, until)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (fingerprint) DO UPDATE SET handle = excluded.handle, was_disabled = excluded.was_disabled,
                 erased_at = excluded.erased_at, until = excluded.until",
            fingerprint,
            found.handle.to_lowercase(),
            found.status == "DISABLED",
            now,
            now + FINGERPRINT_KEPT
        )
        .execute(&mut *conn)
        .await?;
    }
    clear(conn, user, now).await?;
    crate::revocation::revoke_all(redis, conn, user).await.map_err(Error::Sessions)?;
    let event = AccountDeleted { user_id: user, by: admin, at: now };
    outbox::append(conn, Target::Rust, ACCOUNT_DELETED, &serde_json::json!(event)).await?;
    Ok(Deleted { user, reason: reason.to_owned(), ticket_number })
}

/// The row becomes the placeholder, and identity's own records about the person go (2FA, reset links, tokens, blocks,
/// apps they made with every authorization and consent given to them, and the ones they gave), with their push
/// subscriptions and calendar feed link; their profile picture's and banner's files go back to the orphan sweep, which
/// deletes them.
async fn clear(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    let placeholder_name = format!("deleted-{}", user.simple());
    sqlx::query!(
        "UPDATE identity.users SET status = 'DELETED', deleted_at = $1, login = $2, handle = $2, handle_auto = false,
             handle_changed_at = NULL, display_name = $3, email = NULL, bio = NULL, password_hash = NULL,
             ft_id = NULL, ft_login = NULL, expected_ft_login = NULL, ft_login_override = NULL, show_ft_login = false,
             ft_avatar_url = NULL, ft_avatar_removed_url = NULL, ft_pool_year = NULL, ft_pool_month = NULL,
             ft_alumni = false, ft_staff = false, ft_active = NULL, local_label = DEFAULT, label_override = NULL,
             avatar_url = NULL, avatar_source = NULL, avatar_media_id = NULL, avatar_upload_url = NULL,
             ft_campus_id = NULL, last_login_at = NULL,
             welcome_pending = false, password_must_change = false, updated_at = $1, version = version + 1
         WHERE id = $4",
        now,
        placeholder_name,
        PLACEHOLDER,
        user
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!("DELETE FROM identity.two_factor_recovery_codes WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM identity.two_factor WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM identity.two_factor_lockouts WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM identity.password_resets WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM identity.personal_access_tokens WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM identity.blocks WHERE blocker_id = $1 OR blocked_id = $1", user)
        .execute(&mut *conn)
        .await?;
    // Their apps' authorizations and consents follow the registered client (ON DELETE CASCADE).
    sqlx::query!(
        "DELETE FROM public.oauth2_registered_client WHERE id IN (SELECT id FROM identity.oauth_apps WHERE owner_id = $1)",
        user
    )
    .execute(&mut *conn)
    .await?;
    let principal = user.to_string();
    sqlx::query!("DELETE FROM public.oauth2_authorization_consent WHERE principal_name = $1", principal)
        .execute(&mut *conn)
        .await?;
    sqlx::query!("DELETE FROM public.oauth2_authorization WHERE principal_name = $1", principal)
        .execute(&mut *conn)
        .await?;
    // The code review (privacy): every push subscription, bound to a session or not, and the calendar feed's link.
    sqlx::query!("DELETE FROM notification.push_subscriptions WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM calendar.feed_tokens WHERE user_id = $1", user).execute(&mut *conn).await?;
    // The code review (privacy): the pictures stay public while ATTACHED; READY hands them to the sweep.
    sqlx::query!(
        "UPDATE media.media_objects SET status = 'READY', attached_at = NULL, version = version + 1
         WHERE owner_id = $1 AND purpose IN ('PROFILE_PICTURE', 'PROFILE_BANNER') AND status = 'ATTACHED'",
        user
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// U-205 A: a deleted person's 42 fingerprint goes after a year, and the names U-95 A reserved once they're free
/// (Java's hourly `forgetExpired`).
///
/// # Errors
/// The database's.
pub async fn forget_expired(conn: &mut PgConnection, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM identity.erased_accounts WHERE until < $1", now).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM identity.retired_handles WHERE until < $1", now).execute(&mut *conn).await?;
    Ok(())
}

/// [`forget_expired`] every hour, as Java's schedule, until `stopped`.
pub async fn forget_expired_periodically(pool: platform::db::PgPool, stopped: impl std::future::Future<Output = ()>) {
    tokio::pin!(stopped);
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(3600));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            () = &mut stopped => return,
            _ = tick.tick() => {
                let done = match pool.acquire().await {
                    Ok(mut conn) => forget_expired(&mut conn, OffsetDateTime::now_utc()).await,
                    Err(e) => Err(e),
                };
                if let Err(e) = done {
                    tracing::warn!(error = %e, "couldn't forget expired erasures and reserved names; next hour");
                }
            }
        }
    }
}

/// The fingerprint's key, from `APP_TWO_FACTOR_KEY` (Java's `ErasureFingerprint`); none without one.
static FINGERPRINT_KEY: OnceLock<Option<hmac::Key>> = OnceLock::new();
/// The fingerprint key's HKDF info (Java's `ErasureFingerprint.INFO`).
const INFO: &[u8] = b"clubroom erasure fingerprint v1";

/// Derives the fingerprint key from the second factor's key (base64), once; [`crate::two_factor::configure`] calls
/// it. A key that isn't base64 is the second factor's error to report, so it's simply no key here.
pub fn configure(two_factor_key: Option<&str>) {
    let key = two_factor_key.map(str::trim).filter(|k| !k.is_empty()).and_then(|k| STANDARD.decode(k).ok());
    let _ = FINGERPRINT_KEY.set(key.map(|ikm| derive(&ikm)));
}

/// RFC 5869 with an empty salt, one block (Java's `hkdf`): 32 bytes, as an HMAC key.
fn derive(ikm: &[u8]) -> hmac::Key {
    let prk = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &[0u8; 32]), ikm);
    let mut block = INFO.to_vec();
    block.push(1);
    let okm = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, prk.as_ref()), &block);
    hmac::Key::new(hmac::HMAC_SHA256, okm.as_ref())
}

fn fingerprint_with(key: &hmac::Key, ft_id: i64) -> String {
    hmac::sign(key, format!("42:{ft_id}").as_bytes()).as_ref().iter().fold(String::new(), |mut hex, b| {
        use std::fmt::Write as _;
        let _ = write!(hex, "{b:02x}");
        hex
    })
}

/// A 42 account's one-way fingerprint, in hex (never the 42 id); None without a key.
#[must_use]
pub fn fingerprint(ft_id: i64) -> Option<String> {
    FINGERPRINT_KEY.get().and_then(Option::as_ref).map(|key| fingerprint_with(key, ft_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same fingerprint as Java's: HKDF-SHA256 (empty salt) of the key, then HMAC-SHA256 of "42:<id>". The value
    /// is Python's `hmac` on the same inputs, so a stored fingerprint keeps matching once Rust writes them.
    #[test]
    fn a_help_request_number_is_a_positive_whole_number() {
        use serde_json::json;
        assert_eq!(ticket_number(None), Ok(None));
        assert_eq!(ticket_number(Some(&json!(null))), Ok(None));
        assert_eq!(ticket_number(Some(&json!(142))), Ok(Some(142)));
        assert_eq!(ticket_number(Some(&json!("142"))), Ok(Some(142)));
        assert_eq!(ticket_number(Some(&json!("T-142"))), Ok(Some(142)));
        assert_eq!(ticket_number(Some(&json!(" t-142 "))), Ok(Some(142)));
        for bad in [
            json!(0),
            json!(-3),
            json!(1.5),
            json!("x"),
            json!(true),
            json!([142]),
            json!("T-"),
            json!("#142"),
            json!("T-0"),
        ] {
            assert_eq!(ticket_number(Some(&bad)), Err(Refusal::TicketNumberInvalid), "{bad}");
        }
    }

    #[test]
    fn a_fingerprint_is_javas() {
        let key = derive(&[7u8; 32]);
        assert_eq!(fingerprint_with(&key, 123_456), EXPECTED);
    }

    const EXPECTED: &str = "1f02e2af9146dba1965314d424de2702dca47cd5a01403bd2bfa3ad99b3b9810";
}
