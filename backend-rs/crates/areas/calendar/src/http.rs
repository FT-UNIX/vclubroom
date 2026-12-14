//! Calendar's wire types (ARCHITECTURE.md §9): Java's records field for field, and its bean validation in its words.

use domain::problem::{FieldError, Problem};
use domain::text::{java_len, java_strip};
use platform::http::ApiProblem;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

/// One event (Java's `EventView`): with its club, cover, the answers' counts and the viewer's own.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventView {
    pub id: Uuid,
    pub club_id: Uuid,
    pub club_slug: String,
    pub club_name: String,
    pub space_id: Uuid,
    pub era: i32,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    /// #1119: only for people going, the host and event managers; the others see `hasOnlineUrl`.
    pub online_url: Option<String>,
    /// Whether the event has a meeting link, shown or not (#1119: "Answer Going to see the link").
    pub has_online_url: bool,
    #[serde(with = "platform::instant")]
    pub starts_at: OffsetDateTime,
    #[serde(with = "platform::instant")]
    pub ends_at: OffsetDateTime,
    /// `SCHEDULED` or `CANCELLED`.
    pub status: String,
    pub cancel_reason: Option<String>,
    pub cover: Option<media::View>,
    pub can_manage: bool,
    pub going: i64,
    pub interested: i64,
    pub my_rsvp: Option<Answer>,
    pub can_rsvp: bool,
}

/// One event in a calendar (Java's `CalendarItem`): `start` and `end`, as `FullCalendar` reads them. `location` and
/// `online` (the event has an online link) are for the List view's second line (#739); the link stays on the event.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarItem {
    pub id: Uuid,
    pub title: String,
    #[serde(with = "platform::instant")]
    pub start: OffsetDateTime,
    #[serde(with = "platform::instant")]
    pub end: OffsetDateTime,
    pub club_id: Uuid,
    pub club_slug: String,
    pub club_name: String,
    pub location: Option<String>,
    pub online: bool,
    pub status: String,
    pub going: i64,
    pub interested: i64,
    pub my_rsvp: Option<Answer>,
}

/// Someone who answered (Java's `AttendeeView`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttendeeView {
    pub user: identity::UserSummary,
    pub status: Answer,
    #[serde(with = "platform::instant")]
    pub answered_at: OffsetDateTime,
}

/// My calendar feed (Java's `CalendarFeedResponse`): `url` only right after it's made (it's never stored),
/// `createdAt` when the current one was, null when there's none.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarFeed {
    pub url: Option<String>,
    #[serde(with = "platform::instant::option")]
    pub created_at: Option<OffsetDateTime>,
}

/// An answer to an event (Java's `RsvpStatus`), in Java's order: attendee lists sort by it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Answer {
    Going,
    Interested,
    NotGoing,
}

impl Answer {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Going => "GOING",
            Self::Interested => "INTERESTED",
            Self::NotGoing => "NOT_GOING",
        }
    }

    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "GOING" => Some(Self::Going),
            "INTERESTED" => Some(Self::Interested),
            "NOT_GOING" => Some(Self::NotGoing),
            _ => None,
        }
    }
}

/// `POST /api/clubs/{clubId}/events` (Java's `ScheduleEventRequest`).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewEvent {
    pub space_id: Option<Uuid>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub online_url: Option<String>,
    #[serde(with = "platform::instant::option")]
    pub starts_at: Option<OffsetDateTime>,
    #[serde(with = "platform::instant::option")]
    pub ends_at: Option<OffsetDateTime>,
    pub cover_media_id: Option<Uuid>,
}

/// `PATCH /api/events/{eventId}` (Java's `EditEventRequest`): the whole form again; the space and cover stay.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EventChange {
    pub title: Option<String>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub online_url: Option<String>,
    #[serde(with = "platform::instant::option")]
    pub starts_at: Option<OffsetDateTime>,
    #[serde(with = "platform::instant::option")]
    pub ends_at: Option<OffsetDateTime>,
}

/// `POST /api/events/{eventId}/cancel` (Java's `CancelEventRequest`): the reason is optional.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Cancellation {
    pub reason: Option<String>,
}

/// `PUT /api/events/{eventId}/rsvp` (Java's `RsvpRequest`).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AnswerRequest {
    pub status: Option<Answer>,
}

