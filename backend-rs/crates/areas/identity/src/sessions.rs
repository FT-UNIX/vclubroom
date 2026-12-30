//! The sessions Rust reads and keeps (#597 C1; backend-rs/ARCHITECTURE.md §16). A session is a Redis HASH named by the
//! SHA-256 of its `__Host-vc_session` cookie, every value a string, timed by the shared script both backends run
//! (`contracts/rust-session-touch.lua`); Java reads the same records (#1610 B), so a rollback keeps everyone in.
//!
//! Until Rust signs people in itself (C2), every login is still Java's. The first time Rust answers the sign-in check
//! for a browser that only has Java's `SESSION`, it reads what Java left for it in that session (`vc:handoff`: a JSON
//! string, never any of Java's objects) and turns the login into a Rust session at once, through
//! `contracts/rust-session-convert.lua`, so a page's burst of requests ends up with one session. The script leaves a
//! mark Java reads (`vclubroom:rs:converted:<java id>`): the next request that shows both cookies drops the Java session
//! there, without signing anyone out.

use std::collections::HashMap;

use base64::Engine as _;
use platform::kv::ConnectionManager;
use ring::rand::{SecureRandom, SystemRandom};
use serde::Deserialize;
use time::{Duration, OffsetDateTime, UtcOffset};
use uuid::Uuid;

use crate::revocation::keys;
use crate::secrets::token_hash;

/// The cookie (Secure, `HttpOnly`, `SameSite=Lax`, Path=/, no Domain).
pub const COOKIE: &str = "__Host-vc_session";
/// U-175: without the person doing anything.
pub const IDLE: Duration = Duration::days(14);
/// U-175: however busy.
pub const ABSOLUTE: Duration = Duration::days(14);
/// U-219 A: logins from before the cut-over (`CLUBROOM_CUTOVER_AT`) last this long after it (Java's `Cutover.CARRY`).
pub const CARRY: Duration = Duration::days(7);
/// SWW-2: how long after they end a stale login is still told why (Java's `Cutover.TOLD`).
pub const TOLD: Duration = Duration::days(14);
/// How long the raw new cookie is kept for the rest of a burst (ARCHITECTURE.md §16).
const MAPPING_TTL: Duration = Duration::seconds(120);
/// The handoff's field in Java's session hash (Spring Session's `sessionAttr:` + `SessionClockFilter.HANDOFF`).
const HANDOFF_FIELD: &str = "sessionAttr:vc:handoff";
/// How a session signed in, as Java writes it: OIDC's amr words, a second factor adding " otp".
const AMRS: [&str; 4] = ["pwd", "ext", "pwd otp", "ext otp"];

const TOUCH: &str = include_str!("../../../../contracts/rust-session-touch.lua");
const CONVERT: &str = include_str!("../../../../contracts/rust-session-convert.lua");

/// The keys only this module writes.
pub mod more_keys {
    /// The raw cookie a Java login became, for the rest of its burst.
    #[must_use]
    pub fn mapping(java_id: &str) -> String {
        format!("vclubroom:rs:handoff:{java_id}")
    }

    /// Java's mark: this Java login lives on as the Rust session with this hash.
    #[must_use]
    pub fn converted(java_id: &str) -> String {
        format!("vclubroom:rs:converted:{java_id}")
    }
}

/// The lowercase hex SHA-256 of the cookie as sent: the record's name.
#[must_use]
pub fn hash(cookie: &str) -> String {
    token_hash(cookie)
}

/// A new cookie: 32 random bytes, base64url without padding.
///
/// # Panics
/// When the system has no randomness to give, which nothing here can work without.
#[must_use]
pub fn new_cookie() -> String {
    let mut bytes = [0u8; 32];
    SystemRandom::new().fill(&mut bytes).expect("the system's random source");
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// An instant as records keep it: UTC, exactly three decimals, so they compare as text.
#[must_use]
pub fn instant(at: OffsetDateTime) -> String {
    let at = at.to_offset(UtcOffset::UTC);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        at.year(),
        u8::from(at.month()),
        at.day(),
        at.hour(),
        at.minute(),
        at.second(),
        at.millisecond()
    )
}

