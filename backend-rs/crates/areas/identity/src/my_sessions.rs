//! #1807: Settings › Security's sessions (Java's `IdentityConfirmationController` and #1793's
//! `SessionRevocationService.list`/`end`): a person's signed-in browsers in both stores, ending one, and "Log out other
//! devices". Java's sessions are read through Spring's principal index (members JDK-serialized: #1799's
//! [`revocation::java_ids`]), their handoff (`vc:handoff`, for when they were last active) and their User-Agent
//! attribute (a serialized `java.lang.String`, read with [`sessions::tc_string`]); nothing else of Java's is
//! deserialized. Rust's records come from the person's index, as in [`revocation`].
//!
//! Deliberate differences from Java (named in the PR):
//! - a Java session without a handoff (unused since the bridge release) has no `lastActiveAt` here: Java fell back to
//!   Spring's `lastAccessedTime`, a serialized `java.lang.Long` this never parses;
//! - a Java login Rust has converted is listed once, as its Rust session (#1793 B: it lives on only as that).

use std::collections::HashMap;

use platform::kv::ConnectionManager;
use platform::outbox::{self, Target};
use serde::Serialize;
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::revocation::{self, Kept, keys};
use crate::sessions::{self, Record, Verdict};

/// Spring's attribute for the browser's User-Agent (Java's `SessionRevocationService.USER_AGENT`).
const USER_AGENT_FIELD: &str = "sessionAttr:vclubroom.userAgent";
const HANDOFF_FIELD: &str = "sessionAttr:vc:handoff";

/// One of my signed-in browsers, as Settings › Security lists it (Java's `SessionView`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    /// Java's session: the SHA-256 of its id (never the id: that is the cookie); Rust's: its record's hash.
    pub id: String,
    pub device: String,
    /// Always null for now (owner question U-193), as Java's.
    pub place: Option<String>,
    #[serde(with = "platform::instant::option")]
    pub last_active_at: Option<OffsetDateTime>,
    pub current: bool,
}

/// #1188 (SD-1): a User-Agent in the words Settings › Security shows ("Chrome on a Mac"), Java's `Devices.describe`.
#[must_use]
pub fn describe(agent: Option<&str>) -> String {
    let Some(ua) = agent.filter(|ua| !ua.trim().is_empty()) else {
        return "A browser".to_owned(); // Q396-3: as for one we don't know
    };
    let has = |s: &str| ua.contains(s);
    let browser = if has("Edg/") {
        "Edge"
    } else if has("OPR/") {
        "Opera"
    } else if has("Firefox/") || has("FxiOS/") {
        "Firefox"
    } else if has("Chrome/") || has("CriOS/") {
        "Chrome"
    } else if has("Safari/") {
        "Safari"
    } else {
        "A browser"
    };
    let device = if has("iPhone") {
        Some("an iPhone")
    } else if has("iPad") {
        Some("an iPad")
    } else if has("Android") {
        Some("an Android phone")
    } else if has("Mac OS X") || has("Macintosh") {
        Some("a Mac")
    } else if has("Windows") {
        Some("Windows")
    } else if has("CrOS") {
        Some("a Chromebook")
    } else if has("Linux") {
        Some("Linux")
    } else {
        None
    };
    device.map_or_else(|| browser.to_owned(), |d| format!("{browser} on {d}"))
}

/// A Java session of the person's, as the list needs it.
struct JavaSession {
    id: String,
    member: Vec<u8>,
    alive: bool,
    converted: bool,
    agent: Option<String>,
    last_active: Option<OffsetDateTime>,
}

/// The person's Java sessions from Spring's index, each read in one round trip; a member that isn't a session id fails
/// the whole read (#1799: fail closed).
async fn java_sessions(redis: &ConnectionManager, user: Uuid) -> redis::RedisResult<Vec<JavaSession>> {
    let mut r = redis.clone();
    let members: Vec<Vec<u8>> = redis::cmd("SMEMBERS").arg(keys::java_index(user)).query_async(&mut r).await?;
    let ids = revocation::java_ids(members)?;
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut pipe = redis::pipe();
    for (id, _) in &ids {
        pipe.cmd("EXISTS").arg(keys::java_expires(id));
        pipe.cmd("EXISTS").arg(sessions::more_keys::converted(id));
        pipe.cmd("HMGET").arg(keys::java_session(id)).arg(USER_AGENT_FIELD).arg(HANDOFF_FIELD);
    }
    let values: Vec<redis::Value> = pipe.query_async(&mut r).await?;
    let mut values = values.into_iter();
    let mut out = Vec::with_capacity(ids.len());
    for (id, member) in ids {
        let alive: bool = redis::from_redis_value(values.next().unwrap_or(redis::Value::Nil))?;
        let converted: bool = redis::from_redis_value(values.next().unwrap_or(redis::Value::Nil))?;
        let fields: Vec<Option<Vec<u8>>> = redis::from_redis_value(values.next().unwrap_or(redis::Value::Nil))?;
        let agent = fields.first().and_then(Option::as_deref).and_then(sessions::tc_string).map(str::to_owned);
        let last_active = fields.get(1).and_then(Option::as_deref).and_then(sessions::handoff).map(|h| h.last_active);
        out.push(JavaSession { id, member, alive, converted, agent, last_active });
    }
    Ok(out)
}

