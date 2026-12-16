//! What a socket may SUBSCRIBE to, by Java's exact patterns (`TopicAccess` and its `SubscriptionAuthorizer`s): a
//! person's own `/user/queue/…`, and five topic shapes. Anything else is refused: the list fails closed.

use uuid::Uuid;

/// A destination the gateway knows. Its access rule is in [`crate::access`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Destination {
    /// `/user/queue/<name>`: the socket's own person, always allowed (Spring resolves it per user).
    Own(String),
    /// `/topic/channels/{id}/messages`: a club chat channel, for who can read it.
    Chat(Uuid),
    /// `/topic/channels/{id}/posts`: a forum channel's feed, for who can read it.
    Forum(Uuid),
    /// `/topic/posts/{id}`: an open post (a deleted one too, as Java), for who can read its forum channel.
    Post(Uuid),
    /// `/topic/community/{id}/messages`: a Community room, for anyone signed in.
    Room(String),
    /// `/topic/probe`: the bridge probe, for admins.
    Probe,
}

/// Java's `[0-9a-f-]{36}`: lower-case hex and hyphens, 36 of them.
fn id_shaped(s: &str) -> bool {
    s.len() == 36 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')
}

/// An id-shaped segment that is a UUID. Java then parses it with `UUID.fromString`, and a failure refuses; the
/// hyphenated form is the only one 36 characters of that alphabet can take here, so both agree on every real id.
fn id(s: &str) -> Option<Uuid> {
    if id_shaped(s) { Uuid::try_parse(s).ok() } else { None }
}

impl Destination {
    /// The destination of a SUBSCRIBE, or None when nobody may subscribe to it.
    #[must_use]
    pub fn parse(destination: &str) -> Option<Self> {
        if destination.starts_with("/user/queue/") {
            return Some(Self::Own(destination.to_owned()));
        }
        if destination == "/topic/probe" {
            return Some(Self::Probe);
        }
        if let Some(rest) = destination.strip_prefix("/topic/channels/") {
            let (channel, what) = rest.split_once('/')?;
            let channel = id(channel)?;
            return match what {
                "messages" => Some(Self::Chat(channel)),
                "posts" => Some(Self::Forum(channel)),
                _ => None,
            };
        }
        if let Some(post) = destination.strip_prefix("/topic/posts/") {
            return id(post).map(Self::Post);
        }
        if let Some(rest) = destination.strip_prefix("/topic/community/") {
            let room = rest.strip_suffix("/messages")?;
            // RoomTopicAuthorizer only matches the shape: anyone signed in may follow any room
            return id_shaped(room).then(|| Self::Room(room.to_owned()));
        }
        None
    }
}

/// Spring's Origin check on the handshake (`setAllowedOrigins(APP_PUBLIC_URL)`): the same scheme, host and port as
/// the app's public address (case-insensitive, default ports implied, a trailing slash ignored); no Origin header
/// passes, as Spring lets a request without one through.
#[must_use]
pub fn origin_allowed(origin: Option<&str>, public_url: &str) -> bool {
    match origin {
        None => true,
        Some(origin) => match (site(origin), site(public_url)) {
            (Some(a), Some(b)) => a == b,
            _ => false,
        },
    }
}

/// (scheme, host, port) of an absolute http(s) address.
fn site(address: &str) -> Option<(String, String, u16)> {
    let address = address.trim().trim_end_matches('/');
    let (scheme, rest) = address.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let default = match scheme.as_str() {
        "https" => 443,
        "http" => 80,
        _ => return None,
    };
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    // a bracketed IPv6 host keeps its colons; otherwise a last ":digits" is the port
    let (host, port) = match authority.rfind(':') {
        Some(i)
            if !authority[i..].contains(']') && (authority.starts_with('[') || authority.matches(':').count() == 1) =>
        {
            (&authority[..i], authority[i + 1..].parse().ok()?)
        }
        _ => (authority, default),
    };
    Some((scheme, host.to_ascii_lowercase(), port))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0193b2a4-5c6d-7e8f-9a0b-1c2d3e4f5a6b";

    #[test]
    fn javas_five_topics_and_own_queues_are_known() {
        let id = Uuid::try_parse(ID).unwrap();
        assert_eq!(Destination::parse(&format!("/topic/channels/{ID}/messages")), Some(Destination::Chat(id)));
        assert_eq!(Destination::parse(&format!("/topic/channels/{ID}/posts")), Some(Destination::Forum(id)));
        assert_eq!(Destination::parse(&format!("/topic/posts/{ID}")), Some(Destination::Post(id)));
        assert_eq!(
            Destination::parse(&format!("/topic/community/{ID}/messages")),
            Some(Destination::Room(ID.to_owned()))
        );
        assert_eq!(Destination::parse("/topic/probe"), Some(Destination::Probe));
        assert_eq!(
            Destination::parse("/user/queue/notifications"),
            Some(Destination::Own("/user/queue/notifications".into()))
        );
        assert_eq!(Destination::parse("/user/queue/anything"), Some(Destination::Own("/user/queue/anything".into())));
    }

    #[test]
    fn everything_else_is_refused() {
        for refused in [
            "/topic/unknown",
            "/topic/probe/x",
            "/topic/channels/*/messages",
            "/topic/channels/**",
            &format!("/topic/channels/{ID}/messages/x"),
            &format!("/topic/channels/{ID}/other"),
            &format!("/topic/channels/{}/messages", ID.to_uppercase()), // Java's pattern is lower-case only
            "/topic/channels/not-a-uuid/messages",
            &format!("/topic/posts/{ID}/x"),
            "/topic/community/short/messages",
            &format!("/topic/community/{ID}"),
            "/queue/notifications",
            "/user/topic/x",
            "/app/x",
            "",
        ] {
            assert_eq!(Destination::parse(refused), None, "{refused}");
        }
    }

    #[test]
    fn a_room_needs_only_the_shape_as_in_java() {
        let shaped = "------------------------------------";
        assert_eq!(
            Destination::parse(&format!("/topic/community/{shaped}/messages")),
            Some(Destination::Room(shaped.into()))
        );
    }

    #[test]
    fn the_origin_is_the_apps_own_or_none() {
        let app = "https://clubroom.example";
        assert!(origin_allowed(None, app));
        assert!(origin_allowed(Some("https://clubroom.example"), app));
        assert!(origin_allowed(Some("https://Clubroom.Example/"), app));
        assert!(origin_allowed(Some("https://clubroom.example:443"), app));
        assert!(!origin_allowed(Some("http://clubroom.example"), app), "another scheme");
        assert!(!origin_allowed(Some("https://clubroom.example:8443"), app), "another port");
        assert!(!origin_allowed(Some("https://evil.example"), app));
        assert!(!origin_allowed(Some("https://clubroom.example.evil.example"), app));
        assert!(!origin_allowed(Some("null"), app));
        assert!(origin_allowed(Some("http://localhost:8080"), "http://localhost:8080/"));
        assert!(!origin_allowed(Some("http://localhost:8081"), "http://localhost:8080"));
        assert!(origin_allowed(Some("http://[::1]:8080"), "http://[::1]:8080"));
        assert!(!origin_allowed(Some("http://[::1]:8081"), "http://[::1]:8080"));
        assert!(!origin_allowed(Some("http://clubroom.example:x"), "http://clubroom.example"));
    }
}
