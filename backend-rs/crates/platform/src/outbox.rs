//! The outbox (ARCHITECTURE.md §8): events from one transaction to a consumer that runs after it commits, between
//! areas of this service and, while it runs, between this service and the Java backend (`outbox.messages`, created by
//! Flyway).
//!
//! - A producer calls [`append`] with its own transaction, so the event exists exactly when the change does.
//! - [`consume`] delivers one target's rows (`rust`, or `rust_media` in the media role): woken by
//!   `LISTEN outbox_<target>`, polling as a fallback.
//!   It leases a batch (moves `available_at` past the lease), runs the handler outside any transaction, then marks
//!   each row delivered, due again later, or dead.
//! - **At least once, unordered.** A crash after the handler and before the mark delivers the row again, and rows
//!   are claimed concurrently by instances. The handler gets the row's id, so it can make a repeat a no-op (a unique
//!   key, an id the client dedups). A handler that needs order uses a per-aggregate sequence or checks the current
//!   state; never the order of arrival.
//! - [`clean_up`] deletes delivered rows after the retention period; dead letters stay until someone handles them.

use std::future::Future;
use std::time::Duration;

use serde_json::Value;
use sqlx::postgres::PgListener;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::config::{ConfigError, number};

/// The backend that delivers a row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Java,
    Rust,
    /// The media role's (E62-S03): measuring uploads reads storage, which only that role does in the background.
    RustMedia,
}

impl Target {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Java => "java",
            Self::Rust => "rust",
            Self::RustMedia => "rust_media",
        }
    }

    fn channel(self) -> &'static str {
        match self {
            Self::Java => "outbox_java",
            Self::Rust => "outbox_rust",
            Self::RustMedia => "outbox_rust_media",
        }
    }
}

/// Writes an event in the producer's transaction. Returns its id, which the consumer's handler receives.
pub async fn append(tx: &mut PgConnection, target: Target, kind: &str, payload: &Value) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query!(
        "INSERT INTO outbox.messages (id, target, kind, payload) VALUES ($1, $2, $3, $4)",
        id,
        target.as_str(),
        kind,
        payload
    )
    .execute(tx)
    .await?;
    Ok(id)
}

/// A row being delivered.
#[derive(Debug, Clone)]
pub struct Delivery {
    pub id: Uuid,
    pub kind: String,
    pub payload: Value,
    /// 1 the first time.
    pub attempt: i32,
}

/// Why a handler didn't finish.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// Something may work later (Redis down, a timeout): the row is due again after a backoff, until the last
    /// attempt makes it a dead letter.
    Retry(String),
    /// It never will (an unknown kind, a payload that doesn't parse): a dead letter now.
    Dead(String),
}

/// The consumers' settings. The `worker` role runs target `rust`'s, the `media` role `rust_media`'s (ARCHITECTURE.md
/// §15).
#[derive(Debug, Clone)]
pub struct OutboxConfig {
    /// How often to look for due rows when no notification came (`OUTBOX_POLL_MS`, 5000).
    pub poll: Duration,
    /// Rows leased at once (`OUTBOX_BATCH`, 50).
    pub batch: i64,
    /// How long a leased row stays with this instance before it's due again (`OUTBOX_LEASE_SECS`, 60).
    pub lease: Duration,
    /// Attempts before a row becomes a dead letter (`OUTBOX_MAX_ATTEMPTS`, 10).
    pub max_attempts: i32,
    /// How long delivered rows are kept (`OUTBOX_RETENTION_HOURS`, 168: 7 days).
    pub retention: Duration,
    /// How often the cleanup runs (`OUTBOX_CLEANUP_INTERVAL_SECS`, 3600).
    pub cleanup_every: Duration,
}