/// The person's Rust records that still sign in, through their index (as Java's `RustSessions.of`).
async fn rust_records(
    redis: &ConnectionManager,
    user: Uuid,
    now: OffsetDateTime,
    cutover: Option<OffsetDateTime>,
) -> redis::RedisResult<Vec<Record>> {
    let mut r = redis.clone();
    let hashes: Vec<String> = redis::cmd("SMEMBERS").arg(keys::rust_index(user)).query_async(&mut r).await?;
    if hashes.is_empty() {
        return Ok(Vec::new());
    }
    let mut pipe = redis::pipe();
    for hash in &hashes {
        pipe.cmd("HGETALL").arg(keys::rust_session(hash));
    }
    let all: Vec<HashMap<String, String>> = pipe.query_async(&mut r).await?;
    Ok(hashes
        .into_iter()
        .zip(all)
        .filter(|(_, fields)| !fields.is_empty())
        .map(|(hash, fields)| Record { hash, fields })
        .filter(|record| record.user() == Some(user) && sessions::judge(record, now, cutover) == Verdict::Accepted)
        .collect())
}

/// #1188 (SD-1), #1793 A: my signed-in browsers in both stores, this one first, then the most recently active.
///
/// # Errors
/// Redis's.
pub async fn list(
    redis: &ConnectionManager,
    user: Uuid,
    current: Option<&Kept>,
    now: OffsetDateTime,
    cutover: Option<OffsetDateTime>,
) -> redis::RedisResult<Vec<SessionView>> {
    let mut views: Vec<SessionView> = java_sessions(redis, user)
        .await?
        .into_iter()
        .filter(|s| s.alive && !s.converted)
        .map(|s| SessionView {
            current: current == Some(&Kept::Java(s.id.clone())),
            id: crate::secrets::token_hash(&s.id),
            device: describe(s.agent.as_deref()),
            place: None,
            last_active_at: s.last_active,
        })
        .collect();
    views.extend(rust_records(redis, user, now, cutover).await?.into_iter().map(|r| SessionView {
        current: current == Some(&Kept::Rust(r.hash.clone())),
        device: describe(r.fields.get("userAgent").map(String::as_str)),
        place: None,
        last_active_at: r.last_active(),
        id: r.hash,
    }));
    // this one first, then by last activity, unknown last (Java's comparator)
    views.sort_by(|a, b| b.current.cmp(&a.current).then_with(|| b.last_active_at.cmp(&a.last_active_at)));
    Ok(views)
}

/// Why ending a listed session failed.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Redis: {0}")]
    Redis(#[from] redis::RedisError),
    #[error("the database: {0}")]
    Db(#[from] sqlx::Error),
}

/// #1188 (SD-1), #1793 A: logs one of my browsers out, by its listed id; push hears of it, as at its logout. False when
/// it isn't mine or has already ended.
///
/// # Errors
/// Redis's or the database's.
pub async fn end(redis: &ConnectionManager, conn: &mut PgConnection, user: Uuid, listed: &str) -> Result<bool, Error> {
    if let Some(java) =
        java_sessions(redis, user).await?.into_iter().find(|s| s.alive && crate::secrets::token_hash(&s.id) == listed)
    {
        redis::pipe()
            .atomic()
            .del(keys::java_session(&java.id))
            .del(keys::java_expires(&java.id))
            .zrem(keys::java_expirations(), &java.member)
            .srem(keys::java_index(user), &java.member)
            .query_async::<()>(&mut redis.clone())
            .await?;
        outbox::append(conn, Target::Rust, revocation::SIGNED_OUT, &json!({ "userId": user, "sessionHash": listed }))
            .await?;
        return Ok(true);
    }
    // a record's hash names its key: only a 64-hex id is ever looked up
    if listed.len() != 64 || !listed.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Ok(false);
    }
    let fields: HashMap<String, String> =
        redis::cmd("HGETALL").arg(keys::rust_session(listed)).query_async(&mut redis.clone()).await?;
    let record = Record { hash: listed.to_owned(), fields };
    if record.fields.is_empty() || record.user() != Some(user) {
        return Ok(false);
    }
    sessions::revoke(redis, listed, user).await?;
    outbox::append(conn, Target::Rust, revocation::SIGNED_OUT, &json!({ "userId": user, "sessionHash": listed }))
        .await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::describe;

    #[test]
    fn devices_read_as_java_s() {
        let mac_chrome =
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
        assert_eq!(describe(Some(mac_chrome)), "Chrome on a Mac");
        let iphone =
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/604.1";
        assert_eq!(describe(Some(iphone)), "Safari on an iPhone");
        let edge = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0";
        assert_eq!(describe(Some(edge)), "Edge on Windows");
        assert_eq!(
            describe(Some("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0")),
            "Firefox on Linux"
        );
        assert_eq!(describe(Some("Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile")), "Chrome on an Android phone");
        assert_eq!(describe(Some("curl/8.0")), "A browser");
        assert_eq!(describe(Some("  ")), "A browser");
        assert_eq!(describe(None), "A browser");
    }
}
