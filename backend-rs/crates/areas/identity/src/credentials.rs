//! What works without the password, and taking it away (#597 B1; Java's `CredentialRevocation`): personal tokens that
//! still work, apps a person allowed, their calendar feed link.

use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::names::micros;
use crate::notices::{self, Notice};

/// Why it all went (Java's `CredentialRevocation.Cause`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cause {
    Reset,
    Restored,
    LoginLink,
    Changed,
    AdminReset,
}

impl Cause {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Reset => "RESET",
            Self::Restored => "RESTORED",
            Self::LoginLink => "LOGIN_LINK",
            Self::Changed => "CHANGED",
            Self::AdminReset => "ADMIN_RESET",
        }
    }

    fn why(self) -> &'static str {
        match self {
            Self::Reset => "You reset your password",
            Self::Restored => "An admin restored your account",
            Self::AdminReset => "A Clubroom admin reset your password",
            Self::LoginLink => "You logged in with a one-time login link",
            Self::Changed => "You changed your password",
        }
    }
}

/// Java's `CredentialRevocation.Kept`: what still works without the password.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Kept {
    pub tokens: i64,
    pub apps: i64,
    pub calendar_link: bool,
}

impl Kept {
    #[must_use]
    pub fn any(self) -> bool {
        self.tokens > 0 || self.apps > 0 || self.calendar_link
    }
}

/// Working tokens (not revoked, not expired), allowed apps, a calendar link.
///
/// # Errors
/// The database's.
pub async fn kept(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> Result<Kept, sqlx::Error> {
    let row = sqlx::query!(
        r#"SELECT (SELECT count(*) FROM identity.personal_access_tokens
                    WHERE user_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $3)) AS "tokens!",
                  (SELECT count(*) FROM identity.oauth_consents WHERE principal_name = $2) AS "apps!",
                  EXISTS (SELECT 1 FROM calendar.feed_tokens WHERE user_id = $1) AS "calendar!""#,
        user,
        user.to_string(),
        now
    )
    .fetch_one(&mut *conn)
    .await?;
    Ok(Kept { tokens: row.tokens, apps: row.apps, calendar_link: row.calendar })
}

/// What went: working tokens, the apps that had access (their names), the calendar link.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Removed {
    pub tokens: i64,
    pub apps: Vec<String>,
    pub calendar_link: bool,
}

impl Removed {
    #[must_use]
    pub fn any(&self) -> bool {
        self.tokens > 0 || !self.apps.is_empty() || self.calendar_link
    }

    /// "2 personal tokens and Check App's access" (Java's `accessRemovedBody`'s list).
    #[must_use]
    pub fn items(&self) -> String {
        let mut parts = Vec::new();
        if self.tokens > 0 {
            parts.push(if self.tokens == 1 {
                "1 personal token".to_owned()
            } else {
                format!("{} personal tokens", self.tokens)
            });
        }
        match self.apps.as_slice() {
            [] => {}
            [one] => parts.push(format!("{one}'s access")),
            many => parts.push(format!("{} apps' access", many.len())),
        }
        if self.calendar_link {
            parts.push("your calendar link".to_owned());
        }
        and(&parts)
    }
}

/// Java's `revokeTokensAndApps`: every token revoked, every app's access and the calendar link gone; the person is
/// told (`ACCESS_REMOVED`) when anything went.
///
/// # Errors
/// The database's.
pub async fn revoke_tokens_and_apps(
    conn: &mut PgConnection,
    user: Uuid,
    cause: Cause,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let removed = revoke_quietly(conn, user, now).await?;
    if !removed.any() {
        return Ok(());
    }
    let notice = Notice {
        kind: "ACCESS_REMOVED",
        title: "We removed your tokens and app access".to_owned(),
        body: removed_body(cause, &removed),
        link: "/settings/developer#tokens".to_owned(),
        data: json!({ "cause": cause.as_str(), "calendarLinkRemoved": removed.calendar_link }),
        dedup_key: format!("ACCESS_REMOVED:{user}:{}", notices::millis(now)),
    };
    notices::send(conn, notice, &[user]).await
}