impl OutboxConfig {
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        Ok(Self {
            poll: Duration::from_millis(number(&var, "OUTBOX_POLL_MS", 5000)?),
            batch: number(&var, "OUTBOX_BATCH", 50)?,
            lease: Duration::from_secs(number(&var, "OUTBOX_LEASE_SECS", 60)?),
            max_attempts: number(&var, "OUTBOX_MAX_ATTEMPTS", 10)?,
            retention: Duration::from_hours(number(&var, "OUTBOX_RETENTION_HOURS", 168)?),
            cleanup_every: Duration::from_secs(number(&var, "OUTBOX_CLEANUP_INTERVAL_SECS", 3600)?),
        })
    }
}

/// How long a failed row waits before its next attempt: 2, 4, 8 … seconds, at most 10 minutes.
#[must_use]
pub fn backoff(attempt: i32) -> Duration {
    let exponent = u32::try_from(attempt.clamp(1, 10)).unwrap_or(10);
    Duration::from_secs(2u64.pow(exponent).min(600))
}

/// Leases up to `batch` due rows for `target`.
pub async fn claim(pool: &PgPool, target: Target, batch: i64, lease: Duration) -> Result<Vec<Delivery>, sqlx::Error> {
    let rows = sqlx::query!(
        r#"WITH due AS (
               SELECT id FROM outbox.messages
               WHERE target = $1 AND delivered_at IS NULL AND dead_at IS NULL AND available_at <= now()
               ORDER BY available_at
               LIMIT $2
               FOR UPDATE SKIP LOCKED
           )
           UPDATE outbox.messages m
           SET available_at = now() + make_interval(secs => $3), attempts = m.attempts + 1
           FROM due WHERE m.id = due.id
           RETURNING m.id, m.kind, m.payload, m.attempts"#,
        target.as_str(),
        batch,
        lease.as_secs_f64()
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(|r| Delivery { id: r.id, kind: r.kind, payload: r.payload, attempt: r.attempts }).collect())
}

/// #1543: removes a handled row at once instead of keeping it for the cleanup's retention, for payloads that carry a
/// secret (a login or reset link's token). [`settle`] then finds nothing to mark.
///
/// # Errors
/// The database's.
pub async fn forget(pool: &PgPool, id: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM outbox.messages WHERE id = $1", id).execute(pool).await?;
    Ok(())
}

/// Records a handler's result.
pub async fn settle(
    pool: &PgPool,
    delivery: &Delivery,
    result: &Result<(), Failure>,
    max_attempts: i32,
) -> Result<(), sqlx::Error> {
    match result {
        Ok(()) => {
            sqlx::query!(
                "UPDATE outbox.messages SET delivered_at = now(), last_error = NULL WHERE id = $1",
                delivery.id
            )
            .execute(pool)
            .await?;
        }
        Err(failure) => {
            let (error, dead) = match failure {
                Failure::Retry(e) => (e, delivery.attempt >= max_attempts),
                Failure::Dead(e) => (e, true),
            };
            sqlx::query!(
                r#"UPDATE outbox.messages
                   SET last_error = $2, available_at = now() + make_interval(secs => $3),
                       dead_at = CASE WHEN $4 THEN now() END
                   WHERE id = $1"#,
                delivery.id,
                error,
                backoff(delivery.attempt).as_secs_f64(),
                dead
            )
            .execute(pool)
            .await?;
        }
    }
    Ok(())
}

/// Leases one batch for `target`, runs `handler` on each row, and records the results. Returns how many rows it
/// took, so the caller knows whether more may be waiting.
pub async fn deliver_due<F, Fut>(
    pool: &PgPool,
    target: Target,
    config: &OutboxConfig,
    handler: &F,
) -> Result<usize, sqlx::Error>
where
    F: Fn(Delivery) -> Fut,
    Fut: Future<Output = Result<(), Failure>>,
{
    let batch = claim(pool, target, config.batch, config.lease).await?;
    for delivery in &batch {
        let result = handler(delivery.clone()).await;
        if let Err(failure) = &result {
            tracing::warn!(id = %delivery.id, kind = %delivery.kind, attempt = delivery.attempt, ?failure, "outbox delivery failed");
        }
        settle(pool, delivery, &result, config.max_attempts).await?;
    }
    Ok(batch.len())
}

