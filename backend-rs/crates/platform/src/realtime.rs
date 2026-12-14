//! Pushes to browsers, through the Redis channel the Java backend's STOMP relay listens on (`vclubroom:rt`), in its
//! wire format, so Java delivers them unchanged until the gateway moves (E61-S10):
//!
//! ```json
//! {"kind": "TOPIC", "destination": "/topic/…", "envelope": {"type": "post.created", "payload": {…}, "sentAt": "…", "id": "…"}}
//! {"kind": "USER", "userId": "…", "destination": "/queue/…", "envelope": {…}}
//! ```
//!
//! Two ways to push:
//! - [`queue`]: a push about a state change, written to the outbox in the change's transaction. It leaves only if
//!   the change commits, at least once; its envelope carries the outbox row's id (`id`, an addition to Java's
//!   envelope), so a client can drop a repeat. [`deliver`] is the outbox handler that sends it.
//! - [`publish`]: from an outbox handler that pushes as part of its work, with the row's id.
//! - [`publish_ephemeral`]: typing indicators, presence pings. Straight to Redis: may be lost, never rolled back.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::kv::ConnectionManager;
use crate::outbox::{self, Delivery, Failure, Target};

/// The outbox kind of a queued push.
pub const KIND: &str = "realtime.push";

/// The Redis channel (`APP_REALTIME_REDIS_CHANNEL`, Java's `app.realtime.redis-channel`; default `vclubroom:rt`).
#[must_use]
pub fn channel_from_vars(var: impl Fn(&str) -> Option<String>) -> String {
    var("APP_REALTIME_REDIS_CHANNEL").unwrap_or_else(|| "vclubroom:rt".to_owned())
}

/// Who receives a push.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Audience {
    /// Everyone subscribed to a topic (`/topic/…`): the payload must not depend on who is looking.
    Topic(String),
    /// One person's sessions, at a destination relative to `/user` (`/queue/notifications`).
    User { user_id: Uuid, destination: String },
    /// #1334: everyone who has `topic` open right now (on any relay instance), each on their own `destination`
    /// (relative to `/user`), except `except`: for what some readers must not get (blocks) or only open screens need
    /// (typing). The topic's subscription check already decided who may be on it; the relay resolves who is.
    Subscribers { topic: String, except: Vec<Uuid>, destination: String },
}

/// A push: its audience, its `type`, and its payload.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Push {
    pub audience: Audience,
    #[serde(rename = "type")]
    pub kind: String,
    pub payload: Value,
}

impl Push {
    #[must_use]
    pub fn to_topic(destination: impl Into<String>, kind: impl Into<String>, payload: Value) -> Self {
        Self { audience: Audience::Topic(destination.into()), kind: kind.into(), payload }
    }

    /// To the people with `topic` open, but not `except`, on their own `destination` (#1334).
    #[must_use]
    pub fn to_subscribers_of(
        topic: impl Into<String>,
        except: impl IntoIterator<Item = Uuid>,
        destination: impl Into<String>,
        kind: impl Into<String>,
        payload: Value,
    ) -> Self {
        let mut except: Vec<Uuid> = except.into_iter().collect();
        except.sort_unstable();
        except.dedup();
        Self {
            audience: Audience::Subscribers { topic: topic.into(), except, destination: destination.into() },
            kind: kind.into(),
            payload,
        }
    }

    #[must_use]
    pub fn to_user(user_id: Uuid, destination: impl Into<String>, kind: impl Into<String>, payload: Value) -> Self {
        Self { audience: Audience::User { user_id, destination: destination.into() }, kind: kind.into(), payload }
    }