/// The same, telling nobody: for a caller whose own notice says what went (#1880: an admin's reset).
///
/// # Errors
/// The database's.
pub async fn revoke_quietly(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> Result<Removed, sqlx::Error> {
    let principal = user.to_string();
    let working = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM identity.personal_access_tokens
            WHERE user_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $2)"#,
        user,
        now
    )
    .fetch_one(&mut *conn)
    .await?;
    let apps: Vec<String> = sqlx::query_scalar!(
        r#"SELECT rc.client_name AS "client_name!" FROM identity.oauth_consents c
           JOIN identity.oauth_clients rc ON rc.id = c.registered_client_id
          WHERE c.principal_name = $1 ORDER BY rc.client_name"#,
        principal
    )
    .fetch_all(&mut *conn)
    .await?;
    sqlx::query!(
        "UPDATE identity.personal_access_tokens SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL",
        user,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!("DELETE FROM identity.oauth_consents WHERE principal_name = $1", principal)
        .execute(&mut *conn)
        .await?;
    sqlx::query!("DELETE FROM identity.oauth_authorizations WHERE principal_name = $1", principal)
        .execute(&mut *conn)
        .await?;
    let calendar = sqlx::query!("DELETE FROM calendar.feed_tokens WHERE user_id = $1", user)
        .execute(&mut *conn)
        .await?
        .rows_affected()
        > 0;
    Ok(Removed { tokens: working, apps, calendar_link: calendar })
}

/// "a", "a and b", "a, b and c".
pub(crate) fn and(parts: &[String]) -> String {
    match parts {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// Java's `accessRemovedBody`.
fn removed_body(cause: Cause, removed: &Removed) -> String {
    let (tokens, apps, calendar) = (removed.tokens, &removed.apps, removed.calendar_link);
    let mut body = format!("{}, so we removed {}.", cause.why(), removed.items());
    if tokens > 0 {
        body.push_str(" Make new tokens in Settings › Developer.");
    }
    if !apps.is_empty() {
        body.push_str(" Apps will ask you to allow them again the next time you use them.");
    }
    if calendar {
        body.push_str(" Get a new calendar link in Settings › Calendar.");
    }
    body.push_str(" If this wasn't you, change your password and tell us.");
    body
}

/// #1332's line under a password change: what still works, when anything does. "2 API tokens, 1 connected app and
/// your calendar link can still use your account. Check them in Settings › Developer, …".
#[must_use]
pub fn left_line(kept: Kept) -> String {
    let (mut what, mut place) = (Vec::new(), Vec::new());
    if kept.tokens > 0 {
        what.push(format!("{} API token{}", kept.tokens, if kept.tokens == 1 { "" } else { "s" }));
        place.push("Settings › Developer".to_owned());
    }
    if kept.apps > 0 {
        what.push(format!("{} connected app{}", kept.apps, if kept.apps == 1 { "" } else { "s" }));
        place.push("Settings › Connected apps".to_owned());
    }
    if kept.calendar_link {
        what.push("your calendar link".to_owned());
        place.push("Settings › Calendar".to_owned());
    }
    if what.is_empty() {
        return String::new();
    }
    let one = kept.tokens + kept.apps + i64::from(kept.calendar_link) == 1;
    let line = format!(
        "{} can still use your account. Check {} in {}.",
        and(&what),
        if one { "it" } else { "them" },
        and(&place)
    );
    let mut chars = line.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_removed_reads_as_java_s() {
        let apps = ["Notes".to_owned()];
        assert_eq!(
            removed_body(Cause::Changed, &Removed { tokens: 2, apps: apps.to_vec(), calendar_link: true }),
            "You changed your password, so we removed 2 personal tokens, Notes's access and your calendar link. Make \
             new tokens in Settings › Developer. Apps will ask you to allow them again the next time you use them. Get \
             a new calendar link in Settings › Calendar. If this wasn't you, change your password and tell us."
        );
        assert_eq!(
            removed_body(Cause::AdminReset, &Removed { tokens: 1, ..Removed::default() }),
            "A Clubroom admin reset your password, so we removed 1 personal token. Make new tokens in Settings › \
             Developer. If this wasn't you, change your password and tell us."
        );
    }

    #[test]
    fn the_removed_items_read_as_the_spec_s() {
        let two = Removed { tokens: 2, apps: vec!["Check App".to_owned()], calendar_link: false };
        assert_eq!(two.items(), "2 personal tokens and Check App's access");
        assert!(!Removed::default().any());
    }

    #[test]
    fn what_is_left_reads_as_1332_s() {
        assert_eq!(left_line(Kept::default()), "");
        assert_eq!(
            left_line(Kept { tokens: 0, apps: 0, calendar_link: true }),
            "Your calendar link can still use your account. Check it in Settings › Calendar."
        );
        assert_eq!(
            left_line(Kept { tokens: 2, apps: 1, calendar_link: true }),
            "2 API tokens, 1 connected app and your calendar link can still use your account. Check them in Settings › \
             Developer, Settings › Connected apps and Settings › Calendar."
        );
        assert_eq!(
            left_line(Kept { tokens: 1, apps: 0, calendar_link: false }),
            "1 API token can still use your account. Check it in Settings › Developer."
        );
    }
}
