//! Scheduling, editing and cancelling club events (Java's `EventService`, calendar.md §8.1), and one event as people
//! see it. `EVENT_MANAGE` in an active club for every change; the space's read rule for reading (R-06). Reminders are
//! planned here: on scheduling, again on every edit (the time may have moved), and dropped on cancelling.
//!
//! Java checks in this order, and so does this: the club and the permission, then the space, then the times, then the
//! cover. A change locks the event's row (Java's optimistic lock answered 409 on a race; here the second waits).

use std::collections::HashMap;

use clubs::spaces;
use clubs::{Actor, Permission};
use domain::text::java_strip;
use platform::storage::PublicFiles;
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::bridge::{self, Cancelled, Scheduled, Updated};
use crate::http::{Answer, EventView, Form};
use crate::{Error, Refusal, rsvps};

/// An event's row.
#[derive(Debug, Clone)]
pub(crate) struct Event {
    pub id: Uuid,
    pub club_id: Uuid,
    pub space_id: Uuid,
    pub era: i32,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub online_url: Option<String>,
    pub starts_at: OffsetDateTime,
    pub ends_at: OffsetDateTime,
    pub status: String,
    pub cover_media_id: Option<Uuid>,
    pub cancel_reason: Option<String>,
    /// Its host: who scheduled it.
    pub created_by: Uuid,
}

impl Event {
    pub(crate) fn is_scheduled(&self) -> bool {
        self.status == "SCHEDULED"
    }

    /// Answers are taken while it's scheduled and hasn't ended.
    pub(crate) fn accepts_answers(&self, now: OffsetDateTime) -> bool {
        self.is_scheduled() && now < self.ends_at
    }
}

/// When the reminders go out before an event starts (Java's `ReminderKind`); the table allows exactly these two.
pub(crate) const REMINDERS: [(&str, Duration); 2] =
    [("DAY_BEFORE", Duration::hours(24)), ("HOUR_BEFORE", Duration::hours(1))];

/// Java keeps instants to the microsecond, as PostgreSQL does.
pub(crate) fn micros(t: OffsetDateTime) -> OffsetDateTime {
    t.replace_nanosecond(t.nanosecond() / 1000 * 1000).unwrap_or(t)
}

/// Java's `blankToNull`: stripped, or None when blank.
fn blank_to_none(s: Option<String>) -> Option<String> {
    s.map(|v| java_strip(&v).to_owned()).filter(|v| !v.is_empty())
}

pub(crate) async fn load(conn: &mut PgConnection, id: Uuid, lock: bool) -> Result<Event, Error> {
    let event = if lock {
        sqlx::query_as!(
            Event,
            "SELECT id, club_id, space_id, era, title, description, location, online_url, starts_at, ends_at, status,
                    cover_media_id, cancel_reason, created_by
             FROM calendar.events WHERE id = $1 FOR UPDATE",
            id
        )
        .fetch_optional(conn)
        .await?
    } else {
        sqlx::query_as!(
            Event,
            "SELECT id, club_id, space_id, era, title, description, location, online_url, starts_at, ends_at, status,
                    cover_media_id, cancel_reason, created_by
             FROM calendar.events WHERE id = $1",
            id
        )
        .fetch_optional(conn)
        .await?
    };
    event.ok_or_else(|| Refusal::EventNotFound.into())
}

/// Java's `ClubAuthorization.require(club, EVENT_MANAGE)`: the club, active, and the permission.
async fn require_manage(conn: &mut PgConnection, club: Uuid, actor: Actor) -> Result<(), Error> {
    let club = clubs::find(&mut *conn, club).await?.ok_or(Refusal::ClubNotFound)?;
    if !club.is_active() {
        return Err(Error::ClubNotActive(club.status));
    }
    if !clubs::has_permission(&mut *conn, club.id, actor, Permission::EventManage).await? {
        return Err(Error::PermissionDenied(club.name));
    }
    Ok(())
}

