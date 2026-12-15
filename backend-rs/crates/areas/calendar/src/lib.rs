//! Calendar (ARCHITECTURE.md §1): club events in a space, answers to them (going, interested, not going), their
//! reminders a day and an hour before, the campus and club calendars, and personal `.ics` feeds behind a secret URL.
//! Moved from Java in E61-S07.
//!
//! Who sees an event is its space's read rule (`clubs::spaces`); who changes it is `EVENT_MANAGE` in an active club.

pub mod bridge;
pub mod calendars;
pub mod events;
pub mod feeds;
pub mod http;
pub mod reminders;
pub mod rsvps;

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use clubs::Actor;
use domain::problem::Problem;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, Me, Params, PathParam, RecentProof, Scope, bad_parameter};
use time::OffsetDateTime;
use uuid::Uuid;

/// Why the calendar said no: Java's codes, statuses and words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    EventNotFound,
    ClubNotFound,
    SpaceNotFound,
    SpaceNotInClub,
    SpaceReadDenied,
    PermissionDenied,
    InvalidTimes,
    Cancelled,
    RsvpClosed,
    InvalidRange,
    /// #1142: blocked from the event's club.
    ClubBlocked,
}

impl Refusal {
    #[must_use]
    pub fn problem(self) -> Problem {
        let (status, code, detail) = match self {
            Self::EventNotFound => (404, "EVENT_NOT_FOUND", "This event isn't available."),
            Self::ClubNotFound => (404, "CLUB_NOT_FOUND", "This club isn't available."),
            Self::SpaceNotFound => (404, "SPACE_NOT_FOUND", "This space isn't available."),
            Self::SpaceNotInClub => (422, "SPACE_NOT_IN_CLUB", "The space belongs to another club."),
            Self::SpaceReadDenied => {
                (403, "SPACE_READ_DENIED", "You don't have access to this space. Ask an owner if you need it.")
            }
            Self::PermissionDenied => {
                (403, "PERMISSION_DENIED", "You need the club's Manage events permission (EVENT_MANAGE).")
            }
            Self::InvalidTimes => (400, "INVALID_EVENT_TIMES", "The event must end after it starts."),
            Self::Cancelled => (422, "EVENT_CANCELLED", "This event was cancelled."),
            Self::RsvpClosed => (422, "RSVP_CLOSED", "This event is over or cancelled."),
            Self::InvalidRange => (400, "INVALID_RANGE", "Ask for at most 62 days, from before to."),
            Self::ClubBlocked => (403, "CLUB_BLOCKED", "You can't answer this club's events."),
        };
        Problem::new(status, code, detail)
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
    /// 422 `CLUB_NOT_ACTIVE`, naming the club's status as Java does.
    ClubNotActive(String),
    /// 422 `MEDIA_NOT_ATTACHABLE`, with Java's words.
    Media(String),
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

impl From<media::Error> for Error {
    fn from(e: media::Error) -> Self {
        match e {
            media::Error::Db(e) => Self::Db(e),
            media::Error::NotAttachable(words) => Self::Media(words),
        }
    }
}

impl From<Error> for ApiProblem {
    fn from(e: Error) -> Self {
        match e {
            Error::Db(e) => e.into(),
            Error::Refused(r) => r.problem().into(),
            Error::ClubNotActive(status) => {
                Problem::new(422, "CLUB_NOT_ACTIVE", format!("This club is {status} and is read-only.")).into()
            }
            Error::Media(words) => Problem::new(422, "MEDIA_NOT_ATTACHABLE", words).into(),
        }
    }
}

/// This area's routes for the `api` role: the events area for tokens (Java's `ApiScopes`).
pub fn routes() -> ApiRoutes<AppState> {
    use Scope::{EventsRead, EventsWrite};
    ApiRoutes::new()
        .get("/api/calendar", EventsRead, campus_calendar)
        .get("/api/clubs/{clubId}/events", EventsRead, club_calendar)
        .get("/api/calendar/next", EventsRead, campus_next)
        .get("/api/clubs/{clubId}/events/next", EventsRead, club_next)
        .post("/api/clubs/{clubId}/events", EventsWrite, schedule)
        .get("/api/events/{eventId}", EventsRead, event)
        .patch("/api/events/{eventId}", EventsWrite, edit)
        .post("/api/events/{eventId}/cancel", EventsWrite, cancel)
        .get("/api/events/{eventId}/attendees", EventsRead, attendees)
        .put("/api/events/{eventId}/rsvp", EventsWrite, answer)
        .delete("/api/events/{eventId}/rsvp", EventsWrite, withdraw)
        .get("/api/clubs/{clubId}/my-upcoming-rsvps", EventsRead, my_upcoming_rsvps)
        // DE-2 (#1246 R9V-6): the feed URL is a lasting secret, so no token or app may read, make or reset it.
        .get("/api/me/calendar-feed", Access::SessionOnly, my_feed)
        .post("/api/me/calendar-feed", Access::SessionOnly, new_feed)
        .delete("/api/me/calendar-feed", Access::SessionOnly, drop_feed)
}

/// The `public` role's: the feed itself, whose secret is in its path. Unlike the other public answers, nginx never
/// keeps it: the feed says `private` and its 404 `no-store`, so a replaced or revoked secret stops at once
/// (ARCHITECTURE.md §7).
pub fn public_routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().public_file("/ical/feeds/{file}", "/ical/feeds/{token}.ics", feed)
}

type Answer<T> = Result<Json<T>, ApiProblem>;

fn instant(name: &str, value: Option<&str>) -> Result<OffsetDateTime, ApiProblem> {
    let value = value.ok_or_else(|| bad_parameter(format!("{name} is missing.")))?;
    // Spring's ISO date-time with an offset (FullCalendar sends "+01:00"); a query string's "+" arrives as a space.
    platform::instant::parse(&value.replace(' ', "+"))
        .ok_or_else(|| bad_parameter(format!("{name}: {value:?} is not a date and time with an offset.")))
}

fn range(p: &http::RangeParams) -> Result<(OffsetDateTime, OffsetDateTime), ApiProblem> {
    Ok((instant("from", p.from.as_deref())?, instant("to", p.to.as_deref())?))
}

async fn campus_calendar(
    State(state): State<AppState>,
    actor: Actor,
    Params(p): Params<http::RangeParams>,
) -> Answer<Vec<http::CalendarItem>> {
    let (from, to) = range(&p)?;
    let mine = p.scope.as_deref().is_some_and(|s| s.eq_ignore_ascii_case("mine"));
    let mut conn = state.pool.acquire().await?;
    Ok(Json(calendars::campus(&mut conn, actor, from, to, mine).await?))
}

fn next_params(p: &http::NextParams) -> Result<(OffsetDateTime, i64), ApiProblem> {
    let after = match p.after.as_deref() {
        Some(_) => instant("after", p.after.as_deref())?,
        None => OffsetDateTime::now_utc(),
    };
    let limit = match p.limit.as_deref() {
        None => 3,
        Some(text) => text
            .parse::<i64>()
            .ok()
            .filter(|n| (1..=calendars::MAX_NEXT).contains(n))
            .ok_or_else(|| bad_parameter(format!("limit: {text:?} is not a number from 1 to 10.")))?,
    };
    Ok((after, limit))
}

/// #1180: Home's "Next up", however far ahead (`scope=mine`: my clubs' events).
async fn campus_next(
    State(state): State<AppState>,
    actor: Actor,
    Params(p): Params<http::NextParams>,
) -> Answer<Vec<http::CalendarItem>> {
    let (after, limit) = next_params(&p)?;
    let mine = p.scope.as_deref().is_some_and(|s| s.eq_ignore_ascii_case("mine"));
    let mut conn = state.pool.acquire().await?;
    Ok(Json(calendars::next(&mut conn, actor, None, mine, after, limit).await?))
}

/// #1180: a club's "Next events", however far ahead.
async fn club_next(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Params(p): Params<http::NextParams>,
) -> Answer<Vec<http::CalendarItem>> {
    let (after, limit) = next_params(&p)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(calendars::next(&mut conn, actor, Some(club), false, after, limit).await?))
}