/// A record's instant, only in exactly [`instant`]'s shape (anything else the shared script would delete).
#[must_use]
pub fn parse_instant(text: &str) -> Option<OffsetDateTime> {
    let b = text.as_bytes();
    let digits = |r: std::ops::Range<usize>| b.get(r).is_some_and(|d| d.iter().all(u8::is_ascii_digit));
    let shape = b.len() == 24
        && digits(0..4)
        && b[4] == b'-'
        && digits(5..7)
        && b[7] == b'-'
        && digits(8..10)
        && b[10] == b'T'
        && digits(11..13)
        && b[13] == b':'
        && digits(14..16)
        && b[16] == b':'
        && digits(17..19)
        && b[19] == b'.'
        && digits(20..23)
        && b[23] == b'Z';
    if !shape {
        return None;
    }
    time::PrimitiveDateTime::parse(
        text,
        time::macros::format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"),
    )
    .ok()
    .map(time::PrimitiveDateTime::assume_utc)
}

/// The 1.5.0 cut-over (`CLUBROOM_CUTOVER_AT`, as Java reads it), read once. A malformed value stops Java's start, so a
/// deploy rolls back; here it's logged and read as unset.
#[must_use]
pub fn cutover() -> Option<OffsetDateTime> {
    static AT: std::sync::OnceLock<Option<OffsetDateTime>> = std::sync::OnceLock::new();
    *AT.get_or_init(|| {
        let raw = std::env::var("CLUBROOM_CUTOVER_AT").ok()?;
        let raw = raw.trim();
        if raw.is_empty() {
            return None;
        }
        OffsetDateTime::parse(raw, &time::format_description::well_known::Rfc3339)
            .inspect_err(
                |e| tracing::error!(error = %e, "CLUBROOM_CUTOVER_AT isn't an instant like 2026-12-20T10:00:00Z"),
            )
            .ok()
    })
}

/// Whether a login started at `started` has ended because of the update (Java's `Cutover.ended`): it came before the
/// cut-over, and the cut-over's carry has run out.
#[must_use]
pub fn ended_by_update(cutover: Option<OffsetDateTime>, started: OffsetDateTime, now: OffsetDateTime) -> bool {
    cutover.is_some_and(|at| started < at && now >= at + CARRY)
}

/// Whether a stale login is still told why it ended (Java's `Cutover.telling`).
#[must_use]
pub fn telling(cutover: Option<OffsetDateTime>, now: OffsetDateTime) -> bool {
    cutover.is_some_and(|at| now >= at + CARRY && now < at + CARRY + TOLD)
}

/// A record as stored: every value a string, a missing field none.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Record {
    pub hash: String,
    pub fields: HashMap<String, String>,
}

impl Record {
    fn field(&self, name: &str) -> Option<&str> {
        self.fields.get(name).map(String::as_str).filter(|v| !v.is_empty())
    }

    #[must_use]
    pub fn user(&self) -> Option<Uuid> {
        self.field("userId").and_then(|id| Uuid::parse_str(id).ok())
    }

    #[must_use]
    pub fn started(&self) -> Option<OffsetDateTime> {
        self.field("started").and_then(parse_instant)
    }

    /// When the person last did something; the start before that.
    #[must_use]
    pub fn last_active(&self) -> Option<OffsetDateTime> {
        self.field("lastActive").and_then(parse_instant).or_else(|| self.started())
    }

    #[must_use]
    pub fn auth_time(&self) -> Option<OffsetDateTime> {
        self.field("authTime").and_then(parse_instant)
    }

    #[must_use]
    pub fn last_proof(&self) -> Option<OffsetDateTime> {
        self.field("lastProof").and_then(parse_instant)
    }

    /// #618 code review: where the absolute limit counts from, when that isn't the start (a login carried over from
    /// 1.4.3, which had no absolute limit); the start otherwise. The cut-over reads the start only.
    #[must_use]
    pub fn clock_from(&self) -> Option<OffsetDateTime> {
        self.field("clockFrom").and_then(parse_instant).or_else(|| self.started())
    }

    #[must_use]
    pub fn amr(&self) -> Option<&str> {
        self.field("amr")
    }
}

/// What a record allows now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Accepted,
    /// Waiting for its second factor: whoami says `second-factor-pending`.
    Pending,
    Refused,
    /// A login carried over from before the cut-over, past its 7 days: whoami says `ended-update`.
    EndedByUpdate,
}

