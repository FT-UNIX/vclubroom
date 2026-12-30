//! Going, interested, not going (Java's `RsvpService`, BR-22): only readers of the event's space, only while it's
//! scheduled and hasn't ended. Answers return the event with its new counts, so the page updates at once.

use std::cmp::Ordering;
use std::collections::HashMap;

use clubs::Actor;
use platform::http::{ApiProblem, bad_parameter};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::events::{load, micros, require_read, require_shown};
use crate::http::{Answer, AttendeeView};
use crate::{Error, Refusal};

/// An event's counts and the viewer's own answer (Java's `RsvpSummary.Of`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Summary {
    pub going: i64,
    pub interested: i64,
    pub mine: Option<Answer>,
}

/// Counts and the viewer's answers for these events, in two queries.
pub async fn summaries(
    conn: &mut PgConnection,
    events: &[Uuid],
    viewer: Uuid,
) -> Result<HashMap<Uuid, Summary>, sqlx::Error> {
    if events.is_empty() {
        return Ok(HashMap::new());
    }
    let mut out: HashMap<Uuid, Summary> = events.iter().map(|e| (*e, Summary::default())).collect();
    let counts = sqlx::query!(
        r#"SELECT event_id, status, count(*) AS "count!" FROM calendar.rsvps
           WHERE event_id = ANY($1) GROUP BY event_id, status"#,
        events
    )
    .fetch_all(&mut *conn)
    .await?;
    for c in counts {
        let s = out.entry(c.event_id).or_default();
        match c.status.as_str() {
            "GOING" => s.going = c.count,
            "INTERESTED" => s.interested = c.count,
            _ => {}
        }
    }
    let mine = sqlx::query!(
        "SELECT event_id, status FROM calendar.rsvps WHERE user_id = $1 AND event_id = ANY($2)",
        viewer,
        events
    )
    .fetch_all(conn)
    .await?;
    for m in mine {
        out.entry(m.event_id).or_default().mine = Answer::parse(&m.status);
    }
    Ok(out)
}

/// Answers (Some) or withdraws an answer (None). The caller shows the event afterwards, its counts included.
pub async fn answer(
    tx: &mut PgConnection,
    actor: Actor,
    event: Uuid,
    status: Option<Answer>,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let found = load(tx, event, false).await?;
    require_shown(tx, &found, actor).await?;
    require_read(tx, found.space_id, actor).await?;
    if !found.accepts_answers(now) {
        return Err(Refusal::RsvpClosed.into());
    }
    // #1142: someone blocked from the club can't answer its events; taking an answer back stays allowed
    if status.is_some() && clubs::is_blocked(&mut *tx, found.club_id, actor.user).await? {
        return Err(Refusal::ClubBlocked.into());
    }
    match status {
        Some(status) => {
            sqlx::query!(
                "INSERT INTO calendar.rsvps (event_id, user_id, status, updated_at) VALUES ($1, $2, $3, $4)
                 ON CONFLICT (event_id, user_id) DO UPDATE SET status = EXCLUDED.status, updated_at = EXCLUDED.updated_at",
                found.id,
                actor.user,
                status.as_str(),
                micros(now)
            )
            .execute(&mut *tx)
            .await?;
        }
        None => {
            sqlx::query!("DELETE FROM calendar.rsvps WHERE event_id = $1 AND user_id = $2", found.id, actor.user)
                .execute(&mut *tx)
                .await?;
        }
    }
    Ok(())
}

/// The `status` filter as Spring reads a `Set<RsvpStatus>`: comma-separated names, each trimmed; going and interested
/// when it's left out.
///
/// # Errors
/// 400 for a name that isn't an answer.
pub fn statuses(param: Option<&str>) -> Result<Vec<Answer>, ApiProblem> {
    let Some(param) = param else { return Ok(vec![Answer::Going, Answer::Interested]) };
    let mut out = Vec::new();
    for name in param.split(',').map(str::trim).filter(|n| !n.is_empty()) {
        let answer = Answer::parse(name).ok_or_else(|| bad_parameter(format!("status: {name:?} is not an answer.")))?;
        if !out.contains(&answer) {
            out.push(answer);
        }
    }
    Ok(out)
}

