//! #541 (push.md "Post titles follow the switch"): with "Show message text in push" off, what anyone wrote stays off
//! the lock screen and names stay. Titles that quote a post's, event's or goal's title are said again from the
//! names around them, looked up here so a draft from either backend gets the same words.

use serde_json::Value;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::dispatch::Draft;
use crate::types::Type;

/// What a hidden recipient's push says in place of the draft's title.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Said {
    /// The draft's title names people and places only, or says nothing anyone wrote: kept.
    Keep,
    /// Said again from the names around it.
    Title(String),
    /// The post, event or goal it's about is gone: no push at all, for anyone (the design lead, #541).
    Gone,
}

/// Whether what the notice is about went before its push did: a post or comment deleted (they're soft-deleted, so
/// their rows stay), an event or goal gone, a reminder for a cancelled event. Asked when the push is queued and again
/// just before it's sent (the code review on #541); either way it sends nothing.
///
/// # Errors
/// The database's.
#[allow(clippy::too_many_lines)] // every type listed on purpose (the code review): a new one must be decided here
pub(crate) async fn gone(
    conn: &mut PgConnection,
    kind: Type,
    data: &Value,
    dedup_key: &str,
) -> Result<bool, sqlx::Error> {
    let id = |key: &str| data.get(key).and_then(Value::as_str).and_then(|s| Uuid::parse_str(s).ok());
    let post_gone = |post: Uuid| {
        sqlx::query_scalar!(
            r#"SELECT NOT EXISTS (SELECT 1 FROM forum.posts WHERE id = $1 AND status = 'PUBLISHED' AND deleted_at IS NULL) AS "gone!""#,
            post
        )
    };
    Ok(match kind {
        Type::NewPost => match id("postId") {
            Some(post) => post_gone(post).fetch_one(&mut *conn).await?,
            None => false,
        },
        Type::NewComment | Type::NewReply => {
            if let Some(post) = id("postId")
                && post_gone(post).fetch_one(&mut *conn).await?
            {
                return Ok(true);
            }
            // The comment itself, named by the key (NEW_COMMENT:<commentId>, NEW_REPLY:<commentId>)
            match dedup_key.split_once(':').and_then(|(_, c)| Uuid::parse_str(c).ok()) {
                Some(comment) => {
                    sqlx::query_scalar!(
                        r#"SELECT NOT EXISTS (SELECT 1 FROM forum.comments WHERE id = $1 AND deleted_at IS NULL) AS "gone!""#,
                        comment
                    )
                    .fetch_one(&mut *conn)
                    .await?
                }
                None => false,
            }
        }
        Type::EventScheduled
        | Type::EventUpdated
        | Type::EventCancelled
        | Type::EventReminder
        | Type::EventHostChanged => {
            match id("eventId") {
                Some(event) => {
                    let status = sqlx::query_scalar!("SELECT status FROM calendar.events WHERE id = $1", event)
                        .fetch_optional(&mut *conn)
                        .await?;
                    match status {
                        None => true,
                        // A reminder for an event that won't happen (the code review on #541)
                        Some(status) => kind == Type::EventReminder && status == "CANCELLED",
                    }
                }
                None => false,
            }
        }
        Type::GoalDueSoon => match id("goalId") {
            Some(goal) => {
                sqlx::query_scalar!(r#"SELECT NOT EXISTS (SELECT 1 FROM goals.goals WHERE id = $1) AS "gone!""#, goal)
                    .fetch_one(&mut *conn)
                    .await?
            }
            None => false,
        },
        // #1096: a reply or quote taken back, a post of mine gone, or a repost withdrawn: nothing to push
        Type::CommunityReply | Type::CommunityRepost => {
            let mut gone = false;
            for post in [id("postId"), id("byPostId")].into_iter().flatten() {
                gone |= sqlx::query_scalar!(
                    r#"SELECT NOT EXISTS (SELECT 1 FROM community.posts WHERE id = $1 AND deleted_at IS NULL
                                          AND hidden_at IS NULL) AS "gone!""#,
                    post
                )
                .fetch_one(&mut *conn)
                .await?;
            }
            gone
        }
        _ => false,
    })
}

