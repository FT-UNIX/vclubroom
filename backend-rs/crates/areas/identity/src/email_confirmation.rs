//! #1806 (C4; Java's `EmailConfirmationService`, #1338 AE-1, AE-2): confirming an email address by a link. Links work
//! once, for 24 hours, and only the newest one; a new link needs a minute since the last, and there are at most 5 a
//! day per account and 3 per address. An address that's another account's (confirmed) is never refused: its owner is
//! emailed instead, and the answer is the same as for a link sent, so nobody can find out who has an account.
//!
//! The link's page asks first (#1338's security fix, the owner's A shape): [`preview`] never uses a link, only
//! [`confirm`] (its button) does.

use domain::problem::Problem;
use serde::Serialize;
use serde_json::json;
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::notices::{self, Notice};
use crate::secrets::token_hash;
use crate::sessions;

/// How long a link works.
pub const VALID: Duration = Duration::hours(24);
const RESEND_AFTER: Duration = Duration::seconds(60);
const PER_ACCOUNT_A_DAY: usize = 5;
const PER_ADDRESS_A_DAY: i64 = 3;

/// Why nothing happened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// 429 `EMAIL_CONFIRMATION_TOO_SOON`, with the seconds to wait.
    TooSoon(i64),
    /// 429 `EMAIL_CONFIRMATION_LIMIT`, a day.
    Limit,
    /// 404 `EMAIL_MISSING`: nothing to send a link to.
    EmailMissing,
    /// 404 `USER_NOT_FOUND`.
    UserNotFound,
    /// 404 `EMAIL_CONFIRMATION_NOT_FOUND`: unknown, or confirmed by someone else meanwhile.
    NotFound,
    /// 410 `EMAIL_CONFIRMATION_USED`.
    Used,
    /// 410 `EMAIL_CONFIRMATION_REPLACED`.
    Replaced,
    /// 410 `EMAIL_CONFIRMATION_EXPIRED`.
    Expired,
}

impl Refusal {
    /// Java's words.
    #[must_use]
    pub fn problem(&self) -> Problem {
        match self {
            Self::TooSoon(_) => {
                Problem::new(429, "EMAIL_CONFIRMATION_TOO_SOON", "Wait a minute before sending another link.")
            }
            Self::Limit => Problem::new(429, "EMAIL_CONFIRMATION_LIMIT", "Too many links today. Try again tomorrow."),
            Self::EmailMissing => Problem::new(404, "EMAIL_MISSING", "Add an email address first."),
            Self::UserNotFound => Problem::new(404, "USER_NOT_FOUND", "We couldn't find that person."),
            Self::NotFound => Problem::new(404, "EMAIL_CONFIRMATION_NOT_FOUND", "This link doesn't work."),
            Self::Used => Problem::new(410, "EMAIL_CONFIRMATION_USED", "This link was already used."),
            Self::Replaced => {
                Problem::new(410, "EMAIL_CONFIRMATION_REPLACED", "A newer link was sent. Use the latest email.")
            }
            Self::Expired => Problem::new(410, "EMAIL_CONFIRMATION_EXPIRED", "This link has expired."),
        }
    }