/// The calendars' range (`from`, `to`), and the campus calendar's `scope`.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct RangeParams {
    pub from: Option<String>,
    pub to: Option<String>,
    pub scope: Option<String>,
}

/// #1180: a "next events" lookup's start (`after`, default now), `limit` (1 to 10, default 3) and `scope`.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct NextParams {
    pub after: Option<String>,
    pub limit: Option<String>,
    pub scope: Option<String>,
}

/// The attendee list's `status` filter.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct AttendeeParams {
    pub status: Option<String>,
}

/// The fields of an event's form, validated: what both the new event and the change carry.
#[derive(Debug, Clone)]
pub struct Form {
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub online_url: Option<String>,
    pub starts_at: OffsetDateTime,
    pub ends_at: OffsetDateTime,
}

struct Check(Vec<FieldError>);

impl Check {
    fn fail(&mut self, field: &str, message: impl Into<String>) {
        self.0.push(FieldError { field: field.to_owned(), message: message.into() });
    }

    fn not_null<T>(&mut self, field: &str, value: Option<&T>) {
        if value.is_none() {
            self.fail(field, "must not be null");
        }
    }

    fn not_blank(&mut self, field: &str, value: Option<&str>) {
        if value.is_none_or(|v| java_strip(v).is_empty()) {
            self.fail(field, "must not be blank");
        }
    }

    fn size(&mut self, field: &str, value: Option<&str>, max: usize) {
        if value.is_some_and(|v| java_len(v) > max) {
            self.fail(field, format!("size must be between 0 and {max}"));
        }
    }

    fn url(&mut self, field: &str, value: Option<&str>) {
        if value.is_some_and(|v| !web_address_or_empty(v)) {
            self.fail(field, "must match \"^(https?://.+)?$\"");
        }
    }

    fn done(self) -> Result<(), ApiProblem> {
        if self.0.is_empty() { Ok(()) } else { Err(Problem::validation_failed(self.0).into()) }
    }
}

/// Java's `^(https?://.+)?$` as `Pattern.matches` takes it: empty, or `http://` or `https://` and at least one more
/// character, none of them a line terminator (`.` doesn't match those).
fn web_address_or_empty(v: &str) -> bool {
    let rest = v.strip_prefix("https://").or_else(|| v.strip_prefix("http://"));
    v.is_empty() || rest.is_some_and(|r| !r.is_empty() && !r.contains(['\n', '\r', '\u{85}', '\u{2028}', '\u{2029}']))
}

fn form_fields(
    check: &mut Check,
    title: Option<&str>,
    description: Option<&str>,
    location: Option<&str>,
    online_url: Option<&str>,
) {
    check.not_blank("title", title);
    check.size("title", title, 140);
    check.size("description", description, 5000);
    check.size("location", location, 200);
    check.size("onlineUrl", online_url, 500);
    check.url("onlineUrl", online_url);
}

impl NewEvent {
    /// Java's bean validation, in Java's words; then the space and the form.
    ///
    /// # Errors
    /// 400 `VALIDATION_FAILED`, listing each field.
    pub fn validate(self) -> Result<(Uuid, Form, Option<Uuid>), ApiProblem> {
        let mut check = Check(Vec::new());
        check.not_null("spaceId", self.space_id.as_ref());
        form_fields(
            &mut check,
            self.title.as_deref(),
            self.description.as_deref(),
            self.location.as_deref(),
            self.online_url.as_deref(),
        );
        check.not_null("startsAt", self.starts_at.as_ref());
        check.not_null("endsAt", self.ends_at.as_ref());
        check.done()?;
        let (Some(space), Some(title), Some(starts_at), Some(ends_at)) =
            (self.space_id, self.title, self.starts_at, self.ends_at)
        else {
            unreachable!("checked above")
        };
        let form = Form {
            title,
            description: self.description,
            location: self.location,
            online_url: self.online_url,
            starts_at,
            ends_at,
        };
        Ok((space, form, self.cover_media_id))
    }
}