/// §16's rules, as Java's `RustSessions.judge`: version 1, a user, a start and a sign-in time, within the idle and
/// absolute limits, then the second factor; and (C1, the code review) a login from before the cut-over ends with its
/// carry, so a rollback can never stretch it. The account's status is the caller's to check.
#[must_use]
pub fn judge(r: &Record, now: OffsetDateTime, cutover: Option<OffsetDateTime>) -> Verdict {
    let (Some(_), Some(started), Some(_)) = (r.user(), r.started(), r.auth_time()) else { return Verdict::Refused };
    if r.field("v") != Some("1") {
        return Verdict::Refused;
    }
    let active = r.last_active().unwrap_or(started);
    let clock_from = r.clock_from().unwrap_or(started);
    if now >= clock_from + ABSOLUTE || now >= active + IDLE {
        return Verdict::Refused;
    }
    let verdict = match r.field("factor") {
        Some("done") => Verdict::Accepted,
        Some("pending") => Verdict::Pending,
        _ => return Verdict::Refused,
    };
    if ended_by_update(cutover, started, now) { Verdict::EndedByUpdate } else { verdict }
}

/// The record behind a cookie, if there is one.
///
/// # Errors
/// Redis's.
pub async fn read(redis: &ConnectionManager, cookie: &str) -> redis::RedisResult<Option<Record>> {
    if cookie.is_empty() || cookie.len() > 128 {
        return Ok(None);
    }
    let hash = hash(cookie);
    let fields: HashMap<String, String> =
        redis::cmd("HGETALL").arg(keys::rust_session(&hash)).query_async(&mut redis.clone()).await?;
    Ok((!fields.is_empty()).then_some(Record { hash, fields }))
}

/// Sets fields through the shared script: never on a record that's gone, never moving lastActive back. Whether the
/// record lives on.
///
/// # Errors
/// Redis's.
pub async fn touch(
    redis: &ConnectionManager,
    r: &Record,
    now: OffsetDateTime,
    changes: &[(&str, String)],
) -> redis::RedisResult<bool> {
    let Some(user) = r.user() else { return Ok(false) };
    let script = redis::Script::new(TOUCH);
    let mut call = script.prepare_invoke();
    call.key(keys::rust_session(&r.hash))
        .key(keys::rust_index(user))
        .arg(millis(now))
        .arg(IDLE.whole_milliseconds())
        .arg(ABSOLUTE.whole_milliseconds())
        // #634 code review: the script ends a pre-cut-over record's TTL with its carry, as judge ends the record
        .arg(cutover().map_or(0, millis))
        .arg(CARRY.whole_milliseconds());
    for (field, value) in changes {
        call.arg(*field).arg(value);
    }
    let kept: i64 = call.invoke_async(&mut redis.clone()).await?;
    Ok(kept == 1)
}

/// The person did something: lastActive moves on, and the record's time with it.
///
/// # Errors
/// Redis's.
pub async fn active(redis: &ConnectionManager, r: &Record, now: OffsetDateTime) -> redis::RedisResult<bool> {
    touch(redis, r, now, &[("lastActive", instant(now))]).await
}

/// One session goes: the record and its index entry together.
///
/// # Errors
/// Redis's.
pub async fn revoke(redis: &ConnectionManager, hash: &str, user: Uuid) -> redis::RedisResult<()> {
    redis::pipe()
        .atomic()
        .del(keys::rust_session(hash))
        .srem(keys::rust_index(user), hash)
        .query_async(&mut redis.clone())
        .await
}

fn millis(at: OffsetDateTime) -> i128 {
    at.unix_timestamp_nanos() / 1_000_000
}

/// Java's session id from its `SESSION` cookie (base64 of the id); only a UUID, the form Spring Session gives, so
/// nothing a visitor sends ever names another key.
#[must_use]
pub fn java_session_id(cookie: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(cookie).ok()?;
    let id = String::from_utf8(bytes).ok()?;
    let parsed = Uuid::parse_str(&id).ok()?;
    (parsed.hyphenated().to_string() == id).then_some(id)
}

/// What Java hands over of a fully signed-in login (`SessionClockFilter.handOff`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Handoff {
    pub user: Uuid,
    pub started: OffsetDateTime,
    pub last_active: OffsetDateTime,
    pub auth_time: OffsetDateTime,
    pub amr: &'static str,
    pub last_proof: Option<OffsetDateTime>,
    /// Java's `clockFrom` (#618): where the absolute limit counts from for a login carried over from 1.4.3; absent
    /// otherwise.
    pub clock_from: Option<OffsetDateTime>,
}

