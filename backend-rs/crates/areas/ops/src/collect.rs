//! Reading what [`crate::status`] derives from, and the two answers: the public status (E19-S02, grown in E61-S14)
//! and the admins' health view. Reads only PostgreSQL and Redis, never another process (ARCHITECTURE.md §15).

use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use platform::AppState;
use platform::db::PgPool;
use platform::heartbeat::{self, Beat, DeployWindow, Memory};
use serde::Serialize;
use serde_json::json;
use time::OffsetDateTime;

use crate::status::{self, DbSignals, Found, LastKnown, Need, ROWS, Snapshot, State};

/// The public status is checked at most this often per process, whatever the number of visitors (Java's rule).
const FRESH: Duration = Duration::from_secs(10);
/// How long a database read may take before the status says it can't tell.
const DB_WAIT: Duration = Duration::from_secs(2);
/// Attempts before an email is given up: the mail role's (E61-S08: 8, about 2 hours).
const EMAIL_ATTEMPTS: i32 = notify::email::MAX_ATTEMPTS;

/// GET /api/public/status.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicStatus {
    /// The worst row (and Updating while a deploy runs).
    pub status: State,
    /// `status` in the design lead's words: what the page says at the top (E61-S14, additive to Java's answer).
    pub summary: &'static str,
    /// The status page's rows in display order (with a `group`), then the entries from before E61-S14 (`group`
    /// null).
    pub services: Vec<Service>,
    #[serde(with = "platform::instant")]
    pub checked_at: OffsetDateTime,
    /// #1363: what Java's 42 app check says, for GET /api/public/login-status (not part of this answer).
    #[serde(skip)]
    pub forty_two: Option<status::FortyTwoLogin>,
}

/// GET /api/public/login-status (#1363, FD-3): whether Log in with 42 works, for the login page's banner.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LoginStatus {
    /// `working`, `refused` (42 refuses Clubroom's app) or `down` (42 doesn't answer); `working` while unknown.
    pub forty_two: status::FortyTwoLogin,
}