impl EventChange {
    /// Java's bean validation, in Java's words.
    ///
    /// # Errors
    /// 400 `VALIDATION_FAILED`, listing each field.
    pub fn validate(self) -> Result<Form, ApiProblem> {
        let mut check = Check(Vec::new());
        form_fields(
            &mut check,
            self.title.as_deref(),
            self.description.as_deref(),
            self.location.as_deref(),
            self.online_url.as_deref(),
        );
        check.not_null("startsAt", self.starts_at.as_ref());
        check.not_null("endsAt", self.ends_at.as_ref());
        check.done()?;
        let (Some(title), Some(starts_at), Some(ends_at)) = (self.title, self.starts_at, self.ends_at) else {
            unreachable!("checked above")
        };
        Ok(Form {
            title,
            description: self.description,
            location: self.location,
            online_url: self.online_url,
            starts_at,
            ends_at,
        })
    }
}

impl Cancellation {
    /// # Errors
    /// 400 `VALIDATION_FAILED` for a reason over 500 characters.
    pub fn validate(self) -> Result<Option<String>, ApiProblem> {
        let mut check = Check(Vec::new());
        check.size("reason", self.reason.as_deref(), 500);
        check.done()?;
        Ok(self.reason)
    }
}

impl AnswerRequest {
    /// # Errors
    /// 400 `VALIDATION_FAILED` without a status.
    pub fn validate(self) -> Result<Answer, ApiProblem> {
        let mut check = Check(Vec::new());
        check.not_null("status", self.status.as_ref());
        check.done()?;
        Ok(self.status.unwrap_or(Answer::Going))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn errors(p: &ApiProblem) -> Vec<(String, String)> {
        p.0.errors.iter().map(|e| (e.field.clone(), e.message.clone())).collect()
    }

    #[test]
    fn a_new_event_is_checked_as_java_does() {
        let bad = NewEvent { title: Some("  ".into()), online_url: Some("ftp://x".into()), ..NewEvent::default() };
        let p = bad.validate().unwrap_err();
        assert_eq!(p.0.code, "VALIDATION_FAILED");
        let found = errors(&p);
        for (field, message) in [
            ("spaceId", "must not be null"),
            ("title", "must not be blank"),
            ("onlineUrl", "must match \"^(https?://.+)?$\""),
            ("startsAt", "must not be null"),
            ("endsAt", "must not be null"),
        ] {
            assert!(found.contains(&(field.to_owned(), message.to_owned())), "{field}: {found:?}");
        }
        assert_eq!(found.len(), 5, "{found:?}");
    }

    #[test]
    fn sizes_count_utf_16_units() {
        let title = "😀".repeat(70); // 140 units
        let ok = EventChange {
            title: Some(title.clone()),
            starts_at: Some(OffsetDateTime::UNIX_EPOCH),
            ends_at: Some(OffsetDateTime::UNIX_EPOCH),
            ..EventChange::default()
        };
        assert!(ok.validate().is_ok());
        let long = EventChange {
            title: Some(format!("{title}a")),
            starts_at: Some(OffsetDateTime::UNIX_EPOCH),
            ends_at: Some(OffsetDateTime::UNIX_EPOCH),
            ..EventChange::default()
        };
        assert_eq!(errors(&long.validate().unwrap_err()), [("title".into(), "size must be between 0 and 140".into())]);
    }

    #[test]
    fn web_addresses_as_java_s_pattern() {
        assert!(web_address_or_empty("") && web_address_or_empty("https://a") && web_address_or_empty("http://a b"));
        assert!(!web_address_or_empty("https://") && !web_address_or_empty("https://a\nb"));
        assert!(!web_address_or_empty(" https://a") && !web_address_or_empty("HTTPS://a"));
    }
}

/// What leaving a club would remove from the calendar (E81-S15, #985): my answers to its events still to come, how
/// many and the first few, soonest first.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyUpcomingRsvps {
    pub count: i64,
    pub first: Vec<UpcomingRsvp>,
    /// #985 (LC-1): the club's events still to come that I host (answered or not), how many and the first few,
    /// soonest first: leaving gives them to another host.
    pub hosted_count: i64,
    pub hosted: Vec<HostedEvent>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostedEvent {
    pub event_id: Uuid,
    pub title: String,
    #[serde(with = "platform::instant")]
    pub starts_at: OffsetDateTime,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpcomingRsvp {
    pub event_id: Uuid,
    pub title: String,
    #[serde(with = "platform::instant")]
    pub starts_at: OffsetDateTime,
    pub status: Answer,
    /// #985: I host this event.
    pub hosting: bool,
}
