//! GET /api/admin/ops (09-deployment §12, E15-S04, E17-S04): the operators' report, moved from Java's `OpsService` in
//! #598 F1. What waits in the event outboxes, the email outbox, the tracker sync, the API requests the rate limits
//! refused in the last hour (E20-S03), whether 42 accepts Clubroom's app (#1363), and when it was measured.
//!
//! One deliberate difference: `outbox` lists Java's unfinished event publications (Spring Modulith's, as Java does),
//! then the Rust outbox's pending rows per target and kind (`outbox:rust`, …), so a stuck consumer shows in either
//! stack, and the list stays true once Java is off and its publications stop.

use axum::Json;
use axum::extract::State;
use platform::AppState;
use platform::db::PgPool;
use platform::http::{Access, ApiProblem, ApiRoutes};
use platform::kv::ConnectionManager;
use serde::Serialize;
use time::OffsetDateTime;

/// Attempts before an email is given up: the mail role's, which Java's `EmailDispatchJob` also uses.
const EMAIL_ATTEMPTS: i32 = notify::email::MAX_ATTEMPTS;
/// Java's `FortyTwoAppCheck.KEY`: the Redis hash where the 42 app check keeps its state, so every instance agrees.
const FORTY_TWO_APP: &str = "fortytwo-app";

/// The api role's: admins only, as Java's /api/admin/**.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().get("/api/admin/ops", Access::Admin, route)
}

/// Java's `OpsReport`, its fields in its order.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpsReport {
    pub outbox: Vec<ListenerBacklog>,
    pub emails: EmailBacklog,
    pub tickets: TrackerBacklog,
    pub refused_api_requests: i64,
    #[serde(with = "platform::instant")]
    pub measured_at: OffsetDateTime,
    /// Null while nothing's known (no 42 app configured, not checked yet, or Redis not answering).
    pub forty_two_app: Option<FortyTwoAppHealth>,
}

/// Events a listener hasn't finished handling: how many, and since when (the oldest).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListenerBacklog {
    pub listener: String,
    pub event_type: String,
    pub count: i64,
    #[serde(with = "platform::instant")]
    pub oldest: OffsetDateTime,
}

/// The email outbox at a glance: waiting for a first try, waiting to be retried, given up, sent in the last 24 h,
/// and the most recent error.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailBacklog {
    pub waiting: i64,
    pub retrying: i64,
    pub failed: i64,
    pub sent_last_day: i64,
    pub last_error: Option<String>,
}

/// The tracker sync at a glance: tickets and replies the tracker doesn't have yet (and the oldest), when its changes
/// were last read, the most recent error, and where the team opens the tracker (empty if not configured).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackerBacklog {
    pub unsent_tickets: i64,
    pub unsent_replies: i64,
    #[serde(with = "platform::instant::option")]
    pub oldest_unsent: Option<OffsetDateTime>,
    #[serde(with = "platform::instant::option")]
    pub last_read: Option<OffsetDateTime>,
    pub last_error: Option<String>,
    pub tracker_url: String,
}

/// #1363 (AC-15's "Refused" state): `WORKING`, `REFUSED` or `DOWN`, since when, and when it was last checked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FortyTwoAppHealth {
    pub state: String,
    #[serde(with = "platform::instant")]
    pub since: OffsetDateTime,
    #[serde(with = "platform::instant")]
    pub checked_at: OffsetDateTime,
}

/// The report, measured now.
///
/// # Errors
/// The database's.
pub async fn report(pool: &PgPool, redis: &mut ConnectionManager, tracker_url: &str) -> Result<OpsReport, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let mut outbox = publications(&mut tx).await?;
    outbox.extend(
        sqlx::query!(
            r#"SELECT target, kind, count(*) AS "pending!", min(created_at) AS "oldest!"
               FROM outbox.messages WHERE delivered_at IS NULL AND dead_at IS NULL
               GROUP BY target, kind ORDER BY 4, 1, 2"#
        )
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .map(|r| ListenerBacklog {
            listener: format!("outbox:{}", r.target),
            event_type: r.kind,
            count: r.pending,
            oldest: r.oldest,
        }),
    );
    let emails = emails(&mut tx).await?;
    let tickets = tracker(&mut tx, tracker_url).await?;
    tx.commit().await?;
    Ok(OpsReport {
        outbox,
        emails,
        tickets,
        refused_api_requests: platform::rate_limit::refused_last_hour(redis).await,
        measured_at: OffsetDateTime::now_utc(),
        forty_two_app: forty_two_app(redis).await,
    })
}

/// Java's unfinished event publications per listener and event type, oldest first, with Java's short names. Rust
/// reads `public.event_publication` only for this (V202612172800); it goes with Java.
async fn publications(conn: &mut sqlx::PgConnection) -> Result<Vec<ListenerBacklog>, sqlx::Error> {
    Ok(sqlx::query!(
        r#"SELECT listener_id, event_type, count(*) AS "pending!", min(publication_date) AS "oldest!"
           FROM public.event_publication WHERE completion_date IS NULL
           GROUP BY listener_id, event_type ORDER BY 4"#
    )
    .fetch_all(conn)
    .await?
    .into_iter()
    .map(|r| ListenerBacklog {
        listener: short_name(&r.listener_id),
        event_type: short_name(&r.event_type),
        count: r.pending,
        oldest: r.oldest,
    })
    .collect())
}

