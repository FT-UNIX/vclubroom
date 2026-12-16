//! Ending someone's sessions, in both stores (#597 B1, the code review's both-store revocation; Java's
//! `SessionRevocationService` and #1610 B's `RustSessions`). Until Java is off, a person can be signed in through Java's
//! Spring Session (Redis, indexed by principal) and through the Rust record (#1610 B, ARCHITECTURE.md §16). A logout of
//! the others, a password change, an admin's disable, a merge or a break-glass ends every session of theirs in both, but
//! the one kept (this browser's). Neither store's values are read: only keys and index sets are touched, so the Java
//! objects Spring serialises stay Java's.
//!
//! Spring Session 4.2's indexed repository, namespace `vclubroom:session` (Java's `application.yml`):
//! - the session: `vclubroom:session:sessions:<id>` (a hash), and its expiry marker
//!   `vclubroom:session:sessions:expires:<id>`, whose deletion Spring hears as the session's end (a keyspace event), so
//!   Java closes what it held for it;
//! - the principal's index: `vclubroom:session:index:<PRINCIPAL_NAME_INDEX_NAME>:<user id>` (a set of session ids);
//!   key names are plain strings, but set and sorted-set members go through Spring's value serializer
//!   (`TolerantSessionSerializer`: JDK serialization), so each id is stored as `AC ED 00 05 74`, a length and the id
//!   (#1799). Rust reads the id from those bytes ([`crate::sessions::tc_string`]) and removes a member by them;
//! - the expirations: per minute (`…:expirations:<minute>`, members `expires:<id>`, harmless when left behind: Spring's
//!   sweep finds the marker gone) or one sorted set (`vclubroom:session:sessions:expirations`), cleaned here.
//!
//! The Rust record (#1610 B): `vclubroom:rs:session:<sha256 of the cookie>` and the index `vclubroom:rs:user:<user id>`.
//!
//! Every revocation also tells the push service which browsers signed out (`identity.signed_out`, as Java writes it).

use platform::kv::ConnectionManager;
use platform::outbox::{self, Target};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

const JAVA: &str = "vclubroom:session";
/// Spring's `FindByIndexNameSessionRepository.PRINCIPAL_NAME_INDEX_NAME`.
const PRINCIPAL_INDEX: &str = "org.springframework.session.FindByIndexNameSessionRepository.PRINCIPAL_NAME_INDEX_NAME";
const RUST: &str = "vclubroom:rs";
/// notify's kind for browsers that signed out (`notify::push::SIGNED_OUT`; notify depends on clubs, which depends on
/// this crate).
pub const SIGNED_OUT: &str = "identity.signed_out";

/// The session a revocation keeps: this browser's, in whichever store it lives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kept {
    /// A Spring Session id (Java's `SESSION` cookie), as whoami tells it.
    Java(String),
    /// A Rust record's key hash (#1610 B).
    Rust(String),
}

impl Kept {
    /// From the sign-in check's session id: `rs:<hash>` is a Rust session (#597 C1, #1610 B), anything else Java's.
    #[must_use]
    pub fn from_session_id(id: &str) -> Self {
        id.strip_prefix("rs:").map_or_else(|| Self::Java(id.to_owned()), |hash| Self::Rust(hash.to_owned()))
    }

    /// What the push service keeps of the kept session: the SHA-256 (hex) of its id, as Java's
    /// `SessionRevocationService.hash` writes it; a Rust record is named by its hash already.
    #[must_use]
    pub fn hash(&self) -> String {
        match self {
            Self::Java(id) => crate::secrets::token_hash(id),
            Self::Rust(hash) => hash.clone(),
        }
    }
}

/// The Redis key names, for both stores (public for the tests, which plant sessions as each backend would).
pub mod keys {
    use uuid::Uuid;

    #[must_use]
    pub fn java_session(id: &str) -> String {
        format!("{}:sessions:{id}", super::JAVA)
    }