    /// What the relay reads. `sentAt` as Java writes an `Instant`: UTC, `Z`, as many fractional digits as it has.
    #[must_use]
    pub fn wire(&self, id: Option<Uuid>, sent_at: OffsetDateTime) -> Value {
        let sent_at = crate::instant::format(sent_at);
        let mut envelope = json!({ "type": self.kind, "payload": self.payload, "sentAt": sent_at });
        if let Some(id) = id {
            envelope["id"] = json!(id);
        }
        match &self.audience {
            Audience::Topic(destination) => {
                json!({ "kind": "TOPIC", "destination": destination, "envelope": envelope })
            }
            Audience::User { user_id, destination } => {
                json!({ "kind": "USER", "userId": user_id, "destination": destination, "envelope": envelope })
            }
            // Java's wire: the except list as sorted strings.
            Audience::Subscribers { topic, except, destination } => json!({
                "kind": "SUBSCRIBERS",
                "topic": topic,
                "except": except.iter().map(Uuid::to_string).collect::<Vec<_>>(),
                "destination": destination,
                "envelope": envelope,
            }),
        }
    }
}

/// Queues a push in the change's transaction. It's sent after the commit by [`deliver`].
pub async fn queue(tx: &mut PgConnection, push: &Push) -> Result<Uuid, sqlx::Error> {
    let payload = serde_json::to_value(push).unwrap_or(Value::Null);
    outbox::append(tx, Target::Rust, KIND, &payload).await
}

/// The outbox handler for [`KIND`]: sends the push with the row's id. A repeat sends the same id.
pub async fn deliver(redis: &mut ConnectionManager, channel: &str, delivery: &Delivery) -> Result<(), Failure> {
    let push: Push = serde_json::from_value(delivery.payload.clone())
        .map_err(|e| Failure::Dead(format!("not a realtime push: {e}")))?;
    publish(redis, channel, &push, delivery.id).await.map_err(|e| Failure::Retry(format!("Redis: {e}")))
}

/// Sends a push from an outbox handler, with the delivery's row id: a repeat delivery sends the same id.
pub async fn publish(redis: &mut ConnectionManager, channel: &str, push: &Push, id: Uuid) -> redis::RedisResult<()> {
    send(redis, channel, push, Some(id)).await
}

/// A push that may be lost and is never rolled back: typing, presence pings. Never for a state change.
pub async fn publish_ephemeral(redis: &mut ConnectionManager, channel: &str, push: &Push) -> redis::RedisResult<()> {
    send(redis, channel, push, None).await
}

