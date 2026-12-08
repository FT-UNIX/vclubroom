//! Heartbeats (E61-S14, ARCHITECTURE.md §15): every process of both backends says every [`EVERY`] that it's alive,
//! in Redis, with what the status page and the admin health view need: its roles, version, uptime, memory and a few
//! signals of its own. Java writes the same JSON as process "java" (ops/infrastructure/JavaHeartbeat.java).
//!
//! - `heartbeat:<instance>`: the last beat, as JSON, kept [`KEEP`] so the admin view still shows an instance that
//!   stopped beating; a graceful stop deletes it.
//! - `heartbeats`: a sorted set of instances, scored by their last beat in milliseconds, to find them in one lookup.
//! - `deploy:window`: set by deploy/deploy.sh while a deploy runs (`{"since":…,"version":…}`), for the Updating state.

use std::time::Duration;

use redis::AsyncCommands;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

use crate::kv::ConnectionManager;

/// How often a process beats.
pub const EVERY: Duration = Duration::from_secs(5);
/// How long a beat is kept after the last one.
pub const KEEP: Duration = Duration::from_secs(120);
const KEY: &str = "heartbeat:";
const INDEX: &str = "heartbeats";
/// Written by deploy/deploy.sh.
pub const DEPLOY_WINDOW: &str = "deploy:window";

/// One process's last beat.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Beat {
    /// The container's host name (its short id), unique among running processes.
    pub instance: String,
    /// The Rust roles it runs (`api`, `public`, `worker`, …), or `java`.
    pub roles: Vec<String>,
    pub version: String,
    /// The git commit it was built from, when the build knew it (`APP_REVISION`).
    #[serde(default)]
    pub revision: Option<String>,
    #[serde(with = "crate::instant")]
    pub started_at: OffsetDateTime,
    #[serde(with = "crate::instant")]
    pub beat_at: OffsetDateTime,
    /// The container's memory (cgroup v2), when it can be read.
    #[serde(default)]
    pub memory: Option<Memory>,
    /// What only this process knows: Java's `storageReachable`, `openConnections`, `oldestPendingEventSeconds`.
    #[serde(default)]
    pub signals: serde_json::Map<String, serde_json::Value>,
}

impl Beat {
    #[must_use]
    pub fn has_role(&self, role: &str) -> bool {
        self.roles.iter().any(|r| r == role)
    }
}

/// Bytes in use and the limit (None: no limit set).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Memory {
    pub used: u64,
    pub limit: Option<u64>,
}

/// What deploy.sh writes while a deploy runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeployWindow {
    #[serde(with = "crate::instant")]
    pub since: OffsetDateTime,
    #[serde(default)]
    pub version: Option<String>,
}

/// The container's memory from cgroup v2 (what `docker stats` shows); None outside a container or on cgroup v1.
#[must_use]
pub fn memory() -> Option<Memory> {
    let read = |name: &str| std::fs::read_to_string(format!("/sys/fs/cgroup/{name}")).ok();
    let used = read("memory.current")?.trim().parse().ok()?;
    let limit = read("memory.max").and_then(|m| m.trim().parse().ok());
    Some(Memory { used, limit })
}

fn millis(t: OffsetDateTime) -> i64 {
    i64::try_from(t.unix_timestamp_nanos() / 1_000_000).unwrap_or(i64::MAX)
}

fn keep_millis() -> i64 {
    i64::try_from(KEEP.as_millis()).unwrap_or(i64::MAX)
}

/// Writes one beat.
pub async fn write(redis: &mut ConnectionManager, beat: &Beat) -> redis::RedisResult<()> {
    let json = serde_json::to_string(beat).unwrap_or_default();
    redis::pipe()
        .cmd("SET")
        .arg(format!("{KEY}{}", beat.instance))
        .arg(json)
        .arg("PX")
        .arg(keep_millis())
        .ignore()
        .cmd("ZADD")
        .arg(INDEX)
        .arg(millis(beat.beat_at))
        .arg(&beat.instance)
        .ignore()
        .query_async(redis)
        .await
}

/// Forgets an instance: a graceful stop.
pub async fn forget(redis: &mut ConnectionManager, instance: &str) -> redis::RedisResult<()> {
    redis::pipe()
        .cmd("DEL")
        .arg(format!("{KEY}{instance}"))
        .ignore()
        .cmd("ZREM")
        .arg(INDEX)
        .arg(instance)
        .ignore()
        .query_async(redis)
        .await
}

/// Every beat kept, and the deploy window if one is open. An error: Redis can't be read, so nothing is known.
pub async fn read(
    redis: &mut ConnectionManager,
    now: OffsetDateTime,
) -> redis::RedisResult<(Vec<Beat>, Option<DeployWindow>)> {
    let oldest = millis(now) - keep_millis();
    let (instances, window): (Vec<String>, Option<String>) = redis::pipe()
        .cmd("ZREMRANGEBYSCORE")
        .arg(INDEX)
        .arg("-inf")
        .arg(format!("({oldest}"))
        .ignore()
        .cmd("ZRANGE")
        .arg(INDEX)
        .arg(0)
        .arg(-1)
        .cmd("GET")
        .arg(DEPLOY_WINDOW)
        .query_async(redis)
        .await?;
    let beats = if instances.is_empty() {
        Vec::new()
    } else {
        let keys: Vec<String> = instances.iter().map(|i| format!("{KEY}{i}")).collect();
        let found: Vec<Option<String>> = redis.mget(keys).await?;
        found.into_iter().flatten().filter_map(|j| serde_json::from_str(&j).ok()).collect()
    };
    let window = window.and_then(|w| serde_json::from_str(&w).ok());
    Ok((beats, window))
}