/// The title shown instead of the draft's when message text is hidden, looked up at push time.
///
/// # Errors
/// The database's.
#[allow(clippy::too_many_lines)] // every type listed on purpose (the code review): a new one must be decided here
pub(crate) async fn title(conn: &mut PgConnection, draft: &Draft, actor: Option<Uuid>) -> Result<Said, sqlx::Error> {
    let id = |key: &str| draft.data.get(key).and_then(Value::as_str).and_then(|s| Uuid::parse_str(s).ok());
    Ok(match draft.kind {
        Type::NewPost => {
            let place = match id("postId") {
                Some(post) => match sqlx::query!(
                    // #1422 (the design lead): the channel, the same place as NT-T3's stored title; its space if the
                    // channel row is gone, never a silent push
                    r#"SELECT c.name AS club, coalesce(ch.name, s.name) AS "space!" FROM forum.posts p
                       JOIN club.clubs c ON c.id = p.club_id JOIN space.spaces s ON s.id = p.space_id
                       LEFT JOIN space.channels ch ON ch.id = p.channel_id WHERE p.id = $1"#,
                    post
                )
                .fetch_optional(&mut *conn)
                .await?
                {
                    Some(r) => Some(format!(" in {} › {}", r.club, r.space)),
                    None => return Ok(Said::Gone),
                },
                None => None,
            };
            let name = name(conn, actor, place.is_some()).await?;
            Said::Title(format!("{name} posted{}", place.unwrap_or_default()))
        }
        Type::NewComment => {
            let club = match id("postId") {
                Some(post) => match sqlx::query_scalar!(
                    "SELECT c.name FROM forum.posts p JOIN club.clubs c ON c.id = p.club_id WHERE p.id = $1",
                    post
                )
                .fetch_optional(&mut *conn)
                .await?
                {
                    Some(club) => Some(format!(" in {club}")),
                    None => return Ok(Said::Gone),
                },
                None => None,
            };
            let name = name(conn, actor, club.is_some()).await?;
            Said::Title(format!("{name} commented on your post{}", club.unwrap_or_default()))
        }
        Type::EventScheduled
        | Type::EventUpdated
        | Type::EventCancelled
        | Type::EventReminder
        | Type::EventHostChanged => {
            let event = match id("eventId") {
                Some(event) => match sqlx::query!(
                    "SELECT c.name AS club, e.starts_at FROM calendar.events e JOIN club.clubs c ON c.id = e.club_id
                     WHERE e.id = $1",
                    event
                )
                .fetch_optional(&mut *conn)
                .await?
                {
                    Some(found) => Some(found),
                    None => return Ok(Said::Gone),
                },
                // A safety net: every event notice names its event
                None => None,
            };
            let club = event.as_ref().map_or_else(String::new, |e| format!(" in {}", e.club));
            let at = |pattern: &str| event.as_ref().map(|e| lisbon(e.starts_at, pattern));
            Said::Title(match (draft.kind, at("%a %-d %b, %H:%M"), at("%H:%M")) {
                (Type::EventScheduled, Some(when), _) => format!("New event{club} on {when}"),
                (Type::EventScheduled, None, _) => format!("New event{club}"),
                (Type::EventUpdated, Some(when), _) => format!("An event{club} changed ({when})"),
                (Type::EventUpdated, None, _) => format!("An event{club} changed"),
                (Type::EventCancelled, Some(when), _) => format!("An event{club} was cancelled ({when})"),
                (Type::EventCancelled, None, _) => format!("An event{club} was cancelled"),
                (Type::EventHostChanged, Some(when), _) => format!("You're now hosting an event{club} ({when})"),
                (Type::EventHostChanged, None, _) => format!("You're now hosting an event{club}"),
                (_, _, Some(time)) => format!("An event{club} starts at {time}"),
                _ => format!("An event{club} starts soon"),
            })
        }
        // NT-T6 (the design lead): #1422's quiet pattern, the club only, sent on the day
        Type::GoalDueSoon => match id("goalId") {
            Some(goal) => match sqlx::query_scalar!(
                "SELECT c.name FROM goals.goals g JOIN club.clubs c ON c.id = g.club_id WHERE g.id = $1",
                goal
            )
            .fetch_optional(&mut *conn)
            .await?
            {
                Some(club) => Said::Title(format!("A goal item in {club} is due today")),
                None => Said::Gone,
            },
            None => Said::Title("A goal item is due today".to_owned()),
        },
        Type::SupportTicketReplied => {
            let ticket = draft.data.get("ticket").and_then(Value::as_str);
            Said::Title(ticket.map_or_else(
                || "The Clubroom team answered your request".to_owned(),
                |t| format!("The Clubroom team answered your request {t}"),
            ))
        }
        // HR-8 (#1422): the request's own title never reaches a lock screen
        Type::SupportTicketReceived => {
            let ticket = draft.data.get("ticket").and_then(Value::as_str);
            Said::Title(ticket.map_or_else(|| "We got your request".to_owned(), |t| format!("We got your request {t}")))
        }
        // Names, places and Clubroom's own words only. Listed one by one, so a new type doesn't compile until someone
        // decides what its lock screen says.
        Type::ClubCreationSubmitted
        | Type::ClubApproved
        | Type::ClubRejected
        | Type::ClubArchived
        | Type::ClubRestored // #1206: Clubroom's own words about the club
        | Type::ClubArchivedClosed
        | Type::ClubRevivalRequested
        | Type::ClubRevived
        | Type::JoinRequestReceived
        | Type::JoinRequestDecided
        | Type::OwnershipInvitationReceived
        | Type::OwnershipChanged
        | Type::NewReply
        | Type::SupportTicketUpdated
        | Type::SupportTicketClosed
        | Type::AccessTokenExpiring
        | Type::TwoFactorReset
        | Type::SignInMethodChanged
        | Type::SignInPaused // #1165: Clubroom's own words
        | Type::PasswordResetLink
        | Type::SignInLink
        | Type::AccessRestored
        | Type::AccessRemoved // #1399: Clubroom's own words
        | Type::AdminPasswordReset // #1880: Clubroom's own words
        | Type::AccountMerged
        | Type::ClubroomNameAssigned
        | Type::FtLoginShownAgain
        | Type::FtLoginHiddenByAdmin
        | Type::FtLoginShownByAdmin
        | Type::ProfilePictureRemoved
        | Type::TwoFactorLockouts
        | Type::ReportReceived
        | Type::ReportHandled
        | Type::ReportDismissed
        | Type::ReportWaiting
        | Type::FriendRequestReceived
        | Type::FriendRequestAccepted
        | Type::NewDirectMessage
        | Type::DirectMessageMention
        | Type::CommunityContentRemoved
        | Type::CommunityContentRestored // the topic only, never what was said
        | Type::CommunityRulesUpdated
        | Type::CommunityReply // names and a topic only
        | Type::CommunityRepost
        | Type::GroupInvited
        | Type::GroupRemoved
        | Type::FortyTwoAppRejected // #1363: an admin notice, never pushed
        | Type::CalendarLinkChanged // R9V-6: Clubroom's own words
        | Type::EmailConfirmationLink // #1338: by email only, never pushed
        | Type::EmailAddressInUse
        | Type::InviteLinkTurnedOff // #1486: our own words, never pushed
        | Type::ClubMembershipRemoved // #1142: told in the bell and by email, never pushed
        | Type::ClubRolesChanged // #1070: Clubroom's own words
        | Type::AccountDisabled
        | Type::AdminRightsChanged => Said::Keep, // R9A-10/11: for admins; its title names no message
    })
}