/// Who answered, by name, for readers of the space: going first, then interested, then not going, each by name
/// without regard to case. People whose account is gone are left out, and so is anyone across a block from the reader
/// either way (#1334, VS-1); the event's counts stay the same for everyone.
pub async fn attendees(
    conn: &mut PgConnection,
    actor: Actor,
    event: Uuid,
    wanted: &[Answer],
) -> Result<Vec<AttendeeView>, Error> {
    let found = load(conn, event, false).await?;
    require_shown(conn, &found, actor).await?;
    require_read(conn, found.space_id, actor).await?;
    // #1119 (CE-3): who can't go is for the host (while still in the club) and the club's event managers only.
    let sees_not_going = (found.created_by == actor.user
        && clubs::is_active_member(&mut *conn, found.club_id, actor.user).await?)
        || clubs::has_permission(&mut *conn, found.club_id, actor, clubs::Permission::EventManage).await?;
    let names: Vec<String> =
        wanted.iter().filter(|a| sees_not_going || **a != Answer::NotGoing).map(|a| a.as_str().to_owned()).collect();
    let rows = sqlx::query!(
        "SELECT user_id, status, updated_at FROM calendar.rsvps WHERE event_id = $1 AND status = ANY($2)",
        found.id,
        &names
    )
    .fetch_all(&mut *conn)
    .await?;
    let hidden = identity::blocked_either_way(&mut *conn, actor.user).await?;
    let rows: Vec<_> = rows.into_iter().filter(|r| !hidden.contains(&r.user_id)).collect();
    let ids: Vec<Uuid> = rows.iter().map(|r| r.user_id).collect();
    let mut people = identity::summaries(&mut *conn, &ids).await?;
    let mut out: Vec<AttendeeView> = rows
        .into_iter()
        .filter_map(|r| {
            let user = people.remove(&r.user_id)?;
            let status = Answer::parse(&r.status)?;
            Some(AttendeeView { user, status, answered_at: r.updated_at })
        })
        .collect();
    out.sort_by(|a, b| {
        a.status.cmp(&b.status).then_with(|| java_case_insensitive(&a.user.display_name, &b.user.display_name))
    });
    Ok(out)
}

/// Java's `String.CASE_INSENSITIVE_ORDER`: UTF-16 unit by unit, each folded to upper then lower case.
fn java_case_insensitive(a: &str, b: &str) -> Ordering {
    let fold = |u: u16| {
        char::from_u32(u32::from(u)).map_or(u32::from(u), |c| {
            let upper = c.to_uppercase().next().filter(|_| c.to_uppercase().count() == 1).unwrap_or(c);
            let lower = upper.to_lowercase().next().filter(|_| upper.to_lowercase().count() == 1).unwrap_or(upper);
            u32::from(lower)
        })
    };
    a.encode_utf16().map(fold).cmp(b.encode_utf16().map(fold))
}

/// How many of the first answers [`upcoming_in_club`] lists.
pub const FIRST: i64 = 3;

/// My GOING and INTERESTED answers to the club's scheduled events still to come: what leaving the club removes, as
/// the hosts see it (`bridge::member_left` deletes every answer to a future event; a `NOT_GOING` one changes nothing
/// anyone sees, and a cancelled event has no hosts waiting). Soonest first. #1549 (LM-3): not to events I host: those
/// are `hosted`, their own line, so the count and the first few are the answers the dialog lists, however many.
///
/// # Errors
/// The database's.
pub async fn upcoming_in_club(
    conn: &mut PgConnection,
    user: Uuid,
    club: Uuid,
    now: OffsetDateTime,
) -> Result<crate::http::MyUpcomingRsvps, sqlx::Error> {
    let rows = sqlx::query!(
        r#"SELECT e.id, e.title, e.starts_at, r.status, e.created_by = $1 AS "hosting!", count(*) OVER () AS "total!"
           FROM calendar.rsvps r JOIN calendar.events e ON e.id = r.event_id
           WHERE r.user_id = $1 AND e.club_id = $2 AND e.status = 'SCHEDULED' AND e.starts_at > $3
             AND r.status IN ('GOING', 'INTERESTED') AND e.created_by <> $1
           ORDER BY e.starts_at, e.id
           LIMIT $4"#,
        user,
        club,
        now,
        FIRST
    )
    .fetch_all(&mut *conn)
    .await?;
    let count = rows.first().map_or(0, |r| r.total);
    let hosted_rows = sqlx::query!(
        r#"SELECT id, title, starts_at, count(*) OVER () AS "total!" FROM calendar.events
           WHERE created_by = $1 AND club_id = $2 AND status = 'SCHEDULED' AND starts_at > $3
           ORDER BY starts_at, id LIMIT $4"#,
        user,
        club,
        now,
        FIRST
    )
    .fetch_all(&mut *conn)
    .await?;
    let hosted_count = hosted_rows.first().map_or(0, |r| r.total);
    let hosted = hosted_rows
        .into_iter()
        .map(|r| crate::http::HostedEvent { event_id: r.id, title: r.title, starts_at: r.starts_at })
        .collect();
    let first = rows
        .into_iter()
        .filter_map(|r| {
            Some(crate::http::UpcomingRsvp {
                event_id: r.id,
                title: r.title,
                starts_at: r.starts_at,
                status: Answer::parse(&r.status)?,
                hosting: r.hosting,
            })
        })
        .collect();
    Ok(crate::http::MyUpcomingRsvps { count, first, hosted_count, hosted })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses_as_spring_reads_them() {
        assert_eq!(statuses(None).unwrap(), [Answer::Going, Answer::Interested]);
        assert_eq!(statuses(Some(" NOT_GOING , GOING")).unwrap(), [Answer::NotGoing, Answer::Going]);
        assert_eq!(statuses(Some("")).unwrap(), []);
        assert_eq!(statuses(Some("going")).unwrap_err().0.code, "INVALID_PARAMETER");
    }

    #[test]
    fn names_sort_as_java_s_case_insensitive_order() {
        assert_eq!(java_case_insensitive("ana", "Ana"), Ordering::Equal);
        assert_eq!(java_case_insensitive("Álvaro", "bruno"), Ordering::Greater, "by code unit, not by alphabet");
        assert_eq!(java_case_insensitive("Zé", "ana"), Ordering::Greater);
    }
}