/// Delivers `target`'s rows until `shutdown` completes: a full batch is followed by the next at once, otherwise
/// it waits for a notification or the poll interval. A database outage is logged and retried after the interval.
pub async fn consume<F, Fut>(
    pool: PgPool,
    target: Target,
    config: OutboxConfig,
    handler: F,
    shutdown: impl Future<Output = ()>,
) where
    F: Fn(Delivery) -> Fut,
    Fut: Future<Output = Result<(), Failure>>,
{
    let mut listener: Option<PgListener> = None;
    tokio::pin!(shutdown);
    loop {
        if listener.is_none() {
            listener = listen(&pool, target).await;
        }
        let more = match deliver_due(&pool, target, &config, &handler).await {
            Ok(n) => i64::try_from(n).unwrap_or(i64::MAX) >= config.batch,
            Err(error) => {
                tracing::warn!(%error, "outbox: couldn't deliver");
                false
            }
        };
        if more {
            continue;
        }
        let woken = async {
            match listener.as_mut() {
                Some(l) => l.recv().await.map(|_| ()),
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = &mut shutdown => return,
            result = woken => if let Err(error) = result {
                tracing::warn!(%error, "outbox: lost LISTEN, polling until it's back");
                listener = None;
                tokio::time::sleep(config.poll).await;
            },
            () = tokio::time::sleep(config.poll) => {}
        }
    }
}

async fn listen(pool: &PgPool, target: Target) -> Option<PgListener> {
    let mut listener = PgListener::connect_with(pool).await.ok()?;
    listener.listen(target.channel()).await.ok()?;
    Some(listener)
}

/// An arbitrary, fixed key for the cleanup's advisory lock: one instance at a time cleans up.
const CLEANUP_LOCK: i64 = 0x6f75_7462_6f78; // "outbox"

/// Deletes delivered rows older than `retention`, if no other instance is doing it now. `None` when another was.
pub async fn clean_up(pool: &PgPool, retention: Duration) -> Result<Option<u64>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let locked = sqlx::query_scalar!("SELECT pg_try_advisory_xact_lock($1)", CLEANUP_LOCK).fetch_one(&mut *tx).await?;
    if locked != Some(true) {
        return Ok(None);
    }
    let deleted = sqlx::query!(
        "DELETE FROM outbox.messages WHERE delivered_at < now() - make_interval(secs => $1)",
        retention.as_secs_f64()
    )
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    Ok(Some(deleted))
}

/// Runs [`clean_up`] every `config.cleanup_every` until `shutdown` completes.
pub async fn clean_up_periodically(pool: PgPool, config: OutboxConfig, shutdown: impl Future<Output = ()>) {
    tokio::pin!(shutdown);
    loop {
        tokio::select! {
            () = &mut shutdown => return,
            () = tokio::time::sleep(config.cleanup_every) => match clean_up(&pool, config.retention).await {
                Ok(Some(n)) if n > 0 => tracing::info!(deleted = n, "outbox: delivered rows cleaned up"),
                Ok(_) => {}
                Err(error) => tracing::warn!(%error, "outbox: cleanup failed"),
            },
        }
    }
}