/// #1422: whether the push never carries the body, whatever "Show message text in push" says; the bell and email
/// keep it: an admin change's reason (the code review, R9A-10/11), and what a moderator removed or the team answered
/// (NM-4), whoever might be looking at the phone.
pub(crate) const fn never_body(kind: Type) -> bool {
    matches!(kind, Type::AdminRightsChanged | Type::CommunityContentRemoved | Type::SupportTicketReplied)
}

/// Whether the body goes entirely when hidden: an event's (its place and words) and a help reply's.
pub(crate) const fn drops_body(kind: Type) -> bool {
    matches!(
        kind,
        Type::EventScheduled
            | Type::EventUpdated
            | Type::EventCancelled
            | Type::EventReminder
            | Type::EventHostChanged
            | Type::SupportTicketReplied
    )
}

/// Who did it: "Deleted account" once their account is gone, or "Someone" when the place is gone too.
async fn name(conn: &mut PgConnection, actor: Option<Uuid>, place_known: bool) -> Result<String, sqlx::Error> {
    let found = match actor {
        Some(actor) => {
            sqlx::query_scalar!("SELECT display_name FROM identity.users WHERE id = $1", actor)
                .fetch_optional(conn)
                .await?
        }
        None => None,
    };
    Ok(found.unwrap_or_else(|| if place_known { "Deleted account" } else { "Someone" }.to_owned()))
}

/// In Lisbon's time, as the app shows "your time" (TZ-1): no zone named.
fn lisbon(at: OffsetDateTime, pattern: &str) -> String {
    jiff::Timestamp::from_second(at.unix_timestamp())
        .ok()
        .and_then(|t| jiff::tz::TimeZone::get("Europe/Lisbon").ok().map(|z| t.to_zoned(z)))
        .map_or_else(String::new, |z| z.strftime(pattern).to_string())
}

/// HR-8 (#1422): support notices push Clubroom's own words whatever "Show message text in push" says.
pub(crate) const fn always_quiet(kind: Type) -> bool {
    matches!(kind, Type::SupportTicketReceived | Type::SupportTicketReplied)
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
