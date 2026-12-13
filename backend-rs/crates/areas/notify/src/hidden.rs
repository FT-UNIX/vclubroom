//! #541 (push.md "Post titles follow the switch"): with "Show message text in push" off, what anyone wrote stays off
//! the lock screen and names stay. Titles that quote a post's, event's or goal's title are said again from the
//! names around them, looked up here so a draft from either backend gets the same words.

use serde_json::Value;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::dispatch::Draft;
use crate::types::Type;

/// The title shown instead, or None to keep the draft's (it names people and places only, or says nothing anyone
/// wrote).
///
/// # Errors
/// The database's.
pub(crate) async fn title(
    conn: &mut PgConnection,
    draft: &Draft,
    actor: Option<Uuid>,
) -> Result<Option<String>, sqlx::Error> {
    let id = |key: &str| draft.data.get(key).and_then(Value::as_str).and_then(|s| Uuid::parse_str(s).ok());
    Ok(match draft.kind {
        Type::NewPost => {
            let name = name(conn, actor).await?;
            let place = match id("postId") {
                Some(post) => sqlx::query!(
                    "SELECT c.name AS club, s.name AS space FROM forum.posts p
                     JOIN club.clubs c ON c.id = p.club_id JOIN space.spaces s ON s.id = p.space_id WHERE p.id = $1",
                    post
                )
                .fetch_optional(&mut *conn)
                .await?
                .map(|r| format!(" in {} › {}", r.club, r.space)),
                None => None,
            };
            Some(format!("{name} posted{}", place.unwrap_or_default()))
        }
        Type::NewComment => {
            let name = name(conn, actor).await?;
            let club = match id("postId") {
                Some(post) => sqlx::query_scalar!(
                    "SELECT c.name FROM forum.posts p JOIN club.clubs c ON c.id = p.club_id WHERE p.id = $1",
                    post
                )
                .fetch_optional(&mut *conn)
                .await?
                .map(|club| format!(" in {club}")),
                None => None,
            };
            Some(format!("{name} commented on your post{}", club.unwrap_or_default()))
        }
        Type::EventScheduled | Type::EventUpdated | Type::EventCancelled | Type::EventReminder => {
            let event = match id("eventId") {
                Some(event) => {
                    sqlx::query!(
                    "SELECT c.name AS club, e.starts_at FROM calendar.events e JOIN club.clubs c ON c.id = e.club_id
                     WHERE e.id = $1",
                    event
                )
                    .fetch_optional(&mut *conn)
                    .await?
                }
                None => None,
            };
            let club = event.as_ref().map_or_else(String::new, |e| format!(" in {}", e.club));
            let at = |pattern: &str| event.as_ref().map(|e| lisbon(e.starts_at, pattern));
            Some(match (draft.kind, at("%a %-d %b, %H:%M"), at("%H:%M")) {
                (Type::EventScheduled, Some(when), _) => format!("New event{club} on {when}"),
                (Type::EventScheduled, None, _) => format!("New event{club}"),
                (Type::EventUpdated, Some(when), _) => format!("An event{club} changed ({when})"),
                (Type::EventUpdated, None, _) => format!("An event{club} changed"),
                (Type::EventCancelled, Some(when), _) => format!("An event{club} was cancelled ({when})"),
                (Type::EventCancelled, None, _) => format!("An event{club} was cancelled"),
                (_, _, Some(time)) => format!("An event{club} starts at {time}"),
                _ => format!("An event{club} starts soon"),
            })
        }
        Type::GoalDueSoon => {
            let goal = match id("goalId") {
                Some(goal) => {
                    sqlx::query_scalar!("SELECT title FROM goals.goals WHERE id = $1", goal)
                        .fetch_optional(&mut *conn)
                        .await?
                }
                None => None,
            };
            Some(goal.map_or_else(
                || "Something is due tomorrow".to_owned(),
                |g| format!("Something in {g} is due tomorrow"),
            ))
        }
        Type::SupportTicketReplied => {
            let ticket = draft.data.get("ticket").and_then(Value::as_str);
            Some(ticket.map_or_else(
                || "The Clubroom team answered your request".to_owned(),
                |t| format!("The Clubroom team answered your request {t}"),
            ))
        }
        _ => None,
    })
}

/// Whether the body goes entirely when hidden: an event's (its place and words) and a help reply's.
pub(crate) const fn drops_body(kind: Type) -> bool {
    matches!(
        kind,
        Type::EventScheduled
            | Type::EventUpdated
            | Type::EventCancelled
            | Type::EventReminder
            | Type::SupportTicketReplied
    )
}

async fn name(conn: &mut PgConnection, actor: Option<Uuid>) -> Result<String, sqlx::Error> {
    let found = match actor {
        Some(actor) => {
            sqlx::query_scalar!("SELECT display_name FROM identity.users WHERE id = $1", actor)
                .fetch_optional(conn)
                .await?
        }
        None => None,
    };
    Ok(found.unwrap_or_else(|| "Someone".to_owned()))
}

/// In Lisbon's time, as the app shows "your time" (TZ-1): no zone named.
fn lisbon(at: OffsetDateTime, pattern: &str) -> String {
    jiff::Timestamp::from_second(at.unix_timestamp())
        .ok()
        .and_then(|t| jiff::tz::TimeZone::get("Europe/Lisbon").ok().map(|z| t.to_zoned(z)))
        .map_or_else(String::new, |z| z.strftime(pattern).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_lisbon_s() {
        let winter = time::macros::datetime!(2026-12-18 18:00 UTC);
        assert_eq!(lisbon(winter, "%a %-d %b, %H:%M"), "Fri 18 Dec, 18:00");
        let summer = time::macros::datetime!(2027-07-01 17:00 UTC);
        assert_eq!(lisbon(summer, "%H:%M"), "18:00");
    }
}