/// The space's access, refusing as Java does: `SPACE_NOT_FOUND`, then `SPACE_READ_DENIED`.
/// #1119 (CE-2, HC-5): whether this person may know the club's events exist. A public club's (active or archived) are
/// for whoever can read their space; any other club's (waiting, rejected, and E55's hidden ones once they exist) are
/// for its members and administrators only, and read to everyone else exactly as if there were no such event.
///
/// # Errors
/// The database's.
pub(crate) async fn club_shown(conn: &mut PgConnection, club: Uuid, actor: Actor) -> Result<bool, sqlx::Error> {
    if actor.admin {
        return Ok(true);
    }
    let public = sqlx::query_scalar!(
        r#"SELECT status IN ('ACTIVE', 'ARCHIVED') AS "public!" FROM club.clubs WHERE id = $1"#,
        club
    )
    .fetch_optional(&mut *conn)
    .await?;
    match public {
        Some(true) => Ok(true),
        Some(false) => clubs::is_active_member(&mut *conn, club, actor.user).await,
        None => Ok(false),
    }
}

/// [`club_shown`] for one event: `EVENT_NOT_FOUND` when its club isn't to be known (HC-5: same status, same body).
pub(crate) async fn require_shown(conn: &mut PgConnection, event: &Event, actor: Actor) -> Result<(), Error> {
    if club_shown(conn, event.club_id, actor).await? { Ok(()) } else { Err(Refusal::EventNotFound.into()) }
}

pub(crate) async fn require_read(
    conn: &mut PgConnection,
    space: Uuid,
    actor: Actor,
) -> Result<spaces::SpaceAccess, Error> {
    let access = spaces::access(conn, space, actor).await?.ok_or(Refusal::SpaceNotFound)?;
    if !access.can_read {
        return Err(Refusal::SpaceReadDenied.into());
    }
    Ok(access)
}

fn check_times(form: &Form) -> Result<(), Error> {
    if form.ends_at <= form.starts_at {
        return Err(Refusal::InvalidTimes.into());
    }
    Ok(())
}

/// Schedules an event in one of the club's spaces.
#[allow(clippy::too_many_arguments)] // the route's inputs, each checked here in Java's order
pub async fn schedule(
    tx: &mut PgConnection,
    files: &PublicFiles,
    actor: Actor,
    club: Uuid,
    space: Uuid,
    form: Form,
    cover: Option<Uuid>,
    now: OffsetDateTime,
) -> Result<EventView, Error> {
    require_manage(tx, club, actor).await?;
    let access = spaces::access(tx, space, actor).await?.ok_or(Refusal::SpaceNotFound)?;
    if access.club != club {
        return Err(Refusal::SpaceNotInClub.into()); // BR-21
    }
    if !access.can_read {
        return Err(Refusal::SpaceReadDenied.into()); // no event where you can't look
    }
    check_times(&form)?;
    let now = micros(now);
    if let Some(cover) = cover {
        media::attach(tx, &[cover], actor.user, media::Purpose::EventCover, now).await?; // BR-19
    }
    let event = Event {
        id: Uuid::now_v7(),
        club_id: club,
        space_id: access.space,
        era: access.current_era,
        title: java_strip(&form.title).to_owned(),
        description: blank_to_none(form.description),
        location: blank_to_none(form.location),
        online_url: blank_to_none(form.online_url),
        starts_at: micros(form.starts_at),
        ends_at: micros(form.ends_at),
        status: "SCHEDULED".to_owned(),
        cover_media_id: cover,
        cancel_reason: None,
        created_by: actor.user,
    };
    sqlx::query!(
        "INSERT INTO calendar.events (id, club_id, space_id, era, created_by, title, description, location, online_url,
                                      starts_at, ends_at, status, cover_media_id, created_at, updated_at, version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'SCHEDULED', $12, $13, $13, 0)",
        event.id,
        event.club_id,
        event.space_id,
        event.era,
        actor.user,
        event.title,
        event.description,
        event.location,
        event.online_url,
        event.starts_at,
        event.ends_at,
        event.cover_media_id,
        now
    )
    .execute(&mut *tx)
    .await?;
    plan_reminders(tx, &event, now).await?;
    let scheduled = Scheduled {
        event_id: event.id,
        club_id: event.club_id,
        space_id: event.space_id,
        title: event.title.clone(),
        starts_at: event.starts_at,
        ends_at: event.ends_at,
        created_by: actor.user,
        occurred_at: now,
    };
    bridge::raise(tx, bridge::SCHEDULED, &scheduled).await?;
    // #1634: the feed's SCHEDULED_EVENT row (Java's ActivityRecorder took it from EventScheduled)
    platform::activity::queue(
        tx,
        &platform::activity::Activity {
            kind: "SCHEDULED_EVENT".into(),
            actor_id: actor.user,
            club_id: event.club_id,
            space_id: Some(event.space_id),
            target_id: event.id,
            title: Some(event.title.clone()),
            excerpt: None,
            at: now,
            private_join: false,
            closed_join: false,
        },
    )
    .await?;
    view(tx, files, &event, actor, now).await
}