async fn send(redis: &mut ConnectionManager, channel: &str, push: &Push, id: Option<Uuid>) -> redis::RedisResult<()> {
    let message = push.wire(id, OffsetDateTime::now_utc()).to_string();
    redis::cmd("PUBLISH").arg(channel).arg(message).query_async::<i64>(redis).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use futures_util::StreamExt as _;

    use super::*;
    use crate::testing;

    fn at(nanos: i128) -> OffsetDateTime {
        OffsetDateTime::from_unix_timestamp_nanos(1_796_000_000_000_000_000 + nanos).unwrap()
    }

    #[test]
    fn the_wire_is_javas() {
        let id = Uuid::parse_str("0193b2c4-0000-7000-8000-000000000001").unwrap();
        let topic = Push::to_topic("/topic/probe", "probe.pong", json!({"nonce": "n"}));
        assert_eq!(
            topic.wire(Some(id), at(483_000_000)),
            json!({"kind": "TOPIC", "destination": "/topic/probe", "envelope": {
                "type": "probe.pong", "payload": {"nonce": "n"}, "sentAt": "2026-11-30T00:53:20.483Z", "id": id}})
        );
        let user = Push::to_user(id, "/queue/notifications", "notification.created", json!({}));
        let wire = user.wire(None, at(0));
        assert_eq!(wire["kind"], "USER");
        assert_eq!(wire["userId"], id.to_string());
        assert_eq!(wire["envelope"]["sentAt"], "2026-11-30T00:53:20Z");
        assert!(wire["envelope"].get("id").is_none());
    }

    /// #1334: Java's SUBSCRIBERS wire, the except list sorted.
    #[test]
    fn the_subscribers_wire_is_javas() {
        let (a, b) = (Uuid::from_u128(2), Uuid::from_u128(1));
        let push =
            Push::to_subscribers_of("/topic/channels/c/chat", [a, b, a], "/queue/chat", "chat.typing", json!({}));
        let wire = push.wire(None, at(0));
        assert_eq!(wire["kind"], "SUBSCRIBERS");
        assert_eq!(wire["topic"], "/topic/channels/c/chat");
        assert_eq!(wire["except"], json!([b.to_string(), a.to_string()]));
        assert_eq!(wire["destination"], "/queue/chat");
        assert_eq!(wire["envelope"]["type"], "chat.typing");
    }

    #[test]
    fn sent_at_has_as_many_digits_as_the_instant() {
        let sent = |n| Push::to_topic("/t", "x", json!({})).wire(None, at(n))["envelope"]["sentAt"].clone();
        assert_eq!(sent(123_456_000), "2026-11-30T00:53:20.123456Z");
        assert_eq!(sent(1), "2026-11-30T00:53:20.000000001Z");
    }

    #[test]
    fn a_queued_push_survives_its_round_trip_through_the_outbox() {
        let push = Push::to_user(Uuid::now_v7(), "/queue/x", "x.changed", json!({"a": [1, 2]}));
        let stored = serde_json::to_value(&push).unwrap();
        assert_eq!(serde_json::from_value::<Push>(stored).unwrap(), push);
    }

    /// A push queued in a transaction reaches the Redis channel once the outbox delivers it, and a second delivery of
    /// the same row carries the same id, so a client drops it (ARCHITECTURE.md §8).
    #[tokio::test]
    async fn a_queued_push_reaches_redis_with_its_row_id_and_a_repeat_keeps_it() {
        let Some(pool) = testing::database().await else { return };
        let Some(url) = std::env::var("TEST_REDIS_URL").ok().filter(|u| !u.is_empty()) else { return };
        let client = redis::Client::open(url.as_str()).unwrap();
        let channel = format!("test:rt:{}", Uuid::now_v7());
        let mut pubsub = client.get_async_pubsub().await.unwrap();
        pubsub.subscribe(&channel).await.unwrap();
        let mut stream = pubsub.on_message();
        let mut redis = ConnectionManager::new(client).await.unwrap();

        let mut tx = pool.begin().await.unwrap();
        let id = queue(&mut tx, &Push::to_topic("/topic/probe", "probe.pong", json!({"nonce": "n1"}))).await.unwrap();
        tx.commit().await.unwrap();
        let delivery = outbox::claim(&pool, Target::Rust, 10, Duration::from_secs(60)).await.unwrap().remove(0);
        assert_eq!((delivery.id, delivery.kind.as_str()), (id, KIND));
        deliver(&mut redis, &channel, &delivery).await.unwrap();
        deliver(&mut redis, &channel, &delivery).await.unwrap();

        for _ in 0..2 {
            let message = tokio::time::timeout(Duration::from_secs(5), stream.next()).await.unwrap().unwrap();
            let wire: Value = serde_json::from_str(&message.get_payload::<String>().unwrap()).unwrap();
            assert_eq!(wire["destination"], "/topic/probe");
            assert_eq!(wire["envelope"]["id"], id.to_string());
            assert_eq!(wire["envelope"]["payload"], json!({"nonce": "n1"}));
        }
    }

    #[tokio::test]
    async fn a_payload_that_isnt_a_push_is_a_dead_letter_before_redis_is_touched() {
        let unreachable = crate::kv::RedisConfig { host: "127.0.0.1".to_owned(), port: 1 };
        let mut redis = crate::kv::connect_lazy(&unreachable, Duration::from_millis(100)).unwrap();
        let d = Delivery { id: Uuid::now_v7(), kind: KIND.to_owned(), payload: json!({"nope": 1}), attempt: 1 };
        assert!(matches!(deliver(&mut redis, "c", &d).await, Err(Failure::Dead(_))));
        let fine = Push::to_topic("/t", "x", json!({}));
        let d = Delivery { payload: serde_json::to_value(fine).unwrap(), ..d };
        assert!(matches!(deliver(&mut redis, "c", &d).await, Err(Failure::Retry(_))), "Redis down: try later");
    }
}