    #[must_use]
    pub fn java_expires(id: &str) -> String {
        format!("{}:sessions:expires:{id}", super::JAVA)
    }

    #[must_use]
    pub fn java_expirations() -> String {
        format!("{}:sessions:expirations", super::JAVA)
    }

    #[must_use]
    pub fn java_index(user: Uuid) -> String {
        format!("{}:index:{}:{user}", super::JAVA, super::PRINCIPAL_INDEX)
    }

    #[must_use]
    pub fn rust_session(hash: &str) -> String {
        format!("{}:session:{hash}", super::RUST)
    }

    #[must_use]
    pub fn rust_index(user: Uuid) -> String {
        format!("{}:user:{user}", super::RUST)
    }
}

/// How many sessions a revocation ended, in each store.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Ended {
    pub java: usize,
    pub rust: usize,
}

impl Ended {
    #[must_use]
    pub const fn total(self) -> usize {
        self.java + self.rust
    }
}

/// Ends every session of `user` in both stores but `kept`, and tells the push service (in the caller's transaction:
/// the outbox row goes only if the change it belongs to commits; the sessions end at once, as Java's do).
///
/// # Errors
/// Redis's, as a string, or the database's.
pub async fn revoke_all_except(
    redis: &ConnectionManager,
    conn: &mut PgConnection,
    user: Uuid,
    kept: Option<&Kept>,
) -> Result<Ended, String> {
    let ended = end_sessions(redis, user, kept).await.map_err(|e| format!("Redis: {e}"))?;
    // #1839: a kept Java login that became a Rust session keeps its push devices under that record's hash (where the
    // conversion moved them)
    let became = became(redis, kept).await.map_err(|e| format!("Redis: {e}"))?;
    let kept_hash = became.or_else(|| kept.map(Kept::hash));
    let payload = json!({ "userId": user, "keptSessionHash": kept_hash });
    outbox::append(conn, Target::Rust, SIGNED_OUT, &payload).await.map_err(|e| format!("database: {e}"))?;
    Ok(ended)
}

/// Every session of `user`, in both stores.
///
/// # Errors
/// As [`revoke_all_except`].
pub async fn revoke_all(redis: &ConnectionManager, conn: &mut PgConnection, user: Uuid) -> Result<Ended, String> {
    revoke_all_except(redis, conn, user, None).await
}

/// The Rust record a kept Java login became, if Rust converted it (its mark, `vclubroom:rs:converted:<id>`).
async fn became(redis: &ConnectionManager, kept: Option<&Kept>) -> redis::RedisResult<Option<String>> {
    let Some(Kept::Java(id)) = kept else { return Ok(None) };
    redis::cmd("GET").arg(crate::sessions::more_keys::converted(id)).query_async(&mut redis.clone()).await
}

/// #1827: every session of `user` in both stores, for the server's break-glass reset, and how many of Java's index
/// members couldn't be read. Unlike [`revoke_all`] it never fails on those: a lost phone's owner must get back in, and
/// Java ends the sessions behind them while it runs (`SessionsEndBridge`). Push is told as by [`revoke_all`].
///
/// # Errors
/// Redis's, as a string, or the database's.
pub async fn revoke_all_break_glass(
    redis: &ConnectionManager,
    conn: &mut PgConnection,
    user: Uuid,
) -> Result<(Ended, usize), String> {
    let done = end_sessions_lenient(redis, user, None).await.map_err(|e| format!("Redis: {e}"))?;
    let payload = json!({ "userId": user, "keptSessionHash": Value::Null });
    outbox::append(conn, Target::Rust, SIGNED_OUT, &payload).await.map_err(|e| format!("database: {e}"))?;
    Ok(done)
}