/// The whole form again: title, texts and times. The space and the cover stay.
pub async fn edit(
    tx: &mut PgConnection,
    files: &PublicFiles,
    actor: Actor,
    id: Uuid,
    form: Form,
    now: OffsetDateTime,
) -> Result<EventView, Error> {
    let mut event = load(tx, id, true).await?;
    require_manage(tx, event.club_id, actor).await?;
    if !event.is_scheduled() {
        return Err(Refusal::Cancelled.into());
    }
    check_times(&form)?;
    let now = micros(now);
    java_strip(&form.title).clone_into(&mut event.title);
    event.description = blank_to_none(form.description);
    event.location = blank_to_none(form.location);
    event.online_url = blank_to_none(form.online_url);
    event.starts_at = micros(form.starts_at);
    event.ends_at = micros(form.ends_at);
    sqlx::query!(
        "UPDATE calendar.events SET title = $2, description = $3, location = $4, online_url = $5, starts_at = $6,
                ends_at = $7, updated_at = $8, version = version + 1
         WHERE id = $1",
        event.id,
        event.title,
        event.description,
        event.location,
        event.online_url,
        event.starts_at,
        event.ends_at,
        now
    )
    .execute(&mut *tx)
    .await?;
    plan_reminders(tx, &event, now).await?;
    let updated = Updated {
        event_id: event.id,
        club_id: event.club_id,
        space_id: event.space_id,
        title: event.title.clone(),
        starts_at: event.starts_at,
        ends_at: event.ends_at,
        occurred_at: now,
    };
    bridge::raise(tx, bridge::UPDATED, &updated).await?;
    view(tx, files, &event, actor, now).await
}

