//! Who may open a socket, and what they may subscribe to: Java's Spring Security on the handshake, and its
//! `SubscriptionAuthorizer`s (`ChatTopicAuthorizer`, `ForumTopicAuthorizer`, `RoomTopicAuthorizer`,
//! `ProbeTopicAuthorizer`), asked again before pushes as Java's `LiveAccessInterceptor` does.

use clubs::Actor;
use clubs::spaces::ChannelKind;
use platform::http::caller::Caller;
use platform::http::problem::EdgeError;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::destinations::Destination;

/// The person a socket is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Person {
    pub user: Uuid,
    /// An administrator who may act as one now (false while held back until their second factor is set up, as
    /// Java's demoted principal).
    pub admin: bool,
}

impl Person {
    #[must_use]
    pub fn actor(self) -> Actor {
        Actor { user: self.user, admin: self.admin }
    }
}

/// The handshake's verdict on whoami's answer: a signed-in browser session only.
///
/// # Errors
/// - 401 `SESSION_ENDED` without a session (a token too: Java's token chain covers `/api/` only, so a token
///   reaches `/ws` as no session at all);
/// - 401 `TWO_FACTOR_REQUIRED` while the second factor is pending;
/// - 401 as the API answers a login the update ended (#1610);
/// - 403 `PASSWORD_CHANGE_REQUIRED` on a temporary password: a deliberate difference (#598 F5; Java lets it open
///   /ws): the password was set by an administrator and others know it, so live messages wait for the change.
pub fn admit(caller: &Caller) -> Result<Person, EdgeError> {
    match caller {
        Caller::Session { user, admin, .. } => Ok(Person { user: user.0, admin: *admin }),
        Caller::SecondFactorPending { .. } => Err(EdgeError::SecondFactorPending),
        Caller::PasswordChangeRequired { .. } => Err(EdgeError::PasswordChangeRequired),
        Caller::EndedByUpdate => Err(EdgeError::SessionEndedByUpdate),
        Caller::Anonymous | Caller::Token { .. } | Caller::InvalidToken => Err(EdgeError::Unauthenticated),
    }
}

/// Whether this person may read this destination now. Fails closed: a channel or post that isn't there, or a
/// database error, is a no.
///
/// # Errors
/// The database's (the caller refuses).
pub async fn may_read(conn: &mut PgConnection, person: Person, destination: &Destination) -> Result<bool, sqlx::Error> {
    if let Some(known) = known_without_asking(person, destination) {
        return Ok(known);
    }
    Ok(match destination {
        Destination::Own(_) | Destination::Room(_) | Destination::Probe => unreachable!("known without asking"),
        Destination::Chat(channel) => readable(conn, *channel, person, ChannelKind::Chat).await?,
        Destination::Forum(channel) => readable(conn, *channel, person, ChannelKind::Forum).await?,
        Destination::Post(post) => {
            // Java's `posts.findById`: a deleted post too; its channel decides
            let channel = sqlx::query_scalar!("SELECT channel_id FROM forum.posts WHERE id = $1", post)
                .fetch_optional(&mut *conn)
                .await?;
            match channel {
                Some(channel) => readable(conn, channel, person, ChannelKind::Forum).await?,
                None => false,
            }
        }
    })
}

/// The verdicts that need no database: one's own queue and a Community room (anyone signed in), the probe (admins).
#[must_use]
pub fn known_without_asking(person: Person, destination: &Destination) -> Option<bool> {
    match destination {
        Destination::Own(_) | Destination::Room(_) => Some(true),
        Destination::Probe => Some(person.admin),
        Destination::Chat(_) | Destination::Forum(_) | Destination::Post(_) => None,
    }
}

async fn readable(
    conn: &mut PgConnection,
    channel: Uuid,
    person: Person,
    kind: ChannelKind,
) -> Result<bool, sqlx::Error> {
    Ok(clubs::spaces::channel(conn, channel, person.actor()).await?.is_some_and(|c| c.is(kind) && c.can_read))
}

#[cfg(test)]
mod tests {
    use platform::http::caller::Caller;

    use super::*;

    #[test]
    fn only_a_signed_in_session_opens_a_socket() {
        let user = "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa".parse().unwrap();
        let session = Caller::Session { user, admin: true, admin_held_back: false };
        assert_eq!(admit(&session), Ok(Person { user: user.0, admin: true }));
        let held = Caller::Session { user, admin: false, admin_held_back: true };
        assert_eq!(admit(&held), Ok(Person { user: user.0, admin: false }), "a held-back admin is a member here");
        assert_eq!(admit(&Caller::Anonymous), Err(EdgeError::Unauthenticated));
        assert_eq!(admit(&Caller::InvalidToken), Err(EdgeError::Unauthenticated));
        assert_eq!(admit(&Caller::SecondFactorPending { user }), Err(EdgeError::SecondFactorPending));
        assert_eq!(admit(&Caller::PasswordChangeRequired { user }), Err(EdgeError::PasswordChangeRequired));
        assert_eq!(admit(&Caller::EndedByUpdate), Err(EdgeError::SessionEndedByUpdate));
    }
}