    /// `Retry-After`'s seconds, for the 429s (Java's `TooManyTriesException`).
    #[must_use]
    pub fn retry_after(&self) -> Option<i64> {
        match self {
            Self::TooSoon(wait) => Some(*wait),
            Self::Limit => Some(Duration::days(1).whole_seconds()),
            _ => None,
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("refused: {0:?}")]
    Refused(Refusal),
    #[error("the database: {0}")]
    Db(#[from] sqlx::Error),
}

impl From<Refusal> for Error {
    fn from(r: Refusal) -> Self {
        Self::Refused(r)
    }
}

/// Whether this install sends mail at all (`MAIL_TRANSPORT`, as Java's `app.mail.transport`: `log` only prints it).
#[must_use]
pub fn mail_sends() -> bool {
    !std::env::var("MAIL_TRANSPORT").is_ok_and(|t| t.trim() == "log")
}

/// Sends a link to confirm `email` (already the account's address): the newest replaces the others. A taken address
/// gets a row too (used at once, so it never confirms; it counts toward the limits like any) and its owner is told.
/// Whether mail goes out on this install ([`mail_sends`]).
///
/// # Errors
/// `EMAIL_CONFIRMATION_TOO_SOON`, `EMAIL_CONFIRMATION_LIMIT`; the database's.
pub async fn send(conn: &mut PgConnection, user: Uuid, email: &str, now: OffsetDateTime) -> Result<bool, Error> {
    let address = domain::text::java_strip(email).to_owned();
    let mine: Vec<OffsetDateTime> = sqlx::query_scalar!(
        "SELECT created_at FROM identity.email_confirmations WHERE user_id = $1 AND created_at > $2
          ORDER BY created_at DESC",
        user,
        now - Duration::days(1)
    )
    .fetch_all(&mut *conn)
    .await?;
    if let Some(last) = mine.first().filter(|last| **last > now - RESEND_AFTER) {
        return Err(Refusal::TooSoon((*last + RESEND_AFTER - now).whole_seconds() + 1).into());
    }
    let for_address: i64 = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM identity.email_confirmations WHERE lower(email) = lower($1) AND created_at > $2"#,
        address,
        now - Duration::days(1)
    )
    .fetch_one(&mut *conn)
    .await?;
    if mine.len() >= PER_ACCOUNT_A_DAY || for_address >= PER_ADDRESS_A_DAY {
        return Err(Refusal::Limit.into());
    }
    let token = sessions::new_cookie();
    let expires = now + VALID;
    sqlx::query!(
        "UPDATE identity.email_confirmations SET replaced_at = $2 WHERE user_id = $1 AND used_at IS NULL AND replaced_at IS NULL",
        user,
        now
    )
    .execute(&mut *conn)
    .await?;
    let owner = others_with(conn, &address, user).await?;
    sqlx::query!(
        "INSERT INTO identity.email_confirmations (id, user_id, email, token_hash, created_at, expires_at, used_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
        Uuid::now_v7(),
        user,
        address,
        token_hash(&token),
        now,
        expires,
        owner.map(|_| now)
    )
    .execute(&mut *conn)
    .await?;
    let millis = notices::millis(expires);
    let notice = match owner {
        // AE-2: the owner hears of it, never who; the person sees "Check your inbox" all the same
        Some(owner) => (
            Notice {
                kind: "EMAIL_ADDRESS_IN_USE",
                title: "Someone tried to use your email address".to_owned(),
                body: "Someone tried to use this address for a Clubroom account, but it already belongs to one. If \
                       that was you, log in to that account, or ask an admin to merge them."
                    .to_owned(),
                link: "/login".to_owned(),
                data: json!({}),
                dedup_key: format!("EMAIL_ADDRESS_IN_USE:{owner}:{}", notices::millis(now)),
            },
            owner,
        ),
        None => (
            Notice {
                kind: "EMAIL_CONFIRMATION_LINK",
                title: "Confirm your email".to_owned(),
                body: format!(
                    "Open this link to confirm {address} for your Clubroom account. It works once, for 24 hours. If \
                     you didn't ask for this, ignore this email: nothing changes."
                ),
                link: format!("/confirm-email?token={token}"),
                data: json!({}),
                dedup_key: format!("EMAIL_CONFIRMATION_LINK:{user}:{millis}"),
            },
            user,
        ),
    };
    notices::send(conn, notice.0, &[notice.1]).await?;
    Ok(mail_sends())
}

/// Another account whose confirmed address this is (compared without case).
async fn others_with(conn: &mut PgConnection, email: &str, me: Uuid) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT id FROM identity.users WHERE lower(email) = lower($1) AND id <> $2 AND email_confirmed_at IS NOT NULL
          ORDER BY id LIMIT 1",
        email,
        me
    )
    .fetch_optional(conn)
    .await
}

/// Sends a link to my own address again.
///
/// # Errors
/// `USER_NOT_FOUND`, `EMAIL_MISSING`, and [`send`]'s.
pub async fn resend(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> Result<bool, Error> {
    let email: Option<String> = sqlx::query_scalar!("SELECT email FROM identity.users WHERE id = $1", user)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(Refusal::UserNotFound)?;
    let email = email.ok_or(Refusal::EmailMissing)?;
    send(conn, user, &email, now).await
}

/// What a link would confirm, for its page to ask first: the address, masked, and whose Clubroom name it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Preview {
    pub email: String,
    pub handle: String,
}

/// A link, as found.
struct Link {
    id: Uuid,
    user: Uuid,
    email: String,
    expires_at: OffsetDateTime,
    used_at: Option<OffsetDateTime>,
    replaced_at: Option<OffsetDateTime>,
}

