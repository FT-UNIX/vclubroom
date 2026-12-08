//! What this service does with the outbox rows addressed to it (ARCHITECTURE.md §8): one `match` on the kind, no
//! registrations. Each area adds its kinds here as it moves.

use platform::db::PgPool;
use platform::kv::ConnectionManager;
use platform::outbox::{Delivery, Failure};
use platform::realtime::{self, Push};
use serde::Deserialize;
use serde_json::json;
use time::OffsetDateTime;

/// Raised here for the Java backend (`POST /api/v2-probe/events`): Java pushes to `/topic/probe` and answers with
/// [`PROBE_PONG`]. The two probes prove both directions and both realtime paths (E61-S03); they go with S12.
pub const PROBE_PING: &str = "probe.ping";
/// Raised by the Java backend for this service, in answer to [`PROBE_PING`].
pub const PROBE_PONG: &str = "probe.pong";
/// Where the probes push: administrators only (Java's `ProbeTopicAuthorizer`).
pub const PROBE_TOPIC: &str = "/topic/probe";

/// The consumer's handler.
#[derive(Clone)]
pub struct Handlers {
    pub pool: PgPool,
    pub redis: ConnectionManager,
    pub channel: String,
}

impl Handlers {
    pub async fn dispatch(&self, delivery: Delivery) -> Result<(), Failure> {
        let mut redis = self.redis.clone();
        match delivery.kind.as_str() {
            realtime::KIND => realtime::deliver(&mut redis, &self.channel, &delivery).await,
            PROBE_PONG => {
                let Probe { nonce } = serde_json::from_value(delivery.payload.clone())
                    .map_err(|e| Failure::Dead(format!("not a probe: {e}")))?;
                let push = Push::to_topic(PROBE_TOPIC, PROBE_PONG, json!({ "nonce": nonce, "from": "rust" }));
                realtime::publish(&mut redis, &self.channel, &push, delivery.id)
                    .await
                    .map_err(|e| Failure::Retry(format!("Redis: {e}")))
            }
            // One row, read by every area that ends someone's part in a club: each handler is idempotent, so a retry
            // after one of them failed runs the others again harmlessly.
            goals::events::MEMBER_LEFT => {
                let dead = |e: serde_json::Error| Failure::Dead(format!("not a member_left: {e}"));
                let retry = |e: sqlx::Error| Failure::Retry(format!("database: {e}"));
                let for_goals = serde_json::from_value(delivery.payload.clone()).map_err(dead)?;
                let for_calendar = serde_json::from_value(delivery.payload.clone()).map_err(dead)?;
                goals::events::member_left(&self.pool, for_goals).await.map_err(retry)?;
                calendar::bridge::member_left(&self.pool, for_calendar, OffsetDateTime::now_utc()).await.map_err(retry)
            }
            calendar::bridge::CLUB_ARCHIVED => {
                let archived = serde_json::from_value(delivery.payload.clone())
                    .map_err(|e| Failure::Dead(format!("not a club.archived: {e}")))?;
                calendar::bridge::club_archived(&self.pool, archived, OffsetDateTime::now_utc())
                    .await
                    .map(|_| ())
                    .map_err(|e| Failure::Retry(format!("database: {e}")))
            }
            other => Err(Failure::Dead(format!("no handler for {other}"))),
        }
    }
}

#[derive(Debug, Clone, Deserialize, serde::Serialize)]
pub struct Probe {
    pub nonce: String,
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use platform::kv::{RedisConfig, connect_lazy};
    use uuid::Uuid;

    use super::*;

    fn handlers() -> Handlers {
        let unreachable = RedisConfig { host: "127.0.0.1".to_owned(), port: 1 };
        Handlers {
            pool: platform::db::PgPool::connect_lazy("postgres://nobody@127.0.0.1:1/none").unwrap(),
            redis: connect_lazy(&unreachable, Duration::from_millis(100)).unwrap(),
            channel: "c".to_owned(),
        }
    }

    fn delivery(kind: &str, payload: serde_json::Value) -> Delivery {
        Delivery { id: Uuid::now_v7(), kind: kind.to_owned(), payload, attempt: 1 }
    }

    #[tokio::test]
    async fn unknown_kinds_and_bad_payloads_are_dead_letters_and_redis_outages_retry() {
        let h = handlers();
        assert_eq!(
            h.dispatch(delivery("nobody.knows", json!({}))).await,
            Err(Failure::Dead("no handler for nobody.knows".to_owned()))
        );
        assert!(matches!(h.dispatch(delivery(PROBE_PONG, json!({"x": 1}))).await, Err(Failure::Dead(_))));
        assert!(matches!(h.dispatch(delivery(PROBE_PONG, json!({"nonce": "n"}))).await, Err(Failure::Retry(_))));
        let left = goals::events::MEMBER_LEFT;
        assert!(matches!(h.dispatch(delivery(left, json!({"clubId": "x"}))).await, Err(Failure::Dead(_))));
    }
}