/// Dead letters, all targets: a scan of a small partial index (the worker's signals, E61-S14).
pub async fn dead_letters(pool: &PgPool) -> Result<i64, sqlx::Error> {
    Ok(sqlx::query_scalar!("SELECT count(*) FROM outbox.messages WHERE dead_at IS NOT NULL")
        .fetch_one(pool)
        .await?
        .unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use serde_json::json;

    use super::*;
    use crate::config::vars;
    use crate::testing;

    fn config() -> OutboxConfig {
        OutboxConfig::from_vars(vars(&[])).unwrap()
    }

    #[test]
    fn settings_and_backoff() {
        let c = config();
        assert_eq!((c.poll, c.batch, c.max_attempts), (Duration::from_secs(5), 50, 10));
        assert_eq!(c.retention, Duration::from_hours(7 * 24));
        assert!(OutboxConfig::from_vars(vars(&[("OUTBOX_BATCH", "many")])).is_err());
        assert_eq!(backoff(1), Duration::from_secs(2));
        assert_eq!(backoff(3), Duration::from_secs(8));
        assert_eq!(backoff(50), Duration::from_secs(600));
    }

    async fn state(pool: &PgPool, id: Uuid) -> (i32, bool, bool, Option<String>) {
        let r = sqlx::query!(
            "SELECT attempts, delivered_at IS NOT NULL AS delivered, dead_at IS NOT NULL AS dead, last_error FROM outbox.messages WHERE id = $1",
            id
        )
        .fetch_one(pool)
        .await
        .unwrap();
        (r.attempts, r.delivered.unwrap_or(false), r.dead.unwrap_or(false), r.last_error)
    }

    #[tokio::test]
    async fn a_row_is_delivered_once_after_commit_and_never_on_rollback() {
        let Some(pool) = testing::database().await else { return };
        let mut tx = pool.begin().await.unwrap();
        let kept = append(&mut tx, Target::Rust, "test.kept", &json!({"n": 1})).await.unwrap();
        // Not visible before the commit.
        assert!(claim(&pool, Target::Rust, 10, Duration::from_secs(60)).await.unwrap().is_empty());
        tx.commit().await.unwrap();
        let mut tx = pool.begin().await.unwrap();
        append(&mut tx, Target::Rust, "test.rolled-back", &json!({})).await.unwrap();
        tx.rollback().await.unwrap();
        append(&mut pool.acquire().await.unwrap(), Target::Java, "test.for-java", &json!({})).await.unwrap();

        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let handler = |d: Delivery| {
            let seen = seen.clone();
            async move {
                seen.lock().unwrap().push((d.id, d.kind, d.payload, d.attempt));
                Ok(())
            }
        };
        assert_eq!(deliver_due(&pool, Target::Rust, &config(), &handler).await.unwrap(), 1);
        assert_eq!(deliver_due(&pool, Target::Rust, &config(), &handler).await.unwrap(), 0);
        assert_eq!(*seen.lock().unwrap(), vec![(kept, "test.kept".to_owned(), json!({"n": 1}), 1)]);
        assert_eq!(state(&pool, kept).await, (1, true, false, None));
    }

    #[tokio::test]
    async fn failures_back_off_then_become_dead_letters() {
        let Some(pool) = testing::database().await else { return };
        let id = append(&mut pool.acquire().await.unwrap(), Target::Rust, "test.flaky", &json!({})).await.unwrap();
        let failing = |_: Delivery| async { Err(Failure::Retry("Redis is down".to_owned())) };
        let c = OutboxConfig { max_attempts: 2, ..config() };
        assert_eq!(deliver_due(&pool, Target::Rust, &c, &failing).await.unwrap(), 1);
        assert_eq!(state(&pool, id).await, (1, false, false, Some("Redis is down".to_owned())));
        // Backing off: not due yet.
        assert_eq!(deliver_due(&pool, Target::Rust, &c, &failing).await.unwrap(), 0);
        sqlx::query!("UPDATE outbox.messages SET available_at = now() WHERE id = $1", id).execute(&pool).await.unwrap();
        assert_eq!(deliver_due(&pool, Target::Rust, &c, &failing).await.unwrap(), 1);
        assert_eq!(state(&pool, id).await, (2, false, true, Some("Redis is down".to_owned())));
        assert_eq!(dead_letters(&pool).await.unwrap(), 1);

        let unknown =
            append(&mut pool.acquire().await.unwrap(), Target::Rust, "test.unknown", &json!({})).await.unwrap();
        let refusing = |d: Delivery| async move { Err(Failure::Dead(format!("no handler for {}", d.kind))) };
        deliver_due(&pool, Target::Rust, &c, &refusing).await.unwrap();
        assert_eq!(state(&pool, unknown).await, (1, false, true, Some("no handler for test.unknown".to_owned())));
    }

    #[tokio::test]
    async fn an_expired_lease_is_delivered_again_and_instances_never_share_a_row() {
        let Some(pool) = testing::database().await else { return };
        for n in 0..20 {
            append(&mut pool.acquire().await.unwrap(), Target::Rust, "test.many", &json!({ "n": n })).await.unwrap();
        }
        let (a, b) = tokio::join!(
            claim(&pool, Target::Rust, 15, Duration::from_secs(60)),
            claim(&pool, Target::Rust, 15, Duration::from_secs(60))
        );
        let (a, b) = (a.unwrap(), b.unwrap());
        assert_eq!(a.len() + b.len(), 20);
        assert!(a.iter().all(|x| b.iter().all(|y| x.id != y.id)));
        // A crashed instance never settles: its rows come back when the lease ends.
        sqlx::query!("UPDATE outbox.messages SET available_at = now()").execute(&pool).await.unwrap();
        let again = claim(&pool, Target::Rust, 50, Duration::from_secs(60)).await.unwrap();
        assert_eq!(again.len(), 20);
        assert!(again.iter().all(|d| d.attempt == 2));
    }

    #[tokio::test]
    async fn the_consumer_wakes_on_notify_and_stops_on_shutdown() {
        let Some(pool) = testing::database().await else { return };
        let delivered = Arc::new(AtomicUsize::new(0));
        let counter = delivered.clone();
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        // A poll interval far longer than the test: only the notification can wake it.
        let c = OutboxConfig { poll: Duration::from_secs(600), ..config() };
        let consumer = tokio::spawn(consume(
            pool.clone(),
            Target::Rust,
            c,
            move |_| {
                let counter = counter.clone();
                async move {
                    counter.fetch_add(1, Ordering::SeqCst);
                    Ok(())
                }
            },
            async {
                let _ = stopped.await;
            },
        ));
        tokio::time::sleep(Duration::from_millis(300)).await; // listening
        append(&mut pool.acquire().await.unwrap(), Target::Rust, "test.wake", &json!({})).await.unwrap();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while delivered.load(Ordering::SeqCst) == 0 && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(delivered.load(Ordering::SeqCst), 1);
        stop.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(2), consumer).await.expect("it stops").unwrap();
    }

    #[tokio::test]
    async fn cleanup_deletes_old_delivered_rows_and_keeps_dead_letters_and_pending_ones() {
        let Some(pool) = testing::database().await else { return };
        let mut conn = pool.acquire().await.unwrap();
        let old = append(&mut conn, Target::Rust, "test.old", &json!({})).await.unwrap();
        let recent = append(&mut conn, Target::Rust, "test.recent", &json!({})).await.unwrap();
        let dead = append(&mut conn, Target::Rust, "test.dead", &json!({})).await.unwrap();
        let pending = append(&mut conn, Target::Java, "test.pending", &json!({})).await.unwrap();
        drop(conn);
        sqlx::query!(
            "UPDATE outbox.messages SET delivered_at = now() - interval '8 days', created_at = now() - interval '8 days' WHERE id = $1",
            old
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query!("UPDATE outbox.messages SET delivered_at = now() WHERE id = $1", recent)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query!("UPDATE outbox.messages SET dead_at = now() - interval '30 days' WHERE id = $1", dead)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(clean_up(&pool, Duration::from_hours(7 * 24)).await.unwrap(), Some(1));
        let left: Vec<Uuid> =
            sqlx::query_scalar!("SELECT id FROM outbox.messages ORDER BY id").fetch_all(&pool).await.unwrap();
        let mut expected = vec![recent, dead, pending];
        expected.sort();
        assert_eq!(left, expected);
    }
}