impl Handoff {
    /// The absolute limit's start: `clockFrom` when Java gave one, else the start (the cut-over reads the start only).
    #[must_use]
    pub fn absolute_from(&self) -> OffsetDateTime {
        self.clock_from.unwrap_or(self.started)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawHandoff {
    v: u32,
    factor: String,
    user_id: Uuid,
    started: Option<String>,
    last_active: Option<String>,
    auth_time: Option<String>,
    amr: Option<String>,
    last_proof: Option<String>,
    clock_from: Option<String>,
}

/// The text of a JDK-serialized `java.lang.String` as Spring Session stores it: exactly `AC ED 00 05 74`, a big-endian
/// length equal to what follows, and ASCII. Anything else (a long string, an object, a stray byte) is no handoff:
/// nothing of Java's is ever deserialized here.
#[must_use]
pub fn tc_string(bytes: &[u8]) -> Option<&str> {
    let rest = bytes.strip_prefix(&[0xAC, 0xED, 0x00, 0x05, 0x74])?;
    let (length, text) = rest.split_first_chunk::<2>()?;
    if usize::from(u16::from_be_bytes(*length)) != text.len() || !text.is_ascii() {
        return None;
    }
    std::str::from_utf8(text).ok()
}

/// One of Java's instants (`Instant.toString()`: UTC, `Z`, any number of decimals), to the millisecond.
fn java_instant(text: &str) -> Option<OffsetDateTime> {
    if !text.ends_with('Z') {
        return None;
    }
    let at = OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339).ok()?;
    at.replace_nanosecond(at.nanosecond() / 1_000_000 * 1_000_000).ok()
}

/// What Java handed over, from the stored bytes: version 1, the second factor done, a sign-in time and Java's own amr
/// words; else none (the login stays Java's).
#[must_use]
pub fn handoff(bytes: &[u8]) -> Option<Handoff> {
    let raw: RawHandoff = serde_json::from_str(tc_string(bytes)?).ok()?;
    if raw.v != 1 || raw.factor != "done" {
        return None;
    }
    let optional = |v: Option<String>| match v {
        None => Some(None),
        Some(text) => java_instant(&text).map(Some),
    };
    let auth_time = java_instant(raw.auth_time.as_deref()?)?;
    let started = optional(raw.started)?.unwrap_or(auth_time);
    let last_active = optional(raw.last_active)?.unwrap_or(started);
    let amr = AMRS.into_iter().find(|a| raw.amr.as_deref() == Some(*a))?;
    Some(Handoff {
        user: raw.user_id,
        started,
        last_active,
        auth_time,
        amr,
        last_proof: optional(raw.last_proof)?,
        clock_from: optional(raw.clock_from)?,
    })
}

/// A session as whoami names it in `X-Vc-Session-Id`: Spring Session's id for a Java login, `rs:<hash>` for a Rust
/// record (#598 F5: the gateway keeps it per socket and asks [`session_alive`]).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Handle {
    Java(String),
    Rust(String),
}

