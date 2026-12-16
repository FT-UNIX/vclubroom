//! #597 B1: the both-store revocation against a real Redis (and database, for the push service's row). Sessions are
//! planted as each backend writes its keys, Spring's index and expirations members JDK-serialized as Java writes them
//! (#1799: plain strings here hid a 500 in production); only keys and index sets are compared. Skipped without `TEST_REDIS_URL`
//! and `TEST_DATABASE_URL`.

use identity::revocation::{self, Ended, Kept, keys};
use platform::kv::ConnectionManager;
use uuid::Uuid;

async fn exists(redis: &ConnectionManager, key: &str) -> bool {
    let mut r = redis.clone();
    redis::cmd("EXISTS").arg(key).query_async::<i64>(&mut r).await.unwrap() == 1
}

/// A session id as Spring Session's value serializer writes it into a set or sorted set (Java's
/// `TolerantSessionSerializer`: JDK serialization of a `java.lang.String`): `AC ED 00 05 74`, the length, the id.
fn spring(id: &str) -> Vec<u8> {
    let mut bytes = vec![0xAC, 0xED, 0x00, 0x05, 0x74];
    bytes.extend(u16::try_from(id.len()).unwrap().to_be_bytes());
    bytes.extend(id.as_bytes());
    bytes
}

/// Java's principal index, read back as ids.
async fn java_members(redis: &ConnectionManager, user: Uuid) -> Vec<String> {
    let mut r = redis.clone();
    let raw: Vec<Vec<u8>> = redis::cmd("SMEMBERS").arg(keys::java_index(user)).query_async(&mut r).await.unwrap();
    let mut ids: Vec<String> =
        raw.iter().map(|m| identity::sessions::tc_string(m).expect("Java's form").to_owned()).collect();
    ids.sort();
    ids
}

async fn members(redis: &ConnectionManager, key: &str) -> Vec<String> {
    let mut r = redis.clone();
    let mut m: Vec<String> = redis::cmd("SMEMBERS").arg(key).query_async(&mut r).await.unwrap();
    m.sort();
    m
}

/// A Spring Session as Java's repository leaves it: the hash, its expiry marker, the principal index and the sorted set.
async fn java_session(redis: &ConnectionManager, user: Uuid) -> String {
    let id = Uuid::new_v4().to_string();
    let mut r = redis.clone();
    redis::pipe()
        .hset(keys::java_session(&id), "creationTime", "opaque")
        .set(keys::java_expires(&id), "")
        .sadd(keys::java_index(user), spring(&id))
        .zadd(keys::java_expirations(), spring(&id), 1)
        .query_async::<()>(&mut r)
        .await
        .unwrap();
    id
}

/// A Rust record (#1610 B): the record under its hash, and the person's index.
async fn rust_session(redis: &ConnectionManager, user: Uuid) -> String {
    let hash = format!("{:064x}", Uuid::new_v4().as_u128());
    let mut r = redis.clone();
    redis::pipe()
        .hset(keys::rust_session(&hash), "v", "1")
        .sadd(keys::rust_index(user), &hash)
        .query_async::<()>(&mut r)
        .await
        .unwrap();
    hash
}

#[tokio::test]
async fn every_session_ends_in_both_stores_but_the_one_kept() {
    let (Some(redis), Some(pool)) = (platform::testing::redis().await, platform::testing::database().await) else {
        return;
    };
    let user = Uuid::new_v4();
    let (here, there) = (java_session(&redis, user).await, java_session(&redis, user).await);
    let (phone, tablet) = (rust_session(&redis, user).await, rust_session(&redis, user).await);
    let someone_else = Uuid::new_v4();
    let theirs = java_session(&redis, someone_else).await;

    let mut tx = pool.begin().await.unwrap();
    let kept = Kept::Java(here.clone());
    let ended = revocation::revoke_all_except(&redis, &mut tx, user, Some(&kept)).await.unwrap();
    assert_eq!(ended, Ended { java: 1, rust: 2 });
    assert!(exists(&redis, &keys::java_session(&here)).await, "this browser stays");
    assert!(!exists(&redis, &keys::java_session(&there)).await && !exists(&redis, &keys::java_expires(&there)).await);
    assert_eq!(java_members(&redis, user).await, std::slice::from_ref(&here));
    let mut r = redis.clone();
    let left: Option<f64> =
        redis::cmd("ZSCORE").arg(keys::java_expirations()).arg(spring(&there)).query_async(&mut r).await.unwrap();
    assert_eq!(left, None, "its expiration goes, by the bytes Java wrote");
    for hash in [&phone, &tablet] {
        assert!(!exists(&redis, &keys::rust_session(hash)).await, "Rust's records end too");
    }
    assert!(members(&redis, &keys::rust_index(user)).await.is_empty(), "the Rust index is empty");
    assert!(exists(&redis, &keys::java_session(&theirs)).await, "nobody else's");
    // the push service hears of it, with the kept session's hash as Java writes it
    let row: serde_json::Value = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE kind = $1 AND payload->>'userId' = $2 ORDER BY id DESC LIMIT 1",
    )
    .bind(revocation::SIGNED_OUT)
    .bind(user.to_string())
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(row["keptSessionHash"].as_str(), Some(identity::secrets::token_hash(&here).as_str()));

    // Keeping a Rust session instead, then nothing: everything goes
    let kept_rust = rust_session(&redis, user).await;
    let ended = revocation::end_sessions(&redis, user, Some(&Kept::Rust(kept_rust.clone()))).await.unwrap();
    assert_eq!(ended, Ended { java: 1, rust: 0 });
    assert!(exists(&redis, &keys::rust_session(&kept_rust)).await);
    let all = revocation::revoke_all(&redis, &mut tx, user).await.unwrap();
    assert_eq!(all.total(), 1);
    assert!(java_members(&redis, user).await.is_empty(), "nothing left in Java's index");
    tx.rollback().await.unwrap();
}

