//! The wire: Java's field names and shapes (ARCHITECTURE.md §9). Nulls are written out (W11); a missing or null
//! boolean reads as false (W10).

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::presence::{Around, Seen};
use crate::status::{Status, Wanted};

/// My status, as I see it (Java's `MyStatus`). `duration` is only ever sent, never stored: always null here.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyStatus {
    mode: &'static str,
    text: Option<String>,
    emoji: Option<String>,
    #[serde(with = "platform::instant::option")]
    expires_at: Option<OffsetDateTime>,
    #[serde(with = "platform::instant::option")]
    busy_until: Option<OffsetDateTime>,
    duration: Option<String>,
}

impl From<&Status> for MyStatus {
    fn from(s: &Status) -> Self {
        Self {
            mode: s.mode.as_str(),
            text: s.text.clone(),
            emoji: s.emoji.clone(),
            expires_at: s.expires_at,
            busy_until: s.busy_until,
            duration: None,
        }
    }
}

/// A status as sent: Java's `MyStatus` read back. Unknown fields are ignored, as Jackson does here.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusIn {
    mode: Option<String>,
    text: Option<String>,
    emoji: Option<String>,
    #[serde(default, with = "platform::instant::option")]
    expires_at: Option<OffsetDateTime>,
    #[serde(default, with = "platform::instant::option")]
    busy_until: Option<OffsetDateTime>,
    duration: Option<String>,
}

impl From<StatusIn> for Wanted {
    fn from(s: StatusIn) -> Self {
        Self {
            mode: s.mode,
            text: s.text,
            emoji: s.emoji,
            expires_at: s.expires_at,
            busy_until: s.busy_until,
            duration: s.duration,
        }
    }
}

/// The app's heartbeat.
#[derive(Debug, Default, Deserialize)]
pub struct Heartbeat {
    pub active: Option<bool>,
}

/// "Show when I'm typing", sent.
#[derive(Debug, Default, Deserialize)]
pub struct TypingIn {
    pub show: Option<bool>,
}

/// "Show when I'm typing", answered.
#[derive(Debug, Serialize)]
pub struct Typing {
    pub show: bool,
}

/// "Show my status" (#1110), answered.
#[derive(Debug, Serialize)]
pub struct Shown {
    pub show: bool,
}

/// Someone's presence as I see it (Java's `PresenceView`).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceView {
    user_id: Uuid,
    state: &'static str,
    text: Option<String>,
    emoji: Option<String>,
    #[serde(with = "platform::instant::option")]
    expires_at: Option<OffsetDateTime>,
    /// #1190 (FC-10): "Busy until {when}" and the DM composer's line; BUSY only, null until turned off.
    #[serde(with = "platform::instant::option")]
    busy_until: Option<OffsetDateTime>,
}

impl From<Seen> for PresenceView {
    fn from(s: Seen) -> Self {
        Self {
            user_id: s.user_id,
            state: s.state.as_str(),
            text: s.text,
            emoji: s.emoji,
            expires_at: s.expires_at,
            busy_until: s.busy_until,
        }
    }
}

/// Someone around now (Java's `ActivePerson`).
#[derive(Debug, Serialize)]
pub struct ActivePerson {
    person: identity::UserSummary,
    presence: PresenceView,
}

impl From<Around> for ActivePerson {
    fn from(a: Around) -> Self {
        Self { person: a.person, presence: a.presence.into() }
    }
}

/// `?size=` of a link icon: 32 unless said.
#[derive(Debug, Deserialize)]
pub struct IconSize {
    pub size: Option<i32>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::status::Mode;
    use serde_json::json;
    use time::macros::datetime;

    #[test]
    fn my_status_writes_every_field_as_java_does() {
        let busy = Status {
            mode: Mode::Busy,
            text: Some("Exams".into()),
            emoji: None,
            expires_at: None,
            busy_until: Some(datetime!(2026-12-01 04:00 UTC)),
        };
        assert_eq!(
            serde_json::to_value(MyStatus::from(&busy)).unwrap(),
            json!({"mode": "BUSY", "text": "Exams", "emoji": null, "expiresAt": null,
                   "busyUntil": "2026-12-01T04:00:00Z", "duration": null})
        );
    }

    #[test]
    fn a_status_reads_with_any_field_missing_or_extra() {
        let s: StatusIn = serde_json::from_value(json!({"mode": "BUSY", "busyUntil": "2026-12-01T05:00:00+01:00",
                                                         "expiresAt": null, "whatever": 1}))
        .unwrap();
        let wanted = Wanted::from(s);
        assert_eq!(wanted.busy_until, Some(datetime!(2026-12-01 04:00 UTC)));
        assert_eq!((wanted.mode.as_deref(), wanted.text, wanted.expires_at), (Some("BUSY"), None, None));
        assert!(serde_json::from_value::<StatusIn>(json!({"busyUntil": "soon"})).is_err());
    }
}
