//! The campus and club calendars (Java's `CalendarQueryService`, calendar.md §8.2): one range query, then only the
//! events of spaces the viewer can read (R-06), with their club and their answers in batches.

use std::collections::HashMap;

use clubs::{Actor, spaces};
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::events::{Event, clubs_by_id};
use crate::http::CalendarItem;
use crate::{Error, Refusal, rsvps};

/// A month view with its spill-over weeks fits.
const MAX_RANGE: Duration = Duration::days(62);

fn check_range(from: OffsetDateTime, to: OffsetDateTime) -> Result<(), Error> {
    if to <= from || to - from > MAX_RANGE {
        return Err(Refusal::InvalidRange.into());
    }
    Ok(())
}

/// Every event the viewer can read, or only those of their clubs (`mine`), overlapping `[from, to)`.
pub async fn campus(
    conn: &mut PgConnection,
    actor: Actor,
    from: OffsetDateTime,
    to: OffsetDateTime,
    mine: bool,
) -> Result<Vec<CalendarItem>, Error> {
    check_range(from, to)?;
    let candidates = if mine {
        let clubs: Vec<Uuid> = clubs::club_ids_of(&mut *conn, actor.user).await?.into_iter().collect();
        if clubs.is_empty() {
            return Ok(Vec::new());
        }
        in_range(conn, Some(&clubs), from, to).await?
    } else {
        in_range(conn, None, from, to).await?
    };
    readable(conn, actor, candidates).await
}

/// One club's events the viewer can read.
pub async fn club(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    from: OffsetDateTime,
    to: OffsetDateTime,
) -> Result<Vec<CalendarItem>, Error> {
    check_range(from, to)?;
    let candidates = in_range(conn, Some(&[club]), from, to).await?;
    readable(conn, actor, candidates).await
}

/// How many events a "next" lookup gives at most, and how many it looks through to find them.
pub const MAX_NEXT: i64 = 10;
const NEXT_CANDIDATES: i64 = 200;

/// #1180 (QS-1, R4E-22): the next planned events starting at or after `after`, however far ahead, that the viewer can
/// read: of one club, of the viewer's clubs (`mine`), or of every club. Cancelled ones are left out.
pub async fn next(
    conn: &mut PgConnection,
    actor: Actor,
    club: Option<Uuid>,
    mine: bool,
    after: OffsetDateTime,
    limit: i64,
) -> Result<Vec<CalendarItem>, Error> {
    let clubs: Option<Vec<Uuid>> = match (club, mine) {
        (Some(club), _) => Some(vec![club]),
        (None, true) => Some(clubs::club_ids_of(&mut *conn, actor.user).await?.into_iter().collect()),
        (None, false) => None,
    };
    if clubs.as_ref().is_some_and(Vec::is_empty) {
        return Ok(Vec::new());
    }
    let candidates = sqlx::query_as!(
        Event,
        r#"SELECT id, club_id, space_id, era, title, description, location, online_url, starts_at, ends_at, status,
                  cover_media_id, cancel_reason, created_by
           FROM calendar.events
           WHERE ($1::uuid[] IS NULL OR club_id = ANY($1)) AND starts_at >= $2 AND status = 'SCHEDULED'
           ORDER BY starts_at, id
           LIMIT $3"#,
        clubs.as_deref(),
        after,
        NEXT_CANDIDATES
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut items = readable(conn, actor, candidates).await?;
    items.truncate(usize::try_from(limit.clamp(1, MAX_NEXT)).unwrap_or(1));
    Ok(items)
}

/// Events overlapping `[from, to)`, of these clubs or every club, by start.
pub(crate) async fn in_range(
    conn: &mut PgConnection,
    clubs: Option<&[Uuid]>,
    from: OffsetDateTime,
    to: OffsetDateTime,
) -> Result<Vec<Event>, sqlx::Error> {
    sqlx::query_as!(
        Event,
        r#"SELECT id, club_id, space_id, era, title, description, location, online_url, starts_at, ends_at, status,
                  cover_media_id, cancel_reason, created_by
           FROM calendar.events
           WHERE ($1::uuid[] IS NULL OR club_id = ANY($1)) AND starts_at < $3 AND ends_at > $2
           ORDER BY starts_at"#,
        clubs,
        from,
        to
    )
    .fetch_all(conn)
    .await
}

async fn readable(conn: &mut PgConnection, actor: Actor, candidates: Vec<Event>) -> Result<Vec<CalendarItem>, Error> {
    let space_ids: Vec<Uuid> = candidates.iter().map(|e| e.space_id).collect();
    let readable = spaces::readable(conn, &space_ids, actor).await?;
    let mut shown: HashMap<Uuid, bool> = HashMap::new(); // #1119 (CE-2, HC-5): no events of a club not to be known
    for club in candidates.iter().map(|e| e.club_id) {
        if let std::collections::hash_map::Entry::Vacant(slot) = shown.entry(club) {
            slot.insert(crate::events::club_shown(conn, club, actor).await?);
        }
    }
    let visible: Vec<Event> =
        candidates.into_iter().filter(|e| readable.contains(&e.space_id) && shown[&e.club_id]).collect();
    let clubs = clubs_by_id(conn, visible.iter().map(|e| e.club_id)).await?;
    let ids: Vec<Uuid> = visible.iter().map(|e| e.id).collect();
    let answers = rsvps::summaries(conn, &ids, actor.user).await?;
    Ok(visible
        .into_iter()
        .filter_map(|e| {
            let club = clubs.get(&e.club_id)?;
            let a = answers.get(&e.id).copied().unwrap_or_default();
            Some(CalendarItem {
                id: e.id,
                title: e.title,
                start: e.starts_at,
                end: e.ends_at,
                club_id: club.id,
                club_slug: club.slug.clone(),
                club_name: club.name.clone(),
                location: e.location,
                online: e.online_url.is_some(),
                status: e.status,
                going: a.going,
                interested: a.interested,
                my_rsvp: a.mine,
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use time::macros::datetime;

    use super::*;

    #[test]
    fn ranges_are_at_most_62_days_and_forward() {
        let from = datetime!(2026-12-01 0:00 UTC);
        assert!(check_range(from, from + Duration::days(62)).is_ok());
        assert!(check_range(from, from + Duration::days(62) + Duration::SECOND).is_err());
        assert!(check_range(from, from).is_err());
    }
}