/// #1799: Java's index members, as Spring writes them, give their ids; a member that isn't one fails the whole read
/// (fail closed: a browser it can't name must not stay signed in while the change says the others are logged out).
#[test]
fn java_s_index_members_read_as_spring_writes_them_or_not_at_all() {
    // a real member, byte for byte: TC_STRING, length 36 (0x24), a UUID
    let id = "6f1c0e2a-0000-4000-8000-000000000001";
    let mut real = vec![0xAC, 0xED, 0x00, 0x05, 0x74, 0x00, 0x24];
    real.extend(id.as_bytes());
    assert_eq!(real, spring(id));
    let decoded = revocation::java_ids(vec![real.clone()]).unwrap();
    assert_eq!(decoded, [(id.to_owned(), real.clone())]);
    assert_eq!(revocation::java_ids(vec![]).unwrap(), Vec::new());
    for stray in [id.as_bytes().to_vec(), vec![0xAC, 0xED, 0x00, 0x05, 0x74, 0x00, 0x25], spring("")] {
        assert!(revocation::java_ids(vec![real.clone(), stray.clone()]).is_err(), "never skipped");
        // #1827: the break-glass's split keeps the readable ones and counts the rest
        assert_eq!(revocation::partition_java(vec![real.clone(), stray]), (vec![(id.to_owned(), real.clone())], 1));
    }
}

/// #1799: an index holding a member that isn't a session id ends nothing at all, and says so.
#[tokio::test]
async fn an_unreadable_member_ends_nothing() {
    let Some(redis) = platform::testing::redis().await else { return };
    let user = Uuid::new_v4();
    let (here, there) = (java_session(&redis, user).await, java_session(&redis, user).await);
    let phone = rust_session(&redis, user).await;
    let mut r = redis.clone();
    redis::cmd("SADD").arg(keys::java_index(user)).arg("not-serialized").query_async::<()>(&mut r).await.unwrap();
    assert!(revocation::end_sessions(&redis, user, Some(&Kept::Java(here.clone()))).await.is_err());
    assert!(exists(&redis, &keys::java_session(&there)).await && exists(&redis, &keys::rust_session(&phone)).await);
}

#[test]
fn the_key_names_are_spring_s_and_section_16_s() {
    let user = Uuid::nil();
    assert_eq!(keys::java_session("s1"), "vclubroom:session:sessions:s1");
    assert_eq!(keys::java_expires("s1"), "vclubroom:session:sessions:expires:s1");
    assert_eq!(
        keys::java_index(user),
        "vclubroom:session:index:org.springframework.session.FindByIndexNameSessionRepository.PRINCIPAL_NAME_INDEX_NAME:\
         00000000-0000-0000-0000-000000000000"
    );
    assert_eq!(keys::rust_session("ab"), "vclubroom:rs:session:ab");
    assert_eq!(keys::rust_index(user), "vclubroom:rs:user:00000000-0000-0000-0000-000000000000");
}

/// #1839: a kept Java login that Rust converted keeps the Rust record it became (the same browser), and push keeps
/// that record's hash; every other session still ends.
#[tokio::test]
async fn a_kept_java_login_keeps_the_rust_session_it_became() {
    let (Some(redis), Some(pool)) = (platform::testing::redis().await, platform::testing::database().await) else {
        return;
    };
    let user = Uuid::new_v4();
    let (here, there) = (java_session(&redis, user).await, java_session(&redis, user).await);
    let (became, other) = (rust_session(&redis, user).await, rust_session(&redis, user).await);
    redis::cmd("SET")
        .arg(identity::sessions::more_keys::converted(&here))
        .arg(&became)
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();

    let mut tx = pool.begin().await.unwrap();
    let ended = revocation::revoke_all_except(&redis, &mut tx, user, Some(&Kept::Java(here.clone()))).await.unwrap();
    assert_eq!(ended, Ended { java: 1, rust: 1 });
    assert!(exists(&redis, &keys::rust_session(&became)).await, "the browser's own Rust session stays");
    assert!(!exists(&redis, &keys::rust_session(&other)).await && !exists(&redis, &keys::java_session(&there)).await);
    let row: serde_json::Value = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE kind = $1 AND payload->>'userId' = $2 ORDER BY id DESC LIMIT 1",
    )
    .bind(revocation::SIGNED_OUT)
    .bind(user.to_string())
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(row["keptSessionHash"].as_str(), Some(became.as_str()), "its push devices moved there");
    tx.rollback().await.unwrap();
}