/// Java's `OpsService.shortName`: `pt.vclubroom.notification.application.ForumNotificationListener.on(…)` is
/// `ForumNotificationListener.on`, and `pt.vclubroom.forum.events.PostPublished` is `PostPublished`.
#[must_use]
pub fn short_name(qualified: &str) -> String {
    let head = qualified.split('(').next().unwrap_or(qualified);
    let parts: Vec<&str> = head.split('.').collect();
    match parts.as_slice() {
        [.., class, method] if method.chars().next().is_some_and(char::is_lowercase) => format!("{class}.{method}"),
        [.., last] => (*last).to_owned(),
        [] => String::new(),
    }
}

/// Java's `EmailOutboxQuery`, in one query.
async fn emails(conn: &mut sqlx::PgConnection) -> Result<EmailBacklog, sqlx::Error> {
    let r = sqlx::query!(
        r#"SELECT count(*) FILTER (WHERE email_requested AND email_sent_at IS NULL AND email_attempts = 0) AS "waiting!",
                  count(*) FILTER (WHERE email_requested AND email_sent_at IS NULL
                                     AND email_attempts BETWEEN 1 AND $1 - 1) AS "retrying!",
                  count(*) FILTER (WHERE email_requested AND email_sent_at IS NULL AND email_attempts >= $1) AS "failed!",
                  count(*) FILTER (WHERE email_sent_at > now() - interval '1 day') AS "sent_last_day!",
                  (SELECT email_last_error FROM notification.notifications WHERE email_last_error IS NOT NULL
                    ORDER BY email_next_attempt_at DESC NULLS LAST LIMIT 1) AS last_error
           FROM notification.notifications
           WHERE (email_requested AND email_sent_at IS NULL) OR email_sent_at > now() - interval '1 day'"#,
        EMAIL_ATTEMPTS,
    )
    .fetch_one(conn)
    .await?;
    Ok(EmailBacklog {
        waiting: r.waiting,
        retrying: r.retrying,
        failed: r.failed,
        sent_last_day: r.sent_last_day,
        last_error: r.last_error,
    })
}

/// Java's `TrackerQueueQuery`: the outbox columns and the cursor, in one query. #1200: tickets the tracker refused
/// are listed apart (the health view's `refused`).
async fn tracker(conn: &mut sqlx::PgConnection, tracker_url: &str) -> Result<TrackerBacklog, sqlx::Error> {
    let r = sqlx::query!(
        r#"WITH unsent AS (
               SELECT created_at, tracker_last_error AS error, tracker_next_attempt_at AS tried, 'ticket' AS kind
               FROM support.tickets WHERE tracker_issue IS NULL AND tracker_refused_at IS NULL
               UNION ALL
               SELECT created_at, tracker_last_error, tracker_next_attempt_at, 'reply'
               FROM support.ticket_messages WHERE author = 'REPORTER' AND tracker_comment_id IS NULL)
           SELECT (SELECT count(*) FROM unsent WHERE kind = 'ticket') AS "tickets!",
                  (SELECT count(*) FROM unsent WHERE kind = 'reply') AS "replies!",
                  (SELECT min(created_at) FROM unsent) AS oldest,
                  c.read_until AS "read_until?",
                  coalesce(c.last_error, (SELECT error FROM unsent WHERE error IS NOT NULL
                                          ORDER BY tried DESC NULLS LAST LIMIT 1)) AS last_error
           FROM support.tracker_cursor c"#
    )
    .fetch_one(conn)
    .await?;
    Ok(TrackerBacklog {
        unsent_tickets: r.tickets,
        unsent_replies: r.replies,
        oldest_unsent: r.oldest,
        last_read: r.read_until,
        last_error: r.last_error,
        tracker_url: tracker_url.to_owned(),
    })
}

/// Java's `FortyTwoAppCheck.status()`, from its Redis hash: None when it has no state, or Redis doesn't answer (Java
/// would fail the whole report there; one card's "unknown" is better).
async fn forty_two_app(redis: &mut ConnectionManager) -> Option<FortyTwoAppHealth> {
    let hash: std::collections::HashMap<String, String> =
        match redis::cmd("HGETALL").arg(FORTY_TWO_APP).query_async(redis).await {
            Ok(hash) => hash,
            Err(error) => {
                tracing::debug!(%error, "the ops report can't read the 42 app's state");
                return None;
            }
        };
    from_hash(&hash)
}

fn from_hash(hash: &std::collections::HashMap<String, String>) -> Option<FortyTwoAppHealth> {
    let state = hash.get("state")?;
    let at = |field: &str| hash.get(field).and_then(|t| platform::instant::parse(t));
    Some(FortyTwoAppHealth { state: state.clone(), since: at("since")?, checked_at: at("checkedAt")? })
}

async fn route(State(state): State<AppState>) -> Result<Json<OpsReport>, ApiProblem> {
    let mut redis = state.redis.clone();
    Ok(Json(report(&state.pool, &mut redis, &state.tickets_public_url).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listener_names_are_shortened_as_java_does() {
        assert_eq!(short_name("pt.vclubroom.test.StuckListener.on(pt.vclubroom.test.Happened)"), "StuckListener.on");
        assert_eq!(short_name("pt.vclubroom.test.Happened"), "Happened");
        assert_eq!(short_name("Happened"), "Happened");
    }

    #[test]
    fn the_42_state_needs_its_times() {
        let hash = |pairs: &[(&str, &str)]| pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
        assert_eq!(from_hash(&hash(&[])), None);
        assert_eq!(from_hash(&hash(&[("checkedAt", "2026-12-15T10:00:00Z")])), None);
        let health = from_hash(&hash(&[
            ("state", "REFUSED"),
            ("since", "2026-12-15T09:00:00.123456Z"),
            ("checkedAt", "2026-12-15T10:00:00Z"),
        ]))
        .unwrap();
        assert_eq!(health.state, "REFUSED");
        assert_eq!(platform::instant::format(health.since), "2026-12-15T09:00:00.123456Z");
    }
}