impl PublicStatus {
    #[must_use]
    pub fn login(&self) -> LoginStatus {
        LoginStatus { forty_two: self.forty_two.unwrap_or(status::FortyTwoLogin::Working) }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Service {
    pub id: &'static str,
    pub name: &'static str,
    /// `clubroom` or `outside`; null for the entries kept from before (E61-S14).
    pub group: Option<&'static str>,
    pub status: State,
    /// What people will notice, in a sentence; null when there's nothing to say.
    pub reason: Option<&'static str>,
    /// When this row was really checked: older than the answer's when it can't be checked now.
    #[serde(with = "platform::instant::option")]
    pub checked_at: Option<OffsetDateTime>,
}

/// GET /api/admin/platform/health.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    #[serde(with = "platform::instant")]
    pub checked_at: OffsetDateTime,
    pub deploy: Option<DeployWindow>,
    pub services: Vec<ServiceHealth>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceHealth {
    pub id: &'static str,
    pub name: &'static str,
    pub status: State,
    pub reason: Option<&'static str>,
    #[serde(with = "platform::instant::option")]
    pub checked_at: Option<OffsetDateTime>,
    /// The version of the most recently started instance; the others are "Previous version".
    pub newest_version: Option<String>,
    pub instances: Vec<InstanceHealth>,
    /// The row's own numbers (null when they can't be read): see ARCHITECTURE.md §15.
    pub signals: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceHealth {
    pub instance: String,
    pub roles: Vec<String>,
    pub version: String,
    pub revision: Option<String>,
    #[serde(with = "platform::instant")]
    pub started_at: OffsetDateTime,
    #[serde(with = "platform::instant")]
    pub last_beat: OffsetDateTime,
    pub status: State,
    pub memory: Option<Memory>,
    pub previous_version: bool,
}

static LAST_KNOWN: LazyLock<Mutex<LastKnown>> = LazyLock::new(Mutex::default);
static LAST: Mutex<Option<(Instant, Arc<PublicStatus>)>> = Mutex::new(None);
static CHECKING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn last(fresh_only: bool) -> Option<Arc<PublicStatus>> {
    let last = LAST.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    last.as_ref().filter(|(at, _)| !fresh_only || at.elapsed() < FRESH).map(|(_, s)| Arc::clone(s))
}

/// The public status, checked at most every [`FRESH`]: when the last check is stale, one caller checks again while
/// the others get the last one; the very first callers wait for the first check (Java's `StatusService`).
pub async fn public_status(state: &AppState) -> Arc<PublicStatus> {
    if let Some(status) = last(true) {
        return status;
    }
    let _checking = match (last(false), CHECKING.try_lock()) {
        (Some(previous), Err(_)) => return previous,
        (_, Ok(guard)) => guard,
        (None, Err(_)) => CHECKING.lock().await,
    };
    if let Some(status) = last(true) {
        return status;
    }
    let snapshot = snapshot(state).await;
    let status = Arc::new(public(&snapshot, &derive(&snapshot)));
    *LAST.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some((Instant::now(), Arc::clone(&status)));
    status
}

/// The admins' view, checked on every call.
pub async fn health(state: &AppState) -> Health {
    let snapshot = snapshot(state).await;
    let derived = derive(&snapshot);
    admin(&snapshot, &derived)
}

fn derive(snapshot: &Snapshot) -> (State, Vec<Found>) {
    let mut last = LAST_KNOWN.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    status::derive(snapshot, &mut last)
}

/// Reads everything once.
pub async fn snapshot(state: &AppState) -> Snapshot {
    let now = OffsetDateTime::now_utc();
    let mut redis = state.redis.clone();
    let (beats, deploy) = match heartbeat::read(&mut redis, now).await {
        Ok((beats, deploy)) => (Some(beats), deploy),
        Err(error) => {
            tracing::debug!(%error, "the status can't read the heartbeats");
            (None, None)
        }
    };
    let (database_up, db) = database(&state.pool).await;
    Snapshot { now, beats, deploy, database_up, db }
}

async fn database(pool: &PgPool) -> (bool, Option<DbSignals>) {
    let ping = tokio::time::timeout(DB_WAIT, sqlx::query_scalar!(r#"SELECT 1 AS "one!""#).fetch_one(pool)).await;
    if !matches!(ping, Ok(Ok(_))) {
        return (false, None);
    }
    match tokio::time::timeout(DB_WAIT, signals(pool)).await {
        Ok(Ok(signals)) => (true, Some(signals)),
        Ok(Err(error)) => {
            tracing::warn!(%error, "the status can't read its signals");
            (true, None)
        }
        Err(_) => (true, None),
    }
}

/// The outbox's counts and the unsent emails read their partial indexes. The emails asked for in the last hour
/// scan the notifications: 108 rows on production (2026-12-08), so no index yet; one on `created_at WHERE
/// email_requested` is the fix if that grows.
async fn signals(pool: &PgPool) -> Result<DbSignals, sqlx::Error> {
    let r = sqlx::query!(
        r#"
        WITH pending AS (
            SELECT count(*) AS n, min(created_at) AS oldest FROM outbox.messages
            WHERE delivered_at IS NULL AND dead_at IS NULL
        ), unsent AS (
            SELECT
                count(*) FILTER (WHERE email_attempts = 0) AS waiting,
                min(created_at) FILTER (WHERE email_attempts = 0) AS oldest_waiting,
                count(*) FILTER (WHERE email_attempts BETWEEN 1 AND $1 - 1) AS retrying,
                count(*) FILTER (WHERE email_attempts BETWEEN 1 AND $1 - 1
                                   AND created_at < now() - interval '10 minutes') AS retrying_long,
                count(*) FILTER (WHERE email_attempts >= $1) AS given_up,
                count(*) FILTER (WHERE email_attempts >= 1 AND created_at > now() - interval '1 hour') AS failing
            FROM notification.notifications WHERE email_requested AND email_sent_at IS NULL
        )
        SELECT
            pending.n AS "outbox_pending!",
            extract(epoch FROM now() - pending.oldest)::float8 AS outbox_oldest_pending_secs,
            (SELECT count(*) FROM outbox.messages WHERE delivered_at > now() - interval '1 hour')
                AS "outbox_delivered_last_hour!",
            (SELECT count(*) FROM outbox.messages WHERE dead_at > now() - interval '1 hour')
                AS "outbox_dead_last_hour!",
            unsent.waiting AS "emails_waiting!",
            extract(epoch FROM now() - unsent.oldest_waiting)::float8 AS emails_oldest_waiting_secs,
            unsent.retrying AS "emails_retrying!",
            unsent.retrying_long AS "emails_retrying_over_10_min!",
            unsent.given_up AS "emails_given_up!",
            (SELECT count(*) FROM notification.notifications
             WHERE email_requested AND created_at > now() - interval '1 hour') AS "emails_requested_last_hour!",
            unsent.failing AS "emails_failing_last_hour!",
            (SELECT count(*) FROM notification.notifications
             WHERE email_sent_at > now() - interval '1 hour' OR email_failed_at > now() - interval '1 hour'
                OR email_refused_at > now() - interval '1 hour') AS "emails_tried_last_hour!",
            (SELECT count(*) FROM notification.notifications WHERE email_refused_at > now() - interval '1 hour')
                AS "emails_refused_last_hour!",
            (SELECT count(*) FROM notification.push_deliveries WHERE failed_at > now() - interval '1 hour')
                AS "pushes_failed_last_hour!",
            (SELECT count(*) FROM notification.push_deliveries WHERE sent_at > now() - interval '1 hour')
                AS "pushes_sent_last_hour!",
            (SELECT min(created_at) FROM (
                SELECT created_at FROM support.tickets WHERE tracker_issue IS NULL AND tracker_refused_at IS NULL
                UNION ALL
                SELECT created_at FROM support.ticket_messages
                WHERE author = 'REPORTER' AND tracker_comment_id IS NULL) u) AS tracker_oldest_unsent,
            (SELECT read_until FROM support.tracker_cursor WHERE id = 1) AS tracker_read_until,
            (SELECT count(*) FROM support.tickets WHERE tracker_issue IS NULL AND tracker_refused_at IS NOT NULL)
                AS "tracker_refused!",
            (SELECT tracker_last_error FROM support.tickets WHERE tracker_issue IS NULL AND tracker_refused_at IS NOT NULL
             ORDER BY tracker_refused_at DESC LIMIT 1) AS tracker_refused_error,
            (SELECT extract(epoch FROM now() - min(created_at))::float8 FROM media.media_objects
             WHERE status = 'PENDING') AS oldest_pending_upload_secs,
            (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) AS "connections!",
            current_setting('max_connections')::int8 AS "max_connections!"
        FROM pending, unsent
        "#,
        EMAIL_ATTEMPTS,
    )
    .fetch_one(pool)
    .await?;
    Ok(DbSignals {
        outbox_pending: r.outbox_pending,
        outbox_oldest_pending_secs: r.outbox_oldest_pending_secs,
        outbox_delivered_last_hour: r.outbox_delivered_last_hour,
        outbox_dead_last_hour: r.outbox_dead_last_hour,
        emails_waiting: r.emails_waiting,
        emails_oldest_waiting_secs: r.emails_oldest_waiting_secs,
        emails_retrying: r.emails_retrying,
        emails_retrying_over_10_min: r.emails_retrying_over_10_min,
        emails_given_up: r.emails_given_up,
        emails_requested_last_hour: r.emails_requested_last_hour,
        emails_failing_last_hour: r.emails_failing_last_hour,
        emails_tried_last_hour: r.emails_tried_last_hour,
        emails_refused_last_hour: r.emails_refused_last_hour,
        pushes_failed_last_hour: r.pushes_failed_last_hour,
        pushes_sent_last_hour: r.pushes_sent_last_hour,
        tracker_oldest_unsent: r.tracker_oldest_unsent,
        tracker_read_until: r.tracker_read_until,
        tracker_refused: r.tracker_refused,
        tracker_refused_error: r.tracker_refused_error,
        oldest_pending_upload_secs: r.oldest_pending_upload_secs,
        connections: r.connections,
        max_connections: r.max_connections,
    })
}

/// The public answer.
#[must_use]
pub fn public(snapshot: &Snapshot, (summary, rows): &(State, Vec<Found>)) -> PublicStatus {
    let mut services: Vec<Service> = ROWS
        .iter()
        .zip(rows)
        .map(|(row, found)| Service {
            id: row.id,
            name: row.name,
            group: Some(row.group),
            status: found.state,
            reason: found.reason,
            checked_at: found.checked_at,
        })
        .collect();
    services.extend(status::legacy(snapshot).into_iter().map(|(id, name, state)| Service {
        id,
        name,
        group: None,
        status: state,
        reason: None,
        checked_at: Some(snapshot.now),
    }));
    PublicStatus {
        status: *summary,
        summary: status::sentence(*summary, rows),
        services,
        checked_at: snapshot.now,
        forty_two: snapshot.forty_two_login(),
    }
}

fn instances<'a>(snapshot: &'a Snapshot, needs: &[Need]) -> Vec<&'a Beat> {
    let roles: Vec<&str> = needs
        .iter()
        .flat_map(|n| match n {
            Need::Process(role) => vec![*role],
            Need::PublicOrApi => vec!["public", "api"],
            _ => vec![],
        })
        .collect();
    let mut beats: Vec<&Beat> =
        snapshot.beats.iter().flatten().filter(|b| b.roles.iter().any(|r| roles.contains(&r.as_str()))).collect();
    beats.sort_by(|a, b| a.roles.cmp(&b.roles).then(a.started_at.cmp(&b.started_at)));
    beats
}

fn row_signals(snapshot: &Snapshot, id: &str) -> serde_json::Value {
    let db = snapshot.db.as_ref();
    match id {
        "live-updates" => json!({ "openConnections": snapshot.signal_sum("openConnections") }),
        "notifications" => json!({
            "backlog": db.map(|d| d.outbox_pending + d.emails_waiting + d.emails_retrying),
            "oldestSeconds": snapshot.oldest_waiting_secs(),
            "failedLastHour": db.map(|d| d.emails_failing_last_hour + d.outbox_dead_last_hour + d.pushes_failed_last_hour),
            "emailsGivenUp": db.map(|d| d.emails_given_up),
            "pushesFailedLastHour": db.map(|d| d.pushes_failed_last_hour),
        }),
        // #1200: tickets the tracker refused (they're retried, and don't make the sync look late).
        "tickets" => json!({
            "refused": db.map(|d| d.tracker_refused),
            "refusedReason": db.and_then(|d| d.tracker_refused_error.clone()),
        }),
        "pictures" => json!({
            "storageReachable": snapshot.storage(),
            "oldestPendingUploadSeconds": db.and_then(|d| d.oldest_pending_upload_secs),
        }),
        _ => json!({}),
    }
}

/// The admins' answer: per row, its instances and its numbers, then the database.
#[must_use]
pub fn admin(snapshot: &Snapshot, (_, rows): &(State, Vec<Found>)) -> Health {
    let now = snapshot.now;
    let mut services: Vec<ServiceHealth> = ROWS
        .iter()
        .zip(rows)
        .map(|(row, found)| {
            let beats = instances(snapshot, row.needs);
            let newest = beats.iter().max_by_key(|b| b.started_at).map(|b| b.version.clone());
            ServiceHealth {
                id: row.id,
                name: row.name,
                status: found.state,
                reason: found.reason,
                checked_at: found.checked_at,
                instances: beats
                    .iter()
                    .map(|b| InstanceHealth {
                        instance: b.instance.clone(),
                        roles: b.roles.clone(),
                        version: b.version.clone(),
                        revision: b.revision.clone(),
                        started_at: b.started_at,
                        last_beat: b.beat_at,
                        status: status::instance_state(b, now),
                        memory: b.memory,
                        previous_version: newest.as_ref().is_some_and(|n| *n != b.version),
                    })
                    .collect(),
                newest_version: newest,
                signals: row_signals(snapshot, row.id),
            }
        })
        .collect();
    let db = snapshot.db.as_ref();
    services.push(ServiceHealth {
        id: "database",
        name: "Database",
        status: if snapshot.database_up { State::Operational } else { State::Down },
        reason: None,
        checked_at: Some(now),
        newest_version: None,
        instances: Vec::new(),
        signals: json!({
            "connections": db.map(|d| d.connections),
            "maxConnections": db.map(|d| d.max_connections),
            "replicationLagSeconds": null,
        }),
    });
    Health { checked_at: now, deploy: snapshot.deploy.clone(), services }
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::datetime;

    const NOW: OffsetDateTime = datetime!(2026-12-08 22:19 UTC);

    fn beat(instance: &str, roles: &[&str], version: &str, started_min_ago: i64) -> Beat {
        Beat {
            instance: instance.into(),
            roles: roles.iter().map(|r| (*r).to_owned()).collect(),
            version: version.into(),
            revision: Some("4f43a18".into()),
            started_at: NOW - time::Duration::minutes(started_min_ago),
            beat_at: NOW - time::Duration::seconds(2),
            memory: Some(Memory { used: 10 << 20, limit: Some(128 << 20) }),
            signals: serde_json::Map::new(),
        }
    }

    fn snapshot() -> Snapshot {
        let mut java = beat("j1", &["java"], "v1.9.0", 600);
        java.signals.insert("storageReachable".into(), true.into());
        java.signals.insert("openConnections".into(), 7.into());
        Snapshot {
            now: NOW,
            beats: Some(vec![
                java,
                beat("a-old", &["api"], "v1.9.0", 300),
                beat("a-new", &["api"], "v1.9.1", 1),
                beat("p1", &["public"], "v1.9.1", 1),
                beat("w1", &["worker"], "v1.9.1", 1),
                beat("m1", &["media", "mail", "push"], "v1.9.1", 1),
            ]),
            deploy: None,
            database_up: true,
            db: Some(DbSignals { connections: 12, max_connections: 100, ..DbSignals::default() }),
        }
    }

    #[test]
    fn the_public_answer_has_the_rows_then_the_old_entries_and_nothing_internal() {
        let s = snapshot();
        let answer = public(&s, &status::derive(&s, &mut LastKnown::default()));
        let json = serde_json::to_value(&answer).unwrap();
        let ids: Vec<&str> = answer.services.iter().map(|s| s.id).collect();
        assert_eq!(
            ids,
            [
                "signing-in",
                "clubs",
                "live-updates",
                "pictures",
                "notifications",
                "public-pages",
                "tickets",
                "app",
                "database",
                "sessions",
                "storage",
                "email"
            ]
        );
        assert_eq!(json["status"], "OPERATIONAL");
        assert_eq!(json["services"][0]["group"], "clubroom");
        assert_eq!(json["services"][4]["group"], "outside");
        assert_eq!(json["services"][7]["group"], serde_json::Value::Null);
        assert_eq!(json["services"][0]["checkedAt"], "2026-12-08T22:19:00Z");
        let text = json.to_string();
        for internal in ["v1.9", "4f43a18", "worker", "java", "instance", "memory"] {
            assert!(!text.contains(internal), "the public answer says {internal:?}: {text}");
        }
    }

    #[test]
    fn the_admin_view_tags_the_previous_version_during_a_rolling_deploy() {
        let s = snapshot();
        let health = admin(&s, &status::derive(&s, &mut LastKnown::default()));
        let clubs = health.services.iter().find(|s| s.id == "clubs").unwrap();
        assert_eq!(clubs.newest_version.as_deref(), Some("v1.9.1"));
        let tagged: Vec<(&str, bool)> =
            clubs.instances.iter().map(|i| (i.instance.as_str(), i.previous_version)).collect();
        assert_eq!(tagged, [("a-old", true), ("a-new", false), ("j1", true)]);
        let live = health.services.iter().find(|s| s.id == "live-updates").unwrap();
        assert_eq!(live.signals["openConnections"], 7);
        let db = health.services.last().unwrap();
        assert_eq!(
            (db.id, &db.signals["connections"], &db.signals["maxConnections"]),
            ("database", &json!(12), &json!(100))
        );
    }
}
