//! #1806 (C4; Java's `AdminSetupService`, #1338 FR-E1 step 1): the first admin on a fresh install chooses their name,
//! an email for security alerts and their own password, in one step, before two-factor login. The email gets a link to
//! confirm it ([`crate::email_confirmation`]); confirming isn't needed to go on.

use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::email_confirmation;
use crate::secrets;

const MAX_NAME: usize = 100;
const MAX_EMAIL: usize = 320;
/// Java's `LocalAccountService.MIN_PASSWORD` (UTF-16 units) and `MAX_PASSWORD_BYTES`.
const MIN_PASSWORD: usize = 10;
const MAX_PASSWORD_BYTES: usize = secrets::BCRYPT_MAX_BYTES;

/// One field's problem, with its own code (Java's `FieldsInvalidException.FieldError`, #1338: the page shows it at the
/// field).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CodedField {
    pub field: &'static str,
    pub code: &'static str,
    pub message: String,
}

/// Why the step wasn't saved.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// 404 `USER_NOT_FOUND`.
    #[error("no such person")]
    UserNotFound,
    /// 409 `SETUP_DONE`: this step is done (or was never theirs).
    #[error("the step is done")]
    Done,
    /// 400 `VALIDATION_FAILED`, each field with its code.
    #[error("fields: {0:?}")]
    Fields(Vec<CodedField>),
    #[error("the confirm link: {0}")]
    Link(#[from] email_confirmation::Error),
    #[error("the database: {0}")]
    Db(#[from] sqlx::Error),
}

/// What the step saved: whether the confirm link's mail goes out on this install, and the login (the audit line's
/// label).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Saved {
    pub email_sent: bool,
    pub login: String,
}

/// Java's `\s` (no `UNICODE_CHARACTER_CLASS`): space, tab, newline, vertical tab, form feed, carriage return.
fn java_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r')
}

/// Java's `^[^\s@]+@[^\s@]+\.[^\s@]+$`: something, @, something, a dot, something, no @ or whitespace anywhere.
#[must_use]
pub fn email_shaped(address: &str) -> bool {
    if address.chars().any(java_space) {
        return false;
    }
    let Some((local, domain)) = address.split_once('@') else { return false };
    if local.is_empty() || domain.contains('@') {
        return false;
    }
    let last = domain.len().saturating_sub(1);
    domain.char_indices().any(|(i, c)| c == '.' && i > 0 && i < last)
}

/// Saves the name, the email and their own password at once, then sends the confirm link; the step moves on to
/// two-factor login, or (#1841) the setup ends when their second factor is already on. In the caller's transaction (the audit line is the caller's).
///
/// # Errors
/// `USER_NOT_FOUND`, `SETUP_DONE`, the fields' (`NAME_BLANK`, `NAME_TOO_LONG`, `EMAIL_INVALID`, `PASSWORD_TOO_SHORT`,
/// `PASSWORD_TOO_LONG`), the link's; the database's.
pub async fn save_account(
    conn: &mut PgConnection,
    user: Uuid,
    display_name: Option<&str>,
    email: Option<&str>,
    new_password: Option<&str>,
    now: OffsetDateTime,
) -> Result<Saved, Error> {
    let found = sqlx::query!("SELECT login, email, admin_setup FROM identity.users WHERE id = $1 FOR UPDATE", user)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(Error::UserNotFound)?;
    if found.admin_setup.as_deref() != Some("ACCOUNT") {
        return Err(Error::Done);
    }
    let name = domain::text::java_strip(display_name.unwrap_or_default());
    let address = domain::text::java_strip(email.unwrap_or_default());
    let mut errors = Vec::new();
    if name.is_empty() {
        errors.push(CodedField { field: "displayName", code: "NAME_BLANK", message: "Enter your name.".to_owned() });
    } else if domain::text::java_len(name) > MAX_NAME {
        errors.push(CodedField {
            field: "displayName",
            code: "NAME_TOO_LONG",
            message: format!("Use {MAX_NAME} characters or fewer."),
        });
    }
    if domain::text::java_len(address) > MAX_EMAIL || !email_shaped(address) {
        errors.push(CodedField {
            field: "email",
            code: "EMAIL_INVALID",
            message: "Enter an email address, like ana@example.com.".to_owned(),
        });
    }
    let password = new_password.unwrap_or_default();
    if new_password.is_none() || domain::text::java_len(password) < MIN_PASSWORD {
        errors.push(CodedField {
            field: "newPassword",
            code: "PASSWORD_TOO_SHORT",
            message: format!("Passwords need at least {MIN_PASSWORD} characters."),
        });
    } else if password.len() > MAX_PASSWORD_BYTES {
        errors.push(CodedField {
            field: "newPassword",
            code: "PASSWORD_TOO_LONG",
            message: format!(
                "Passwords can be at most {MAX_PASSWORD_BYTES} bytes: about 72 letters, fewer with accents or emoji."
            ),
        });
    }
    if !errors.is_empty() {
        return Err(Error::Fields(errors));
    }
    let hash = secrets::hash_password(password).map_err(|_| {
        Error::Fields(vec![CodedField {
            field: "newPassword",
            code: "PASSWORD_TOO_LONG",
            message: format!(
                "Passwords can be at most {MAX_PASSWORD_BYTES} bytes: about 72 letters, fewer with accents or emoji."
            ),
        }])
    })?;
    // Java's User::finishAccountStep: a new address (compared without case) starts unconfirmed
    let changed = found.email.as_deref().is_none_or(|old| old.to_lowercase() != address.to_lowercase());
    sqlx::query!(
        "UPDATE identity.users SET display_name = $2,
                email = CASE WHEN $4 THEN $3 ELSE email END,
                email_confirmed_at = CASE WHEN $4 THEN NULL ELSE email_confirmed_at END,
                password_hash = $5, password_must_change = false, updated_at = $6, version = version + 1,
                -- #1841: a second factor already on ends the setup here; else it's the next step
                admin_setup = CASE WHEN EXISTS (SELECT 1 FROM identity.two_factor
                                                 WHERE user_id = $1 AND confirmed_at IS NOT NULL)
                                   THEN NULL ELSE 'TWO_FACTOR' END
          WHERE id = $1",
        user,
        name,
        address,
        changed,
        hash,
        now
    )
    .execute(&mut *conn)
    .await?;
    let email_sent = email_confirmation::send(conn, user, address, now).await?;
    Ok(Saved { email_sent, login: found.login })
}

#[cfg(test)]
mod tests {
    use super::email_shaped;

    #[test]
    fn an_email_is_shaped_as_java_s_pattern_says() {
        for ok in ["a@b.c", "ana@student.42lisboa.com", "x@y.z.w", "a.b@c.d"] {
            assert!(email_shaped(ok), "{ok}");
        }
        for bad in ["", "a@b", "a@.c", "a@b.", "@b.c", "a b@c.d", "a@b@c.d", "a@b.c\t", "ab.c"] {
            assert!(!email_shaped(bad), "{bad:?}");
        }
    }
}