/// The Redis half: both indexes read, each session but the kept one deleted with its marker and index entry. #1839:
/// a kept Java login keeps the Rust record it became too (the same browser): ending it left that browser's Rust
/// sign-in check looking at a cookie with nothing behind it.
///
/// # Errors
/// Redis's; and, failing closed (#1799), a member of Java's index that isn't a serialized session id: every member is
/// read before anything is deleted, so a browser this can't name is never silently left signed in.
pub async fn end_sessions(redis: &ConnectionManager, user: Uuid, kept: Option<&Kept>) -> redis::RedisResult<Ended> {
    let members: Vec<Vec<u8>> =
        redis::cmd("SMEMBERS").arg(keys::java_index(user)).query_async(&mut redis.clone()).await?;
    let java = java_ids(members)?;
    end_these(redis, user, kept, &java).await
}

/// #1827: as [`end_sessions`], but the Java index members that aren't serialized ids are left (and counted) instead of
/// failing the whole: only the break-glass reset uses it.
///
/// # Errors
/// Redis's.
pub async fn end_sessions_lenient(
    redis: &ConnectionManager,
    user: Uuid,
    kept: Option<&Kept>,
) -> redis::RedisResult<(Ended, usize)> {
    let members: Vec<Vec<u8>> =
        redis::cmd("SMEMBERS").arg(keys::java_index(user)).query_async(&mut redis.clone()).await?;
    let (java, unreadable) = partition_java(members);
    Ok((end_these(redis, user, kept, &java).await?, unreadable))
}

/// Ends these Java sessions (by id, each member removed by its own bytes) and every Rust record of `user`'s, but the
/// kept one.
async fn end_these(
    redis: &ConnectionManager,
    user: Uuid,
    kept: Option<&Kept>,
    java: &[(String, Vec<u8>)],
) -> redis::RedisResult<Ended> {
    let also_kept = became(redis, kept).await?;
    let mut redis = redis.clone();
    let rust_hashes: Vec<String> = redis::cmd("SMEMBERS").arg(keys::rust_index(user)).query_async(&mut redis).await?;
    let mut ended = Ended::default();
    for (id, member) in java.iter().filter(|(id, _)| kept != Some(&Kept::Java(id.clone()))) {
        redis::pipe()
            .atomic()
            .del(keys::java_session(id))
            .del(keys::java_expires(id))
            .zrem(keys::java_expirations(), member)
            .srem(keys::java_index(user), member)
            .query_async::<()>(&mut redis)
            .await?;
        ended.java += 1;
    }
    for hash in rust_hashes
        .iter()
        .filter(|h| kept != Some(&Kept::Rust((*h).clone())) && also_kept.as_deref() != Some(h.as_str()))
    {
        redis::pipe()
            .atomic()
            .del(keys::rust_session(hash))
            .srem(keys::rust_index(user), hash)
            .query_async::<()>(&mut redis)
            .await?;
        ended.rust += 1;
    }
    Ok(ended)
}

/// Java's index members as (session id, the member's bytes); an error for any member that isn't a session id as
/// Spring writes it (#1799: fail closed, never skip).
///
/// # Errors
/// Redis's `Parse` kind, saying how many members didn't read.
pub fn java_ids(members: Vec<Vec<u8>>) -> redis::RedisResult<Vec<(String, Vec<u8>)>> {
    let (ids, unreadable) = partition_java(members);
    if unreadable > 0 {
        return Err((
            redis::ErrorKind::Parse,
            "Java's session index holds members that aren't serialized session ids",
            format!("{unreadable} of them"),
        )
            .into());
    }
    Ok(ids)
}

/// Java's index members split into (session id, the member's bytes) for those that are ids as Spring writes them, and
/// how many aren't (#1827).
#[must_use]
pub fn partition_java(members: Vec<Vec<u8>>) -> (Vec<(String, Vec<u8>)>, usize) {
    let mut ids = Vec::with_capacity(members.len());
    let mut unreadable = 0usize;
    for member in members {
        match crate::sessions::tc_string(&member).filter(|id| !id.is_empty()) {
            Some(id) => ids.push((id.to_owned(), member)),
            None => unreadable += 1,
        }
    }
    (ids, unreadable)
}
