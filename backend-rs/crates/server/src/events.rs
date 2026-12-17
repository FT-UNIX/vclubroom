//! What this service does with the outbox rows addressed to it (ARCHITECTURE.md §8): one `match` on the kind, no
//! registrations. Each area adds its kinds here as it moves.

use platform::db::PgPool;
use platform::kv::ConnectionManager;
use platform::outbox::{Delivery, Failure};
use platform::realtime::{self, Push};
use platform::storage::PublicFiles;
use serde::Deserialize;
use serde::de::DeserializeOwned;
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
    /// Where public files are served from: the club cards store their images' paths.
    pub files: PublicFiles,
    /// `OUTBOX_MAX_ATTEMPTS`: on its last try, a failed notice carrying a login or reset link is deleted (#1543).
    pub max_attempts: i32,
}

/// A row's payload as `T`: a dead letter when it isn't one, as a retry can't fix it.
fn payload<T: DeserializeOwned>(delivery: &Delivery) -> Result<T, Failure> {
    serde_json::from_value(delivery.payload.clone()).map_err(|e| Failure::Dead(format!("not a {}: {e}", delivery.kind)))
}

/// Who an `identity.signed_out` is about (the rest is the push service's).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignedOut {
    user_id: uuid::Uuid,
}

/// A database error: the row is tried again later.
#[allow(clippy::needless_pass_by_value)] // for map_err
fn retry(e: sqlx::Error) -> Failure {
    Failure::Retry(format!("database: {e}"))
}

impl Handlers {
    /// #1825: "finished Robot arm" in the club's chat, as Java's `GoalChatAnnouncements` said it; once per goal and
    /// person (its nonce), so a retry says nothing again.
    async fn goal_finished(&self, delivery: &Delivery) -> Result<(), Failure> {
        let finished: goals::events::Finished = payload(delivery)?;
        let (body, nonce_name) = finished.announcement();
        let line = messages::chat::messages::Announcement {
            club: finished.club_id,
            about: finished.by,
            kind: goals::events::GOAL_FINISHED,
            body,
            nonce_name,
        };
        let files = messages::views::Files { public: &self.files, objects: None };
        let mut tx = self.pool.begin().await.map_err(retry)?;
        match messages::chat::messages::announce(&mut tx, files, &line, OffsetDateTime::now_utc()).await {
            Ok(()) => tx.commit().await.map_err(retry),
            Err(messages::Error::Db(e)) => Err(retry(e)),
            Err(e) => Err(Failure::Dead(format!("goal finished: {e:?}"))),
        }
    }

    /// #1215 (MO-4): a disabled account's forum posts and Community posts and room messages (when asked; #1773: their
    /// reports decided with them), and hosted events; all idempotent.
    async fn account_disabled(&self, delivery: &Delivery) -> Result<(), Failure> {
        let disabled: posts::bridge::AccountDisabled = payload(delivery)?;
        moderation::removals::account_disabled(
            &self.pool,
            disabled.user_id,
            disabled.by,
            disabled.at,
            disabled.remove_posts_since,
        )
        .await
        .map_err(retry)?;
        posts::bridge::account_disabled(&self.pool, disabled).await.map_err(retry)?;
        calendar::bridge::account_disabled(&self.pool, payload(delivery)?, OffsetDateTime::now_utc())
            .await
            .map(|_| ())
            .map_err(retry)
    }

    /// Java's logout and session revocations (E46-S01): signed-out browsers stop getting pushes, and their sockets
    /// close (#598 F5): each gateway asks that person's sessions at once. A lost notice only waits for the gateways'
    /// 10 s sweep.
    async fn signed_out(&self, redis: &mut ConnectionManager, delivery: &Delivery) -> Result<(), Failure> {
        notify::push::signed_out(&self.pool, &payload(delivery)?).await.map_err(retry)?;
        let SignedOut { user_id } = payload(delivery)?;
        if let Err(e) = gateway::server::tell_signed_out(redis, user_id).await {
            tracing::warn!(error = %e, "couldn't tell the gateways who signed out; their sweep will find it");
        }
        Ok(())
    }

    /// One row, read by every area that ends someone's part in a club: each handler is idempotent, so a retry after
    /// one of them failed runs the others again harmlessly.
    async fn member_left(&self, delivery: &Delivery) -> Result<(), Failure> {
        let left: discovery::cards::MembersChanged = payload(delivery)?;
        goals::events::member_left(&self.pool, payload(delivery)?).await.map_err(retry)?;
        calendar::bridge::member_left(&self.pool, payload(delivery)?, OffsetDateTime::now_utc())
            .await
            .map_err(retry)?;
        discovery::cards::recount(&self.pool, left.club_id).await.map_err(retry)
    }