impl Handle {
    /// The header's value as whoami writes it; none for anything else.
    #[must_use]
    pub fn parse(header: &str) -> Option<Self> {
        if let Some(hash) = header.strip_prefix("rs:") {
            return (hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
                .then(|| Self::Rust(hash.to_owned()));
        }
        let parsed = Uuid::parse_str(header).ok()?;
        (parsed.hyphenated().to_string() == header).then(|| Self::Java(header.to_owned()))
    }
}

/// Whether each session still holds, in one Redis round trip (the gateway's sweep; it closes the sockets of those that
/// don't). A Java login: Spring's `expires` marker (its session hash outlives the end by minutes) and, once Java
/// handed it over, the same idle, absolute and cut-over ends a conversion would apply. A Rust record: [`judge`]
/// says Accepted.
///
/// # Errors
/// Redis's.
pub async fn session_alive(
    redis: &ConnectionManager,
    handles: &[Handle],
    now: OffsetDateTime,
    cutover: Option<OffsetDateTime>,
) -> redis::RedisResult<Vec<bool>> {
    if handles.is_empty() {
        return Ok(Vec::new());
    }
    let mut pipe = redis::pipe();
    for handle in handles {
        match handle {
            Handle::Java(id) => {
                pipe.cmd("EXISTS").arg(keys::java_expires(id));
                pipe.cmd("HGET").arg(keys::java_session(id)).arg(HANDOFF_FIELD);
                pipe.cmd("GET").arg(more_keys::converted(id));
            }
            Handle::Rust(hash) => {
                pipe.cmd("HGETALL").arg(keys::rust_session(hash));
            }
        }
    }
    let values: Vec<redis::Value> = pipe.query_async(&mut redis.clone()).await?;
    let mut answers = values.into_iter();
    let mut alive = Vec::with_capacity(handles.len());
    // #1793 B: a converted Java login lives on only as the Rust session it became (read below, in one more trip)
    let mut became: Vec<(usize, String)> = Vec::new();
    for handle in handles {
        alive.push(match handle {
            Handle::Java(_) => {
                let marked: bool = redis::from_redis_value(answers.next().unwrap_or(redis::Value::Nil))?;
                let bytes: Option<Vec<u8>> = redis::from_redis_value(answers.next().unwrap_or(redis::Value::Nil))?;
                let to: Option<String> = redis::from_redis_value(answers.next().unwrap_or(redis::Value::Nil))?;
                let own = marked
                    && bytes.as_deref().and_then(handoff).is_none_or(|h| {
                        (h.last_active + IDLE).min(h.absolute_from() + ABSOLUTE) > now
                            && !ended_by_update(cutover, h.started, now)
                    });
                if let Some(hash) = to.filter(|_| own) {
                    became.push((alive.len(), hash));
                }
                own
            }
            Handle::Rust(hash) => {
                let fields: HashMap<String, String> =
                    redis::from_redis_value(answers.next().unwrap_or(redis::Value::Nil))?;
                !fields.is_empty() && judge(&Record { hash: hash.clone(), fields }, now, cutover) == Verdict::Accepted
            }
        });
    }
    if !became.is_empty() {
        let mut pipe = redis::pipe();
        for (_, hash) in &became {
            pipe.cmd("HGETALL").arg(keys::rust_session(hash));
        }
        let records: Vec<HashMap<String, String>> = pipe.query_async(&mut redis.clone()).await?;
        for ((at, hash), fields) in became.into_iter().zip(records) {
            alive[at] = !fields.is_empty() && judge(&Record { hash, fields }, now, cutover) == Verdict::Accepted;
        }
    }
    Ok(alive)
}

/// Whether Java's session `java_id` holds a handoff at all, read or not (#1839: telling a missing handoff from one this
/// can't read).
///
/// # Errors
/// Redis's.
pub async fn handoff_stored(redis: &ConnectionManager, java_id: &str) -> redis::RedisResult<bool> {
    redis::cmd("HEXISTS").arg(keys::java_session(java_id)).arg(HANDOFF_FIELD).query_async(&mut redis.clone()).await
}

/// What Java handed over for its session `java_id`, if it did.
///
/// # Errors
/// Redis's.
pub async fn read_handoff(redis: &ConnectionManager, java_id: &str) -> redis::RedisResult<Option<Handoff>> {
    let bytes: Option<Vec<u8>> =
        redis::cmd("HGET").arg(keys::java_session(java_id)).arg(HANDOFF_FIELD).query_async(&mut redis.clone()).await?;
    Ok(bytes.as_deref().and_then(handoff))
}

/// How long a sign-in waits for its second factor (Java's `SecondFactorPending.TIMEOUT`).
pub const PENDING: Duration = Duration::minutes(10);

/// A new session (§16's create: the record, its time to live, its index entry, at once); its cookie, never one a
/// browser sent before (#597 C2: a sign-in always changes it). `pending`: waiting for the second factor, for
/// [`PENDING`]; else signed in, timed by the idle and absolute limits from now.
///
/// # Errors
/// Redis's.
pub async fn create(
    redis: &ConnectionManager,
    user: Uuid,
    amr: &'static str,
    pending: bool,
    now: OffsetDateTime,
    user_agent: Option<&str>,
) -> redis::RedisResult<(String, Record)> {
    let cookie = new_cookie();
    let hash = hash(&cookie);
    let at = instant(now);
    let mut fields: Vec<(&str, String)> = vec![
        ("v", "1".to_owned()),
        ("userId", user.to_string()),
        ("factor", if pending { "pending" } else { "done" }.to_owned()),
        ("started", at.clone()),
        ("lastActive", at.clone()),
        ("authTime", at.clone()),
        ("amr", amr.to_owned()),
    ];
    if !pending {
        fields.push(("lastProof", at));
    }
    if let Some(agent) = user_agent.filter(|a| !a.is_empty()) {
        fields.push(("userAgent", agent.chars().take(300).collect()));
    }
    let ttl = if pending { PENDING } else { IDLE.min(ABSOLUTE) };
    redis::pipe()
        .atomic()
        .hset_multiple(keys::rust_session(&hash), &fields)
        .pexpire(keys::rust_session(&hash), i64::try_from(ttl.whole_milliseconds()).unwrap_or(i64::MAX))
        .sadd(keys::rust_index(user), &hash)
        .query_async::<()>(&mut redis.clone())
        .await?;
    let record = Record { hash, fields: fields.into_iter().map(|(k, v)| (k.to_owned(), v)).collect() };
    Ok((cookie, record))
}

/// A Java login made a Rust session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Conversion {
    /// The cookie to give the browser.
    pub cookie: String,
    /// Whether this call made it (not an earlier request of the same burst): then its push devices move.
    pub made_here: bool,
}