/// Cancels it, with an optional reason shown on its page. It stays, so people who planned to come see what happened.
pub async fn cancel(
    tx: &mut PgConnection,
    files: &PublicFiles,
    actor: Actor,
    id: Uuid,
    reason: Option<String>,
    now: OffsetDateTime,
) -> Result<EventView, Error> {
    let mut event = load(tx, id, true).await?;
    require_manage(tx, event.club_id, actor).await?;
    if !event.is_scheduled() {
        return Err(Refusal::Cancelled.into());
    }
    let now = micros(now);
    "CANCELLED".clone_into(&mut event.status);
    event.cancel_reason = blank_to_none(reason);
    sqlx::query!(
        "UPDATE calendar.events SET status = 'CANCELLED', cancel_reason = $2, updated_at = $3, version = version + 1
         WHERE id = $1",
        event.id,
        event.cancel_reason,
        now
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!("DELETE FROM calendar.event_reminders WHERE event_id = $1 AND sent_at IS NULL", event.id)
        .execute(&mut *tx)
        .await?;
    let cancelled = Cancelled {
        event_id: event.id,
        club_id: event.club_id,
        space_id: event.space_id,
        title: event.title.clone(),
        starts_at: event.starts_at,
        reason: event.cancel_reason.clone(),
        occurred_at: now,
    };
    bridge::raise(tx, bridge::CANCELLED, &cancelled).await?;
    view(tx, files, &event, actor, now).await
}

/// One event, for anyone who can read its space, cancelled or not.
pub async fn get(
    conn: &mut PgConnection,
    files: &PublicFiles,
    actor: Actor,
    id: Uuid,
    now: OffsetDateTime,
) -> Result<EventView, Error> {
    let event = load(conn, id, false).await?;
    require_shown(conn, &event, actor).await?;
    require_read(conn, event.space_id, actor).await?;
    view(conn, files, &event, actor, now).await
}

/// The reminders still to come, from the event's current start: one a day before and one an hour before, each only if
/// that moment is still ahead. Those already sent stay as they are.
async fn plan_reminders(tx: &mut PgConnection, event: &Event, now: OffsetDateTime) -> Result<(), Error> {
    sqlx::query!("DELETE FROM calendar.event_reminders WHERE event_id = $1 AND sent_at IS NULL", event.id)
        .execute(&mut *tx)
        .await?;
    for (kind, before) in REMINDERS {
        let at = micros(event.starts_at - before);
        if at > now {
            sqlx::query!(
                "INSERT INTO calendar.event_reminders (id, event_id, kind, remind_at) VALUES ($1, $2, $3, $4)",
                Uuid::now_v7(),
                event.id,
                kind,
                at
            )
            .execute(&mut *tx)
            .await?;
        }
    }
    Ok(())
}

async fn view(
    conn: &mut PgConnection,
    files: &PublicFiles,
    event: &Event,
    actor: Actor,
    now: OffsetDateTime,
) -> Result<EventView, Error> {
    let club = clubs::find(&mut *conn, event.club_id).await?.ok_or(Refusal::ClubNotFound)?;
    let manages = clubs::has_permission(&mut *conn, club.id, actor, Permission::EventManage).await?;
    let can_manage = event.is_scheduled() && club.is_active() && manages;
    let cover = match event.cover_media_id {
        Some(id) => media::public_views(&mut *conn, files, &[id]).await?.remove(&id),
        None => None,
    };
    let answers = rsvps::summaries(conn, &[event.id], actor.user).await?.remove(&event.id).unwrap_or_default();
    // #1119 (CE-1, EV-1): the meeting link only for those going, the host and the club's event managers.
    // The host's rights last while they're in the club: a creator who left or was removed loses them.
    let hosts = event.created_by == actor.user && clubs::is_active_member(&mut *conn, club.id, actor.user).await?;
    let sees_link = manages || hosts || answers.mine == Some(Answer::Going);
    Ok(EventView {
        id: event.id,
        club_id: club.id,
        club_slug: club.slug,
        club_name: club.name,
        space_id: event.space_id,
        era: event.era,
        title: event.title.clone(),
        description: event.description.clone(),
        location: event.location.clone(),
        online_url: if sees_link { event.online_url.clone() } else { None },
        has_online_url: event.online_url.is_some(),
        starts_at: event.starts_at,
        ends_at: event.ends_at,
        status: event.status.clone(),
        cancel_reason: event.cancel_reason.clone(),
        cover,
        can_manage,
        going: answers.going,
        interested: answers.interested,
        my_rsvp: answers.mine,
        can_rsvp: event.accepts_answers(now),
    })
}

/// Clubs by id, for views that show several events.
pub(crate) async fn clubs_by_id(
    conn: &mut PgConnection,
    ids: impl IntoIterator<Item = Uuid>,
) -> Result<HashMap<Uuid, clubs::Club>, sqlx::Error> {
    let ids: Vec<Uuid> = ids.into_iter().collect::<std::collections::HashSet<_>>().into_iter().collect();
    clubs::find_many(conn, &ids).await
}

#[cfg(test)]
mod tests {
    use time::macros::datetime;

    use super::*;

    #[test]
    fn instants_keep_microseconds() {
        let t = datetime!(2026-12-08 10:00:00.123_456_789 UTC);
        assert_eq!(micros(t), datetime!(2026-12-08 10:00:00.123_456 UTC));
    }

    #[test]
    fn blank_texts_are_none_and_others_stripped() {
        assert_eq!(blank_to_none(Some(" \t".into())), None);
        assert_eq!(blank_to_none(Some(" Lisbon ".into())).as_deref(), Some("Lisbon"));
        assert_eq!(blank_to_none(None), None);
    }
}