async fn club_calendar(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Params(p): Params<http::RangeParams>,
) -> Answer<Vec<http::CalendarItem>> {
    let (from, to) = range(&p)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(calendars::club(&mut conn, actor, club, from, to).await?))
}

async fn schedule(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Body(new): Body<Option<http::NewEvent>>,
) -> Result<(StatusCode, Json<http::EventView>), ApiProblem> {
    let (space, form, cover) = new.unwrap_or_default().validate()?;
    let mut tx = state.pool.begin().await?;
    let view =
        events::schedule(&mut tx, &state.public_files, actor, club, space, form, cover, OffsetDateTime::now_utc())
            .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view)))
}

async fn event(State(state): State<AppState>, actor: Actor, PathParam(id): PathParam<Uuid>) -> Answer<http::EventView> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(events::get(&mut conn, &state.public_files, actor, id, OffsetDateTime::now_utc()).await?))
}

async fn edit(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
    Body(change): Body<Option<http::EventChange>>,
) -> Answer<http::EventView> {
    let form = change.unwrap_or_default().validate()?;
    let mut tx = state.pool.begin().await?;
    let view = events::edit(&mut tx, &state.public_files, actor, id, form, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn cancel(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
    Body(cancellation): Body<Option<http::Cancellation>>,
) -> Answer<http::EventView> {
    let reason = cancellation.unwrap_or_default().validate()?;
    let mut tx = state.pool.begin().await?;
    let view = events::cancel(&mut tx, &state.public_files, actor, id, reason, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn attendees(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
    Params(p): Params<http::AttendeeParams>,
) -> Answer<Vec<http::AttendeeView>> {
    let wanted = rsvps::statuses(p.status.as_deref())?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(rsvps::attendees(&mut conn, actor, id, &wanted).await?))
}

async fn answer(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
    Body(request): Body<Option<http::AnswerRequest>>,
) -> Answer<http::EventView> {
    let status = request.unwrap_or_default().validate()?;
    let now = OffsetDateTime::now_utc();
    let mut tx = state.pool.begin().await?;
    rsvps::answer(&mut tx, actor, id, Some(status), now).await?;
    let view = events::get(&mut tx, &state.public_files, actor, id, now).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn withdraw(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Answer<http::EventView> {
    let now = OffsetDateTime::now_utc();
    let mut tx = state.pool.begin().await?;
    rsvps::answer(&mut tx, actor, id, None, now).await?;
    let view = events::get(&mut tx, &state.public_files, actor, id, now).await?;
    tx.commit().await?;
    Ok(Json(view))
}

/// What leaving the club would remove from my calendar (#985): zero for a club I never answered in, or none at all.
async fn my_upcoming_rsvps(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(club): PathParam<Uuid>,
) -> Answer<http::MyUpcomingRsvps> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(rsvps::upcoming_in_club(&mut conn, me.0, club, OffsetDateTime::now_utc()).await?))
}

async fn my_feed(State(state): State<AppState>, Me(me): Me) -> Answer<http::CalendarFeed> {
    let created_at = feeds::created_at(&state.pool, me.0).await?;
    Ok(Json(http::CalendarFeed { url: None, created_at }))
}

/// Makes or replaces my feed: the old URL stops working. The only time its link is shown, so it asks for a recent
/// sign-in or confirmation first, and tells its person (#1188, SD-2): the link is a key to their calendar.
async fn new_feed(State(state): State<AppState>, Me(me): Me, _fresh: RecentProof) -> Answer<http::CalendarFeed> {
    let now = OffsetDateTime::now_utc();
    let mut tx = state.pool.begin().await?;
    let token = feeds::rotate(&mut *tx, me.0, now).await?;
    let has_password: bool = sqlx::query_scalar("SELECT password_hash IS NOT NULL FROM identity.users WHERE id = $1")
        .bind(me.0)
        .fetch_optional(&mut *tx)
        .await?
        .unwrap_or(false);
    let draft = notify::Draft {
        kind: notify::Type::SignInMethodChanged,
        title: "A new calendar feed link was made".to_owned(),
        body: Some(feed_reset_notice(now, has_password)),
        link: Some("/settings/calendar".to_owned()),
        data: serde_json::json!({ "change": "CALENDAR_FEED_RESET" }),
        dedup_key: format!("CALENDAR_FEED_RESET:{}:{}", me.0, now.unix_timestamp_nanos() / 1000),
    };
    let request = notify::Request { draft, recipients: vec![me.0], actor_id: None, through_busy: false };
    notify::dispatch::request(&mut tx, &request).await?;
    tx.commit().await?;
    let created_at = feeds::created_at(&state.pool, me.0).await?;
    let url = format!("{}/ical/feeds/{token}.ics", state.public_url);
    Ok(Json(http::CalendarFeed { url: Some(url), created_at }))
}

async fn drop_feed(State(state): State<AppState>, Me(me): Me) -> Result<StatusCode, ApiProblem> {
    feeds::revoke(&state.pool, me.0).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// An unknown, replaced or revoked secret: a 404 problem (W14, as link icons), never kept by a cache, so a new secret
/// works and a revoked one stops at once.
fn no_feed() -> Response {
    let mut response =
        ApiProblem::from(Problem::new(404, "NOT_FOUND", "This calendar link isn't available.")).into_response();
    response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// `GET /ical/feeds/{token}.ics`: the secret is the credential (R-16). An unknown, replaced or disabled feed is the
/// same 404: nothing tells whether it ever existed.
async fn feed(State(state): State<AppState>, PathParam(file): PathParam<String>) -> Result<Response, ApiProblem> {
    let Some(token) = file.strip_suffix(".ics") else {
        return Ok(no_feed());
    };
    let Some(user) = feeds::resolve(&state.pool, token).await? else {
        return Ok(no_feed());
    };
    let mut conn = state.pool.acquire().await?;
    let body = feeds::ics(&mut conn, user, &state.public_url, OffsetDateTime::now_utc()).await?;
    Ok((
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("text/calendar;charset=utf-8")),
            (header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=900")),
        ],
        body,
    )
        .into_response())
}

/// Q396-4/5 (#1188), the same words as Java's security notices: when it happened in Lisbon's time, then what to do if
/// it wasn't them, ending with the password they actually have.
fn feed_reset_notice(at: OffsetDateTime, has_password: bool) -> String {
    let when = jiff::Timestamp::from_second(at.unix_timestamp())
        .ok()
        .and_then(|t| jiff::tz::TimeZone::get("Europe/Lisbon").ok().map(|z| t.to_zoned(z)))
        .map_or_else(String::new, |z| z.strftime("%-d %b at %H:%M").to_string());
    let password = if has_password { "your password." } else { "your 42 password on the intra." };
    format!(
        "This happened on {when} (Lisbon time). If this was you, nothing to do. If it wasn't you, reset your calendar \
         link in Settings › Calendar, then log out other devices and change {password}"
    )
}

#[cfg(test)]
mod feed_reset_tests {
    use super::*;

    #[test]
    fn the_notice_says_when_in_lisbon_time_and_which_password() {
        let at = time::macros::datetime!(2026-12-13 14:05 UTC);
        assert_eq!(
            feed_reset_notice(at, true),
            "This happened on 13 Dec at 14:05 (Lisbon time). If this was you, nothing to do. If it wasn't you, reset your \
             calendar link in Settings › Calendar, then log out other devices and change your password."
        );
        let summer = time::macros::datetime!(2027-07-01 17:00 UTC);
        assert!(feed_reset_notice(summer, false).starts_with("This happened on 1 Jul at 18:00 (Lisbon time)."));
        assert!(feed_reset_notice(summer, false).ends_with("change your 42 password on the intra."));
    }
}
