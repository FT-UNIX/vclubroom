//! The notices identity's own routes send (#597 B1), in the words of Java's `IdentityNotificationListener`. They go
//! through the outbox as `notify.requested` rows in the change's own transaction (Java sends them after its commit, in
//! a transaction of their own: here a notice never goes for a change that rolled back, nor goes missing for one that
//! didn't).
//!
//! Dates as Java writes these notices today, in Lisbon's time: `day` "13 Dec 2026", `when` "13 Dec at 14:05", with
//! " (Lisbon time)" after a `when`.

use platform::outbox::{self, Target};
use serde_json::{Value, json};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::names::NOTIFY_REQUESTED;

/// Java's `zoneNote` for the display zone it runs with (`app.calendar.display-zone`, Lisbon).
pub const ZONE_NOTE: &str = " (Lisbon time)";

fn lisbon(at: OffsetDateTime) -> Option<jiff::Zoned> {
    let zone = jiff::tz::TimeZone::get("Europe/Lisbon").ok()?;
    jiff::Timestamp::from_second(at.unix_timestamp()).ok().map(|t| t.to_zoned(zone))
}

/// Java's `day`: "13 Dec 2026" (`d MMM yyyy`; three-letter months, "Sep").
#[must_use]
pub fn day(at: OffsetDateTime) -> String {
    lisbon(at).map_or_else(String::new, |z| z.strftime("%-d %b %Y").to_string())
}

/// Java's `when`: "13 Dec at 14:05" (`d MMM 'at' HH:mm`).
#[must_use]
pub fn when(at: OffsetDateTime) -> String {
    lisbon(at).map_or_else(String::new, |z| z.strftime("%-d %b at %H:%M").to_string())
}

/// The club day of `at` (Java's `at.atZone(Lisbon).minusHours(4).toLocalDate()`: a day runs to 04:00 Lisbon time), as
/// once-a-day notices key on it: "2026-12-14".
#[must_use]
pub fn club_day(at: OffsetDateTime) -> String {
    lisbon(at - time::Duration::hours(4)).map_or_else(String::new, |z| z.date().to_string())
}

/// Milliseconds since the epoch, as Java's dedup keys write an `Instant`.
#[must_use]
pub fn millis(at: OffsetDateTime) -> i128 {
    at.unix_timestamp_nanos() / 1_000_000
}

/// One notice to some people.
pub struct Notice<'a> {
    pub kind: &'a str,
    pub title: String,
    pub body: String,
    pub link: String,
    pub data: Value,
    pub dedup_key: String,
}

/// Asks notify for `notice`, to `recipients`.
///
/// # Errors
/// The database's.
pub async fn send(conn: &mut PgConnection, notice: Notice<'_>, recipients: &[Uuid]) -> Result<(), sqlx::Error> {
    if recipients.is_empty() {
        return Ok(());
    }
    let request = json!({
        "draft": {
            "type": notice.kind, "title": notice.title, "body": notice.body, "link": notice.link,
            "data": notice.data, "dedupKey": notice.dedup_key,
        },
        "recipients": recipients,
        "actorId": Value::Null,
        "throughBusy": false,
    });
    outbox::append(conn, Target::Rust, NOTIFY_REQUESTED, &request).await.map(|_| ())
}

/// Java's `IdentityConfirmation.tell` and the `SecurityActionTaken` notice: something only the person should have
/// done, with how to undo it if they didn't. `name` is the token's for `TOKEN_CREATED`.
///
/// # Errors
/// The database's.
pub async fn security_action(
    conn: &mut PgConnection,
    user: Uuid,
    action: &str,
    name: Option<&str>,
    at: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let has_password =
        sqlx::query_scalar!(r#"SELECT password_hash IS NOT NULL AS "has!" FROM identity.users WHERE id = $1"#, user)
            .fetch_optional(&mut *conn)
            .await?
            .unwrap_or(false);
    let name = name.unwrap_or("null");
    let (title, undo, link) = match action {
        "TOKEN_CREATED" => (
            format!("New token “{name}” created"),
            format!(
                "delete the token “{name}” in Settings › Developer › Tokens, then log out other devices and change "
            ),
            "/settings/developer#tokens",
        ),
        "OTHER_DEVICES_LOGGED_OUT" => (
            "Your other devices were logged out".to_owned(),
            "go to Settings › Account and security, log out other devices, then change ".to_owned(),
            "/settings/security",
        ),
        "CALENDAR_FEED_RESET" => (
            "A new calendar feed link was made".to_owned(),
            "reset your calendar link in Settings › Calendar, then log out other devices and change ".to_owned(),
            "/settings/calendar",
        ),
        _ => (
            "Your account's security settings changed".to_owned(),
            "go to Settings › Account and security, log out other devices, then change ".to_owned(),
            "/settings/security",
        ),
    };
    let body = format!(
        "This happened on {}{ZONE_NOTE}. If this was you, nothing to do. If it wasn't you, {undo}{}",
        when(at),
        if has_password { "your password." } else { "your 42 password on the intra." }
    );
    let notice = Notice {
        kind: "SIGN_IN_METHOD_CHANGED",
        title,
        body,
        link: link.to_owned(),
        data: json!({ "change": action }),
        dedup_key: format!("SECURITY_ACTION:{user}:{action}:{}", millis(at)),
    };
    send(conn, notice, &[user]).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::datetime;

    #[test]
    fn java_s_dates_in_lisbon() {
        assert_eq!(when(datetime!(2026-12-13 14:05 UTC)), "13 Dec at 14:05");
        assert_eq!(day(datetime!(2026-12-13 14:05 UTC)), "13 Dec 2026");
        // summer time: 13:05 UTC is 14:05 in Lisbon; September is "Sep"
        assert_eq!(when(datetime!(2027-09-01 13:05 UTC)), "1 Sep at 14:05");
        assert_eq!(millis(datetime!(1970-01-01 00:00:01.5 UTC)), 1500);
    }
}
