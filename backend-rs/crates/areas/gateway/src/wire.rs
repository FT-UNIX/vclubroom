//! The pushes on Redis's realtime channel, as both backends publish them (`platform::realtime::Push::wire`, Java's
//! `RedisRealtimePublisher`): who gets it, and the envelope to hand them byte for byte.

use serde::Deserialize;
use serde_json::value::RawValue;
use uuid::Uuid;

/// Who a push is for. Destinations are as published: a topic (`/topic/…`), or a person's queue relative to `/user`
/// (`/queue/notifications`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Audience {
    /// Every socket subscribed to this topic that may still read it.
    Topic { destination: String },
    /// Every socket of this person subscribed to `/user` + destination.
    User { user: Uuid, destination: String },
    /// #1334: the people with a socket on `topic` who may still read it, except these; to each of their sockets on
    /// `/user` + destination.
    Subscribers { topic: String, except: Vec<Uuid>, destination: String },
}

/// One push: its audience, the envelope's bytes (the MESSAGE body) and the envelope's `id` when it has one (the
/// outbox row it came from; Java's pushes have none).
#[derive(Debug)]
pub struct Push {
    pub audience: Audience,
    pub envelope: Box<RawValue>,
    pub id: Option<String>,
}

/// One flat struct, matched on `kind` below: serde buffers an internally tagged enum's fields, and a buffered field
/// can't be read as a `RawValue`, which keeps the envelope's bytes as sent.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Wire {
    kind: String,
    destination: Option<String>,
    user_id: Option<Uuid>,
    topic: Option<String>,
    #[serde(default)]
    except: Vec<Uuid>,
    envelope: Box<RawValue>,
}

#[derive(Deserialize)]
struct EnvelopeId {
    #[serde(default)]
    id: Option<String>,
}

/// Reads one channel message.
///
/// # Errors
/// Not a push (malformed JSON, an unknown kind, a missing field): the gateway logs it and drops it, as Java's relay.
pub fn parse(message: &[u8]) -> Result<Push, serde_json::Error> {
    use serde::de::Error as _;
    fn field<T>(v: Option<T>, name: &'static str) -> Result<T, serde_json::Error> {
        v.ok_or_else(|| serde_json::Error::missing_field(name))
    }
    let wire = serde_json::from_slice::<Wire>(message)?;
    let audience = match wire.kind.as_str() {
        "TOPIC" => Audience::Topic { destination: field(wire.destination, "destination")? },
        "USER" => Audience::User {
            user: field(wire.user_id, "userId")?,
            destination: field(wire.destination, "destination")?,
        },
        "SUBSCRIBERS" => Audience::Subscribers {
            topic: field(wire.topic, "topic")?,
            except: wire.except,
            destination: field(wire.destination, "destination")?,
        },
        other => return Err(serde_json::Error::unknown_variant(other, &["TOPIC", "USER", "SUBSCRIBERS"])),
    };
    let envelope = wire.envelope;
    let id = serde_json::from_str::<EnvelopeId>(envelope.get())?.id;
    Ok(Push { audience, envelope, id })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_three_kinds_read_and_the_envelope_stays_as_sent() {
        let topic = parse(
            br#"{"kind":"TOPIC","destination":"/topic/probe","envelope":{"type":"probe.pong","payload":{"nonce":"n"},"sentAt":"2026-11-30T00:53:20.483Z","id":"0193b2c4-0000-7000-8000-000000000001"}}"#,
        )
        .unwrap();
        assert_eq!(topic.audience, Audience::Topic { destination: "/topic/probe".into() });
        assert_eq!(
            topic.envelope.get(),
            r#"{"type":"probe.pong","payload":{"nonce":"n"},"sentAt":"2026-11-30T00:53:20.483Z","id":"0193b2c4-0000-7000-8000-000000000001"}"#
        );
        assert_eq!(topic.id.as_deref(), Some("0193b2c4-0000-7000-8000-000000000001"));

        let user = parse(
            br#"{"kind":"USER","userId":"00000000-0000-0000-0000-000000000001","destination":"/queue/notifications","envelope":{"type":"x","payload":{},"sentAt":"2026-11-30T00:53:20Z"}}"#,
        )
        .unwrap();
        assert_eq!(
            user.audience,
            Audience::User { user: Uuid::from_u128(1), destination: "/queue/notifications".into() }
        );
        assert_eq!(user.id, None, "Java's pushes carry no id");

        let some = parse(
            br#"{"kind":"SUBSCRIBERS","topic":"/topic/channels/c/messages","except":["00000000-0000-0000-0000-000000000002"],"destination":"/queue/chat","envelope":{"type":"chat.typing","payload":{},"sentAt":"2026-11-30T00:53:20Z"}}"#,
        )
        .unwrap();
        assert_eq!(
            some.audience,
            Audience::Subscribers {
                topic: "/topic/channels/c/messages".into(),
                except: vec![Uuid::from_u128(2)],
                destination: "/queue/chat".into()
            }
        );
    }

    #[test]
    fn anything_else_is_not_a_push() {
        for bad in [
            &b"not json"[..],
            br#"{"kind":"OTHER","destination":"/x","envelope":{}}"#,
            br#"{"kind":"TOPIC","envelope":{}}"#,
            br#"{"kind":"USER","userId":"nope","destination":"/q","envelope":{}}"#,
            br#"{"destination":"/x","envelope":{}}"#,
        ] {
            assert!(parse(bad).is_err(), "{}", String::from_utf8_lossy(bad));
        }
    }
}
