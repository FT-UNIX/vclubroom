//! A ticket's kinds and states, as Java's enums name them in the database and on the wire. A row whose stored value
//! isn't one of these (a newer release's) is left out where it's read, as Java's `@SQLRestriction` does.

use serde::{Deserialize, Serialize};

/// What a ticket is about. Each is a `type/…` label in the tracker (deploy/forgejo/labels.txt).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TicketType {
    Bug,
    Suggestion,
    Question,
    /// A club or account problem: joining, ownership, a club to restore, logging in.
    Account,
    /// Content or behaviour that breaks the rules.
    Report,
    Accessibility,
    /// Access, correction or deletion of personal data.
    Privacy,
    /// E37-S06: from the sign-in page, without an account.
    CantLogIn,
    Other,
}

impl TicketType {
    pub const ALL: [Self; 9] = [
        Self::Bug,
        Self::Suggestion,
        Self::Question,
        Self::Account,
        Self::Report,
        Self::Accessibility,
        Self::Privacy,
        Self::CantLogIn,
        Self::Other,
    ];

    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Bug => "BUG",
            Self::Suggestion => "SUGGESTION",
            Self::Question => "QUESTION",
            Self::Account => "ACCOUNT",
            Self::Report => "REPORT",
            Self::Accessibility => "ACCESSIBILITY",
            Self::Privacy => "PRIVACY",
            Self::CantLogIn => "CANT_LOG_IN",
            Self::Other => "OTHER",
        }
    }

    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|t| t.name() == name)
    }

    /// The browser only matters for these; the others don't store it (data minimisation).
    #[must_use]
    pub const fn keeps_browser(self) -> bool {
        matches!(self, Self::Bug | Self::Accessibility)
    }
}

/// What the reporter sees. RECEIVED until the tracker issue exists; then the issue decides: open, a `status/…`
/// label, or closed (with a `resolution/…` label to say why).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Status {
    Received,
    Open,
    InProgress,
    WaitingOnReporter,
    Resolved,
    Declined,
    Duplicate,
}

impl Status {
    pub const ALL: [Self; 7] = [
        Self::Received,
        Self::Open,
        Self::InProgress,
        Self::WaitingOnReporter,
        Self::Resolved,
        Self::Declined,
        Self::Duplicate,
    ];

    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Received => "RECEIVED",
            Self::Open => "OPEN",
            Self::InProgress => "IN_PROGRESS",
            Self::WaitingOnReporter => "WAITING_ON_REPORTER",
            Self::Resolved => "RESOLVED",
            Self::Declined => "DECLINED",
            Self::Duplicate => "DUPLICATE",
        }
    }

    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|s| s.name() == name)
    }

    #[must_use]
    pub const fn closed(self) -> bool {
        matches!(self, Self::Resolved | Self::Declined | Self::Duplicate)
    }
}

/// Who wrote a message: the reporter (in the app) or the team (a `/reply` comment in the tracker).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Author {
    Reporter,
    Team,
}

impl Author {
    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "REPORTER" => Some(Self::Reporter),
            "TEAM" => Some(Self::Team),
            _ => None,
        }
    }
}

/// How far a piece of development work is, for the reporter (E18-S03).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum WorkState {
    Planned,
    InProgress,
    Done,
}

impl WorkState {
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Planned => "PLANNED",
            Self::InProgress => "IN_PROGRESS",
            Self::Done => "DONE",
        }
    }

    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        [Self::Planned, Self::InProgress, Self::Done].into_iter().find(|s| s.name() == name)
    }
}

/// How people refer to a ticket: "T-17". Not "#17", which the tracker would link to its own issue 17.
#[must_use]
pub fn reference(number: i64) -> String {
    format!("T-{number}")
}

/// The wait before the next try at sending something to the tracker, after `attempts` failures: 1, 2, 4… minutes,
/// at most an hour (Java's `Ticket.trackerFailed`).
#[must_use]
pub fn backoff(attempts: i32) -> time::Duration {
    let shift = (attempts - 1).clamp(0, 6);
    time::Duration::minutes((1_i64 << shift).min(60))
}

/// Now, to the microsecond PostgreSQL keeps, so what a route answers is what it reads back later.
#[must_use]
pub fn now() -> time::OffsetDateTime {
    let t = time::OffsetDateTime::now_utc();
    t.replace_nanosecond(t.nanosecond() / 1000 * 1000).unwrap_or(t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_round_trip_as_java_writes_them() {
        for t in TicketType::ALL {
            assert_eq!(TicketType::parse(t.name()), Some(t));
            assert_eq!(serde_json::to_value(t).unwrap(), t.name());
        }
        for s in Status::ALL {
            assert_eq!(Status::parse(s.name()), Some(s));
            assert_eq!(serde_json::to_value(s).unwrap(), s.name());
        }
        assert_eq!(TicketType::parse("SOMETHING_NEW"), None);
    }

    #[test]
    fn the_tracker_is_retried_ever_later_up_to_an_hour() {
        let minutes: Vec<i64> = (1..=9).map(|a| backoff(a).whole_minutes()).collect();
        assert_eq!(minutes, [1, 2, 4, 8, 16, 32, 60, 60, 60]);
    }
}