/// This process, as it beats.
#[derive(Debug, Clone)]
pub struct Me {
    pub instance: String,
    pub roles: Vec<String>,
    pub version: String,
    pub revision: Option<String>,
    pub started_at: OffsetDateTime,
    /// What this process's roles say about themselves (the media role: `storageReachable`), sent with every beat.
    pub signals: Signals,
}

/// Signals a role keeps up to date for the beats, shared with the heartbeat task.
#[derive(Debug, Clone, Default)]
pub struct Signals(std::sync::Arc<std::sync::Mutex<serde_json::Map<String, serde_json::Value>>>);

impl Signals {
    pub fn set(&self, name: &str, value: impl Into<serde_json::Value>) {
        if let Ok(mut signals) = self.0.lock() {
            signals.insert(name.to_owned(), value.into());
        }
    }

    fn snapshot(&self) -> serde_json::Map<String, serde_json::Value> {
        self.0.lock().map(|s| s.clone()).unwrap_or_default()
    }
}

impl Me {
    /// From `HOSTNAME` (Docker sets it to the container's short id), `APP_VERSION` and `APP_REVISION`.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>, roles: Vec<String>) -> Self {
        let instance = var("HOSTNAME")
            .filter(|h| !h.is_empty())
            .unwrap_or_else(|| uuid::Uuid::now_v7().simple().to_string()[..12].to_owned());
        Self {
            instance,
            roles,
            version: var("APP_VERSION").unwrap_or_else(|| "local".to_owned()),
            revision: var("APP_REVISION").filter(|r| !r.is_empty()),
            started_at: OffsetDateTime::now_utc(),
            signals: Signals::default(),
        }
    }

    #[must_use]
    pub fn beat(&self, now: OffsetDateTime) -> Beat {
        Beat {
            instance: self.instance.clone(),
            roles: self.roles.clone(),
            version: self.version.clone(),
            revision: self.revision.clone(),
            started_at: self.started_at,
            beat_at: now,
            memory: memory(),
            signals: self.signals.snapshot(),
        }
    }
}

/// Beats every [`EVERY`] until `stop` resolves, then forgets this instance, so a stop isn't mistaken for a crash
/// for long: the status sees the role with one instance fewer at once. A Redis outage only skips beats.
pub async fn beat_periodically(mut redis: ConnectionManager, me: Me, stop: impl Future<Output = ()>) {
    let mut tick = tokio::time::interval(EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tokio::pin!(stop);
    let mut failing = false;
    loop {
        tokio::select! {
            () = &mut stop => break,
            _ = tick.tick() => {
                let result = write(&mut redis, &me.beat(OffsetDateTime::now_utc())).await;
                let failed = result.is_err();
                match (result, failing) {
                    (Ok(()), true) => tracing::info!("heartbeats are reaching Redis again"),
                    (Err(error), false) => tracing::warn!(%error, "couldn't write the heartbeat"),
                    _ => {}
                }
                failing = failed;
            }
        }
    }
    if let Err(error) = forget(&mut redis, &me.instance).await {
        tracing::warn!(%error, "couldn't remove the heartbeat on the way out");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn java_s_beat_parses() {
        let java = r#"{"instance":"3f2a9c1b7d6e","roles":["java"],"version":"v1.9.0","revision":"4f43a18",
            "startedAt":"2026-12-08T04:00:00.123Z","beatAt":"2026-12-08T04:10:00Z",
            "memory":{"used":683671552,"limit":1073741824},
            "signals":{"storageReachable":true,"openConnections":3,"oldestPendingEventSeconds":null}}"#;
        let beat: Beat = serde_json::from_str(java).unwrap();
        assert!(beat.has_role("java") && !beat.has_role("api"));
        assert_eq!(beat.memory, Some(Memory { used: 683_671_552, limit: Some(1_073_741_824) }));
        assert_eq!(beat.signals["openConnections"], 3);
        let bare: Beat = serde_json::from_str(
            r#"{"instance":"a","roles":["api"],"version":"local","startedAt":"2026-12-08T04:00:00Z","beatAt":"2026-12-08T04:00:05Z"}"#,
        )
        .unwrap();
        assert_eq!((bare.revision, bare.memory, bare.signals.len()), (None, None, 0));
    }

    #[test]
    fn a_window_from_deploy_sh_parses() {
        let w: DeployWindow = serde_json::from_str(r#"{"since":"2026-12-08T04:10:00Z","version":"v1.9.0"}"#).unwrap();
        assert_eq!(w.version.as_deref(), Some("v1.9.0"));
    }

    #[tokio::test]
    async fn beats_are_written_read_and_forgotten() {
        let Some(mut redis) = crate::testing::redis().await else { return };
        let me = Me {
            instance: format!("test-{}", uuid::Uuid::now_v7().simple()),
            roles: vec!["worker".into()],
            version: "v0".into(),
            revision: None,
            started_at: OffsetDateTime::now_utc(),
            signals: Signals::default(),
        };
        let now = OffsetDateTime::now_utc();
        write(&mut redis, &me.beat(now)).await.unwrap();
        let (beats, _) = read(&mut redis, now).await.unwrap();
        let mine = beats.iter().find(|b| b.instance == me.instance).expect("its beat");
        assert_eq!(mine.roles, ["worker"]);
        forget(&mut redis, &me.instance).await.unwrap();
        let (beats, _) = read(&mut redis, now).await.unwrap();
        assert!(beats.iter().all(|b| b.instance != me.instance));
    }
}