    /// #1226: a deleted account's memberships, goals' joins and social records go, in one transaction (Java's
    /// per-area `AccountDeletionListener`s); then the cards of the clubs it left count again. All idempotent.
    async fn account_deleted(&self, delivery: &Delivery) -> Result<(), Failure> {
        let deleted: identity::account_deletion::AccountDeleted = payload(delivery)?;
        let mut tx = self.pool.begin().await.map_err(retry)?;
        let left =
            clubs::account_deletion::account_deleted(&mut tx, deleted.user_id, deleted.at).await.map_err(retry)?;
        goals::events::account_deleted(&mut tx, deleted.user_id).await.map_err(retry)?;
        social::account_deletion::account_deleted(&mut tx, deleted.user_id).await.map_err(retry)?;
        tx.commit().await.map_err(retry)?;
        for club in left {
            discovery::cards::recount(&self.pool, club).await.map_err(retry)?;
        }
        Ok(())
    }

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
            // #1226: everything a deleted account leaves behind (Handlers::account_deleted)
            identity::account_deletion::ACCOUNT_DELETED => self.account_deleted(&delivery).await,
            goals::events::MEMBER_LEFT => self.member_left(&delivery).await,
            // #1825: a finished goal's line in the club's chat (Handlers::goal_finished)
            goals::events::FINISHED => self.goal_finished(&delivery).await,
            // #1215 (MO-4), #1773: everything a disabled account leaves behind (Handlers::account_disabled)
            posts::bridge::ACCOUNT_DISABLED => self.account_disabled(&delivery).await,
            // The calendar's cancellations and the timeline's line, both idempotent.
            calendar::bridge::CLUB_ARCHIVED => {
                calendar::bridge::club_archived(&self.pool, payload(&delivery)?, OffsetDateTime::now_utc())
                    .await
                    .map_err(retry)?;
                history::timeline::archived(&self.pool, payload(&delivery)?).await.map(|_| ()).map_err(retry)
            }
            // #1773: Java removed a Community thing (a room message): its open reports are decided with it; and its
            // Undo, which opens them again
            moderation::removals::CONTENT_REMOVED => {
                moderation::removals::content_removed(&self.pool, payload(&delivery)?).await.map_err(retry)
            }
            moderation::removals::CONTENT_RESTORED => {
                moderation::removals::content_restored(&self.pool, payload(&delivery)?).await.map_err(retry)
            }
            discovery::PROFILE_UPDATED => {
                discovery::cards::profile_updated(&self.pool, &self.files, payload(&delivery)?).await.map_err(retry)
            }
            // The card's founding date and the timeline's first line of the era.
            discovery::APPROVED => {
                discovery::cards::approved(&self.pool, payload(&delivery)?).await.map_err(retry)?;
                history::timeline::approved(&self.pool, payload(&delivery)?).await.map_err(retry)
            }
            discovery::MEMBER_JOINED => {
                let joined: discovery::cards::MembersChanged = payload(&delivery)?;
                discovery::cards::recount(&self.pool, joined.club_id).await.map_err(retry)
            }
            discovery::POST_PUBLISHED => {
                discovery::cards::post_published(&self.pool, payload(&delivery)?).await.map_err(retry)
            }
            // #1634: the activity feed's log, from the areas that record (social::activity)
            platform::activity::KIND => social::activity::record(&self.pool, payload(&delivery)?).await.map_err(retry),
            history::CREATION_REQUESTED => {
                history::timeline::creation_requested(&self.pool, payload(&delivery)?).await.map_err(retry)
            }
            history::REVIVED => history::timeline::revived(&self.pool, payload(&delivery)?).await.map_err(retry),
            history::OWNER_ADDED => {
                history::timeline::owner_added(&self.pool, payload(&delivery)?).await.map_err(retry)
            }
            history::OWNER_REMOVED => {
                history::timeline::owner_removed(&self.pool, payload(&delivery)?).await.map_err(retry)
            }
            history::OWNER_STEPPED_DOWN => {
                history::timeline::owner_stepped_down(&self.pool, payload(&delivery)?).await.map_err(retry)
            }
            // Every notification, from Java's listeners and from Rust areas (E61-S08). Idempotent: the dedup key.
            notify::dispatch::REQUESTED => {
                let request: notify::Request = payload(&delivery)?;
                let handled = notify::dispatch::handle(&self.pool, &request, OffsetDateTime::now_utc())
                    .await
                    .map(|_| ())
                    .map_err(retry);
                // #1543: a login or reset link's token doesn't wait in the outbox, neither for the retention once
                // handled nor as a dead letter once it has failed for good (its id is logged instead).
                let last_try = delivery.attempt >= self.max_attempts;
                if request.draft.kind.carries_secret() && (handled.is_ok() || last_try) {
                    if let Err(failure) = &handled {
                        tracing::error!(id = %delivery.id, kind = %delivery.kind, ?failure,
                            "a notice with a login or reset link failed for good: deleted, token and all");
                    }
                    platform::outbox::forget(&self.pool, delivery.id).await.map_err(retry)?;
                }
                handled
            }
            // #1125: a notice said again under its key (report notices as reports add up). Never a secret.
            notify::dispatch::REWRITE => {
                let request: notify::Request = payload(&delivery)?;
                notify::dispatch::handle_rewrite(&self.pool, &request, OffsetDateTime::now_utc())
                    .await
                    .map(|_| ())
                    .map_err(retry)
            }
            // #1730: said again in place, with no new sound (a report on a thing already sent to admins).
            notify::dispatch::REWRITE_QUIETLY => {
                let request: notify::Request = payload(&delivery)?;
                notify::dispatch::handle_rewrite_quietly(&self.pool, &request, OffsetDateTime::now_utc())
                    .await
                    .map(|_| ())
                    .map_err(retry)
            }
            // Java's logout and session revocations (E46-S01): no more pushes, and the sockets close (#598 F5).
            notify::push::SIGNED_OUT => self.signed_out(&mut redis, &delivery).await,
            // #597 C1: a login Rust turned over keeps its pushes, under the Rust session's name
            notify::push::SESSION_CONVERTED => {
                notify::push::session_converted(&self.pool, &payload(&delivery)?).await.map(|_| ()).map_err(retry)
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
            files: PublicFiles::new("https://club.invalid"),
            max_attempts: 10,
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