/// Turns Java's session `java_id` into a Rust session, once (the shared script): a login Spring has already let go
/// (its `expires` key gone), one past the idle or absolute limit, or one the cut-over has ended, never.
///
/// # Errors
/// Redis's.
pub async fn convert(
    redis: &ConnectionManager,
    java_id: &str,
    h: &Handoff,
    now: OffsetDateTime,
    cutover: Option<OffsetDateTime>,
    user_agent: Option<&str>,
) -> redis::RedisResult<Option<Conversion>> {
    let mut ends = (h.last_active + IDLE).min(h.absolute_from() + ABSOLUTE);
    if let Some(cut) = cutover.filter(|cut| h.started < *cut) {
        ends = ends.min(cut + CARRY); // #634 code review: a login from before the cut-over lives no longer than its carry
    }
    if ends <= now || ended_by_update(cutover, h.started, now) {
        return Ok(None);
    }
    let cookie = new_cookie();
    let hash = hash(&cookie);
    let mut fields: Vec<(&str, String)> = vec![
        ("v", "1".to_owned()),
        ("userId", h.user.to_string()),
        ("factor", "done".to_owned()),
        ("started", instant(h.started)),
        ("lastActive", instant(h.last_active)),
        ("authTime", instant(h.auth_time)),
        ("amr", h.amr.to_owned()),
    ];
    if let Some(proof) = h.last_proof {
        fields.push(("lastProof", instant(proof)));
    }
    if let Some(from) = h.clock_from {
        fields.push(("clockFrom", instant(from)));
    }
    if let Some(agent) = user_agent.filter(|a| !a.is_empty()) {
        fields.push(("userAgent", agent.chars().take(300).collect()));
    }
    let script = redis::Script::new(CONVERT);
    let mut call = script.prepare_invoke();
    call.key(more_keys::mapping(java_id))
        .key(keys::rust_session(&hash))
        .key(keys::rust_index(h.user))
        .key(keys::java_expires(java_id))
        .key(more_keys::converted(java_id))
        .arg(&cookie)
        .arg(&hash)
        .arg((ends - now).whole_milliseconds())
        .arg(MAPPING_TTL.whole_milliseconds());
    for (field, value) in &fields {
        call.arg(*field).arg(value);
    }
    let given: Option<String> = call.invoke_async(&mut redis.clone()).await?;
    Ok(given.map(|given| Conversion { made_here: given == cookie, cookie: given }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::datetime;

    fn record(fields: &[(&str, &str)]) -> Record {
        Record { hash: "x".into(), fields: fields.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect() }
    }

    /// The vector both backends judge by (contracts/rust-session-v1.json).
    #[test]
    fn the_shared_vector_is_judged_as_java_judges_it() {
        let vector: serde_json::Value =
            serde_json::from_str(include_str!("../../../../contracts/rust-session-v1.json")).unwrap();
        assert_eq!(vector["cookieName"], COOKIE);
        assert_eq!(hash(vector["cookie"].as_str().unwrap()), vector["sha256"].as_str().unwrap());
        assert_eq!(IDLE.whole_milliseconds(), i128::from(vector["idleMillis"].as_i64().unwrap()));
        assert_eq!(ABSOLUTE.whole_milliseconds(), i128::from(vector["absoluteMillis"].as_i64().unwrap()));
        let base: HashMap<String, String> = vector["record"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_owned()))
            .collect();
        for case in vector["verdicts"].as_array().unwrap() {
            let mut fields = base.clone();
            if let Some(change) = case["change"].as_object() {
                for (k, v) in change {
                    fields.insert(k.clone(), v.as_str().unwrap().to_owned());
                }
            }
            let now = parse_instant(case["now"].as_str().unwrap()).unwrap();
            let cut = case["cutover"].as_str().and_then(parse_instant); // #634: a case may set a cut-over
            let got = judge(&Record { hash: "x".into(), fields }, now, cut);
            let want = if case["accepted"].as_bool().unwrap() {
                Verdict::Accepted
            } else if case["why"] == "pending" {
                Verdict::Pending
            } else if case["why"] == "ended-update" {
                Verdict::EndedByUpdate
            } else {
                Verdict::Refused
            };
            assert_eq!(got, want, "{case}");
        }
    }

    #[test]
    fn a_login_from_before_the_cut_over_ends_with_its_carry() {
        let cut = datetime!(2026-12-20 10:00 UTC);
        let r = record(&[
            ("v", "1"),
            ("userId", "0193d5a1-7f00-7a00-8000-000000000001"),
            ("factor", "done"),
            ("started", "2026-12-19T10:00:00.000Z"),
            ("lastActive", "2026-12-27T09:00:00.000Z"),
            ("authTime", "2026-12-19T10:00:00.000Z"),
        ]);
        assert_eq!(judge(&r, datetime!(2026-12-27 09:59 UTC), Some(cut)), Verdict::Accepted, "inside the carry");
        assert_eq!(judge(&r, datetime!(2026-12-27 10:00 UTC), Some(cut)), Verdict::EndedByUpdate);
        assert_eq!(judge(&r, datetime!(2026-12-27 10:00 UTC), None), Verdict::Accepted, "no cut-over: no end");
        assert!(telling(Some(cut), datetime!(2027-01-05 00:00 UTC)));
        assert!(!telling(Some(cut), datetime!(2027-01-10 10:00 UTC)), "14 days after the carry");
    }

    /// #618 code review: a login carried over from 1.4.3 counts its 14 days from clockFrom, never its start; the cut-over
    /// still reads its start; and a handoff without clockFrom is read as before.
    #[test]
    fn a_carried_over_login_counts_its_fourteen_days_from_clock_from() {
        let fields = |clock: Option<&'static str>| {
            let mut f = vec![
                ("v", "1"),
                ("userId", "0193d5a1-7f00-7a00-8000-000000000001"),
                ("factor", "done"),
                ("started", "2026-11-10T10:00:00.000Z"),
                ("lastActive", "2026-12-24T10:00:00.000Z"),
                ("authTime", "2026-11-10T10:00:00.000Z"),
            ];
            f.extend(clock.map(|c| ("clockFrom", c)));
            f
        };
        let now = datetime!(2026-12-25 10:00 UTC);
        assert_eq!(judge(&record(&fields(None)), now, None), Verdict::Refused, "45 days from its start");
        let carried = record(&fields(Some("2026-12-20T10:00:00.000Z")));
        assert_eq!(judge(&carried, now, None), Verdict::Accepted);
        assert_eq!(judge(&carried, datetime!(2027-01-03 10:00 UTC), None), Verdict::Refused, "clockFrom + 14 d");
        let cut = datetime!(2026-12-20 09:00 UTC);
        assert_eq!(judge(&carried, now, Some(cut)), Verdict::Accepted, "inside the carry");
        assert_eq!(judge(&carried, datetime!(2026-12-27 09:00 UTC), Some(cut)), Verdict::EndedByUpdate, "by its start");

        let with = br#"{"v":1,"factor":"done","userId":"0193d5a1-7f00-7a00-8000-000000000001","started":"2026-11-10T10:00:00Z","lastActive":"2026-12-20T10:00:00Z","authTime":"2026-11-10T10:00:00Z","amr":"pwd","lastProof":null,"clockFrom":"2026-12-20T10:00:00.5Z"}"#;
        let h = handoff(&java_string(with)).unwrap();
        assert_eq!(h.clock_from, Some(datetime!(2026-12-20 10:00:00.5 UTC)));
        assert_eq!(h.absolute_from(), datetime!(2026-12-20 10:00:00.5 UTC));
        let without = br#"{"v":1,"factor":"done","userId":"0193d5a1-7f00-7a00-8000-000000000001","started":"2026-11-10T10:00:00Z","lastActive":"2026-12-20T10:00:00Z","authTime":"2026-11-10T10:00:00Z","amr":"pwd","lastProof":null}"#;
        let h = handoff(&java_string(without)).unwrap();
        assert_eq!((h.clock_from, h.absolute_from()), (None, datetime!(2026-11-10 10:00 UTC)));
    }

    #[test]
    fn instants_are_exactly_three_decimals_in_utc() {
        let at = datetime!(2026-12-20 10:00:00.123_456 UTC);
        assert_eq!(instant(at), "2026-12-20T10:00:00.123Z");
        assert_eq!(parse_instant("2026-12-20T10:00:00.123Z"), Some(datetime!(2026-12-20 10:00:00.123 UTC)));
        for not in
            ["2026-12-20T10:00:00Z", "2026-12-20T10:00:00.1234Z", "2026-12-20T10:00:00.123+00:00", "", "yesterday"]
        {
            assert_eq!(parse_instant(not), None, "{not}");
        }
    }

    fn java_string(text: &[u8]) -> Vec<u8> {
        let mut bytes = vec![0xAC, 0xED, 0x00, 0x05, 0x74];
        bytes.extend(u16::try_from(text.len()).unwrap().to_be_bytes());
        bytes.extend(text);
        bytes
    }

    #[test]
    fn only_a_plain_java_string_is_read() {
        assert_eq!(tc_string(&java_string(b"{\"a\":1}")), Some("{\"a\":1}"));
        let mut longer = java_string(b"abc");
        longer.push(b'd');
        assert_eq!(tc_string(&longer), None, "a length that isn't what follows");
        let mut shorter = java_string(b"abc");
        shorter.pop();
        assert_eq!(tc_string(&shorter), None);
        assert_eq!(tc_string(&java_string("é".as_bytes())), None, "not ASCII");
        let mut object = java_string(b"abc");
        object[4] = 0x73; // TC_OBJECT
        assert_eq!(tc_string(&object), None);
        assert_eq!(tc_string(&[0xAC, 0xED, 0x00, 0x05, 0x74, 0x00]), None);
    }

    #[test]
    fn a_handoff_is_read_as_java_writes_it() {
        let json = br#"{"v":1,"factor":"done","userId":"0193d5a1-7f00-7a00-8000-000000000001","started":"2026-12-20T10:00:00.123456Z","lastActive":"2026-12-21T08:00:00Z","authTime":"2026-12-20T09:59:59.5Z","amr":"pwd otp","lastProof":null}"#;
        let h = handoff(&java_string(json)).unwrap();
        assert_eq!(instant(h.started), "2026-12-20T10:00:00.123Z");
        assert_eq!(instant(h.last_active), "2026-12-21T08:00:00.000Z");
        assert_eq!(instant(h.auth_time), "2026-12-20T09:59:59.500Z");
        assert_eq!((h.amr, h.last_proof), ("pwd otp", None));
        let fallbacks = br#"{"v":1,"factor":"done","userId":"0193d5a1-7f00-7a00-8000-000000000001","started":null,"lastActive":null,"authTime":"2026-12-20T10:00:00Z","amr":"ext","lastProof":"2026-12-20T10:00:00Z"}"#;
        let h = handoff(&java_string(fallbacks)).unwrap();
        assert_eq!(
            (h.started, h.last_active),
            (h.auth_time, h.auth_time),
            "started from the sign-in, active from start"
        );
        for bad in [
            &br#"{"v":2,"factor":"done","userId":"0193d5a1-7f00-7a00-8000-000000000001","authTime":"2026-12-20T10:00:00Z","amr":"pwd"}"#[..],
            br#"{"v":1,"factor":"pending","userId":"0193d5a1-7f00-7a00-8000-000000000001","authTime":"2026-12-20T10:00:00Z","amr":"pwd"}"#,
            br#"{"v":1,"factor":"done","userId":"0193d5a1-7f00-7a00-8000-000000000001","authTime":null,"amr":"pwd"}"#,
            br#"{"v":1,"factor":"done","userId":"0193d5a1-7f00-7a00-8000-000000000001","authTime":"2026-12-20T10:00:00Z","amr":null}"#,
            br#"{"v":1,"factor":"done","userId":"0193d5a1-7f00-7a00-8000-000000000001","authTime":"2026-12-20T10:00:00Z","amr":"otp"}"#,
            br#"{"v":1,"factor":"done","userId":"0193d5a1-7f00-7a00-8000-000000000001","authTime":"2026-12-20T10:00:00+01:00","amr":"pwd"}"#,
        ] {
            assert_eq!(handoff(&java_string(bad)), None, "{}", String::from_utf8_lossy(bad));
        }
    }

    #[test]
    fn a_java_session_id_is_only_ever_a_uuid() {
        let id = "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa";
        let cookie = base64::engine::general_purpose::STANDARD.encode(id);
        assert_eq!(java_session_id(&cookie).as_deref(), Some(id));
        for not in ["8A7F8F62-0D3C-4BB2-9A3C-2F9C3AD1E0AA", "x:*", "8a7f8f620d3c4bb29a3c2f9c3ad1e0aa"] {
            assert_eq!(java_session_id(&base64::engine::general_purpose::STANDARD.encode(not)), None, "{not}");
        }
        assert_eq!(java_session_id("%%%"), None);
    }

    #[test]
    fn new_cookies_are_43_characters_and_differ() {
        let (a, b) = (new_cookie(), new_cookie());
        assert_eq!((a.len(), b.len()), (43, 43));
        assert_ne!(a, b);
    }
}