/// The link behind `token`, checked as both the preview and the confirm answer.
async fn usable(conn: &mut PgConnection, token: Option<&str>, lock: bool, now: OffsetDateTime) -> Result<Link, Error> {
    let token = token.map(domain::text::java_strip).filter(|t| !t.is_empty()).ok_or(Refusal::NotFound)?;
    let hash = token_hash(token);
    let found = if lock {
        sqlx::query_as!(
            Link,
            r#"SELECT id, user_id AS "user", email, expires_at, used_at, replaced_at FROM identity.email_confirmations
                WHERE token_hash = $1 FOR UPDATE"#,
            hash
        )
        .fetch_optional(&mut *conn)
        .await?
    } else {
        sqlx::query_as!(
            Link,
            r#"SELECT id, user_id AS "user", email, expires_at, used_at, replaced_at FROM identity.email_confirmations
                WHERE token_hash = $1"#,
            hash
        )
        .fetch_optional(&mut *conn)
        .await?
    };
    let link = found.ok_or(Refusal::NotFound)?;
    if link.used_at.is_some() {
        return Err(Refusal::Used.into());
    }
    if link.replaced_at.is_some() {
        return Err(Refusal::Replaced.into());
    }
    if link.expires_at <= now {
        return Err(Refusal::Expired.into());
    }
    if others_with(conn, &link.email, link.user).await?.is_some() {
        return Err(Refusal::NotFound.into()); // confirmed by someone else meanwhile
    }
    Ok(link)
}

/// #1338 (comment 14026, the security finding): what a link would confirm, without using it, so the page confirms only
/// when the person presses Confirm (a mail scanner that opens the page uses nothing). The same answers as [`confirm`]
/// for a link that no longer works; never writes.
///
/// # Errors
/// 404 `EMAIL_CONFIRMATION_NOT_FOUND`, 410 `…_USED`, `…_REPLACED`, `…_EXPIRED`; the database's.
pub async fn preview(conn: &mut PgConnection, token: Option<&str>, now: OffsetDateTime) -> Result<Preview, Error> {
    let link = usable(conn, token, false, now).await?;
    let handle: String = sqlx::query_scalar!("SELECT handle FROM identity.users WHERE id = $1", link.user)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(Refusal::NotFound)?;
    Ok(Preview { email: masked(&link.email), handle })
}

/// Follows a link, once its button is pressed: the address it confirmed (only while it's still the account's).
///
/// # Errors
/// As [`preview`].
pub async fn confirm(conn: &mut PgConnection, token: Option<&str>, now: OffsetDateTime) -> Result<String, Error> {
    let link = usable(conn, token, true, now).await?;
    let exists: bool =
        sqlx::query_scalar!(r#"SELECT EXISTS (SELECT 1 FROM identity.users WHERE id = $1) AS "e!""#, link.user)
            .fetch_one(&mut *conn)
            .await?;
    if !exists {
        return Err(Refusal::NotFound.into());
    }
    sqlx::query!("UPDATE identity.email_confirmations SET used_at = $2 WHERE id = $1", link.id, now)
        .execute(&mut *conn)
        .await?;
    // Java's User::confirmEmail: only while the account's address is still this one
    sqlx::query!(
        "UPDATE identity.users SET email_confirmed_at = $3, version = version + 1 WHERE id = $1 AND lower(email) = lower($2)",
        link.user,
        link.email,
        now
    )
    .execute(&mut *conn)
    .await?;
    Ok(link.email)
}

/// Clubroom's email mask (account-emails.md, AE): the first letter, "•••", then the full domain,
/// "a•••@student.42lisboa.com"; an address without an @, only its first letter and the dots.
#[must_use]
pub fn masked(email: &str) -> String {
    let Some(first) = email.chars().next() else { return "•••".to_owned() };
    let domain = email.rfind('@').map_or("", |at| &email[at..]);
    format!("{first}•••{domain}")
}

#[cfg(test)]
mod tests {
    use super::masked;

    #[test]
    fn addresses_are_masked_as_java_masks_them() {
        assert_eq!(masked("ana@student.42lisboa.com"), "a•••@student.42lisboa.com");
        assert_eq!(masked("noat"), "n•••");
        assert_eq!(masked(""), "•••");
        assert_eq!(masked("😀x@ex.org"), "😀•••@ex.org");
        assert_eq!(masked("a@b@c.org"), "a•••@c.org", "the last @, as Java's lastIndexOf");
    }
}
