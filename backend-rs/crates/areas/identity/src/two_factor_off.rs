//! The `TWO_FACTOR_RESET` notice (#1338's reset on the server, #597 B1a's by an admin): one builder for both, in the
//! design lead's words, so the two can't drift. The moment is Lisbon's, as the other notices write it
//! ("14 Dec at 14:05 (Lisbon time)").

use time::OffsetDateTime;

/// Who turned it off.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum By {
    /// The break-glass command on the server (`admin reset-two-factor`).
    Server,
    /// A Clubroom admin, from Admin › People.
    Admin,
}

/// The notice's title.
pub const TITLE: &str = "Two-factor login was turned off on your account";

/// Where it sends them: Settings › Account and security.
pub const LINK: &str = "/settings/security";

/// The notice's body.
#[must_use]
pub fn body(by: By, at: OffsetDateTime) -> String {
    let who = match by {
        By::Server => "It was turned off from the server",
        By::Admin => "A Clubroom admin turned it off",
    };
    format!(
        "{who} on {} (Lisbon time), after a request about a lost phone. If this wasn't you, change your password and \
         tell us. Turn it on again in Settings › Account and security.",
        when(at)
    )
}

/// "14 Dec at 14:05", in Lisbon (Java's `when`, `d MMM 'at' HH:mm`).
fn when(at: OffsetDateTime) -> String {
    jiff::tz::TimeZone::get("Europe/Lisbon")
        .ok()
        .and_then(|zone| jiff::Timestamp::from_second(at.unix_timestamp()).ok().map(|t| t.to_zoned(zone)))
        .map_or_else(String::new, |z| z.strftime("%-d %b at %H:%M").to_string())
}

#[cfg(test)]
mod tests {
    use time::macros::datetime;

    use super::{By, TITLE, body};

    #[test]
    fn the_words_are_the_design_leads() {
        let at = datetime!(2026-12-14 14:05 UTC); // Lisbon is on UTC in December
        assert_eq!(TITLE, "Two-factor login was turned off on your account");
        assert_eq!(
            body(By::Server, at),
            "It was turned off from the server on 14 Dec at 14:05 (Lisbon time), after a request about a lost phone. \
             If this wasn't you, change your password and tell us. Turn it on again in Settings › Account and security."
        );
        assert_eq!(
            body(By::Admin, at),
            "A Clubroom admin turned it off on 14 Dec at 14:05 (Lisbon time), after a request about a lost phone. If \
             this wasn't you, change your password and tell us. Turn it on again in Settings › Account and security."
        );
    }

    #[test]
    fn summer_time_shows_lisbons_hour() {
        assert!(body(By::Server, datetime!(2026-07-01 13:05 UTC)).contains(" on 1 Jul at 14:05 (Lisbon time)"));
    }
}
