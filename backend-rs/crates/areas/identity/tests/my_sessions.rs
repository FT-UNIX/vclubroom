//! #1807: Settings › Security's sessions against a real Redis (and database, for push's rows): Java's sessions planted
//! as Spring writes them (index members, the User-Agent attribute and the handoff JDK-serialized), Rust's as §16's
//! records. Skipped without `TEST_REDIS_URL` and `TEST_DATABASE_URL`.

use identity::my_sessions::{self, SessionView};
use identity::revocation::{Kept, keys};
use identity::sessions;
use platform::kv::ConnectionManager;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

/// A `java.lang.String` as Spring's value serializer writes it.
fn spring(text: &str) -> Vec<u8> {
    let mut bytes = vec![0xAC, 0xED, 0x00, 0x05, 0x74];
    bytes.extend(u16::try_from(text.len()).unwrap().to_be_bytes());
    bytes.extend(text.as_bytes());
    bytes
}

fn at(t: OffsetDateTime) -> String {
    t.format(&time::format_description::well_known::Rfc3339).unwrap()
}

/// A signed-in Java session of `user`'s, last active at `active`, from `agent`.
async fn java(redis: &ConnectionManager, user: Uuid, active: OffsetDateTime, agent: &str) -> String {
    let id = Uuid::new_v4().to_string();
    let json = format!(
        r#"{{"v":1,"factor":"done","userId":"{user}","started":"{0}","lastActive":"{1}","authTime":"{0}","amr":"pwd","lastProof":null}}"#,
        at(active - Duration::hours(1)),
        at(active)
    );
    redis::pipe()
        .hset(keys::java_session(&id), "sessionAttr:vc:handoff", spring(&json))
        .hset(keys::java_session(&id), "sessionAttr:vclubroom.userAgent", spring(agent))
        .set(keys::java_expires(&id), "")
        .sadd(keys::java_index(user), spring(&id))
        .zadd(keys::java_expirations(), spring(&id), 1)
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();
    id
}

/// A Rust record of `user`'s, last active at `active`, from `agent`; its hash. Instants as §16 writes them (to the
/// millisecond: `sessions::instant`), which the record's reader requires.
async fn rust(redis: &ConnectionManager, user: Uuid, active: OffsetDateTime, agent: &str) -> String {
    let hash = format!("{:064x}", Uuid::new_v4().as_u128());
    let fields = [
        ("v", "1".to_owned()),
        ("userId", user.to_string()),
        ("factor", "done".to_owned()),
        ("started", sessions::instant(active - Duration::hours(1))),
        ("lastActive", sessions::instant(active)),
        ("authTime", sessions::instant(active - Duration::hours(1))),
        ("amr", "pwd".to_owned()),
        ("userAgent", agent.to_owned()),
    ];
    redis::pipe()
        .hset_multiple(keys::rust_session(&hash), &fields)
        .sadd(keys::rust_index(user), &hash)
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();
    hash
}

const MAC: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
const PHONE: &str =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/604.1";

#[tokio::test]
async fn both_stores_are_listed_and_ended() {
    let (Some(redis), Some(pool)) = (platform::testing::redis().await, platform::testing::database().await) else {
        return;
    };
    let user = Uuid::new_v4();
    let now = OffsetDateTime::now_utc();
    let laptop = java(&redis, user, now - Duration::minutes(30), MAC).await;
    let phone = rust(&redis, user, now - Duration::minutes(5), PHONE).await;
    let here = rust(&redis, user, now - Duration::hours(3), MAC).await;
    // idle past its limit: not a session any more
    let _old = rust(&redis, user, now - sessions::IDLE - Duration::hours(1), MAC).await;
    // a Java login Rust converted (#1793 B): listed once, as its Rust session
    let converted = java(&redis, user, now - Duration::minutes(1), MAC).await;
    redis::cmd("SET")
        .arg(sessions::more_keys::converted(&converted))
        .arg(&phone)
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();

    let listed = my_sessions::list(&redis, user, Some(&Kept::Rust(here.clone())), now, None).await.unwrap();
    let ids: Vec<&str> = listed.iter().map(|v| v.id.as_str()).collect();
    let laptop_id = identity::secrets::token_hash(&laptop);
    assert_eq!(ids, [here.as_str(), phone.as_str(), laptop_id.as_str()], "this one first, then by last activity");
    assert_eq!(
        listed[1],
        SessionView {
            id: phone.clone(),
            device: "Safari on an iPhone".into(),
            place: None,
            last_active_at: listed[1].last_active_at,
            current: false,
        }
    );
    assert!(listed[0].current && !listed[2].current);
    assert_eq!(listed[2].device, "Chrome on a Mac");
    let json = serde_json::to_value(&listed[2]).unwrap();
    for field in ["id", "device", "place", "lastActiveAt", "current"] {
        assert!(json.get(field).is_some(), "{field} is written: {json}");
    }
    // Java's current is its own session id, as whoami names it
    let from_java = my_sessions::list(&redis, user, Some(&Kept::Java(laptop.clone())), now, None).await.unwrap();
    assert_eq!(from_java[0].id, laptop_id);

    // ending: the Java one by its listed hash, then a Rust one; push hears of each
    let mut tx = pool.begin().await.unwrap();
    assert!(my_sessions::end(&redis, &mut tx, user, &laptop_id).await.unwrap());
    let exists = |key: String| {
        let redis = redis.clone();
        async move { redis::cmd("EXISTS").arg(key).query_async::<bool>(&mut redis.clone()).await.unwrap() }
    };
    assert!(!exists(keys::java_session(&laptop)).await && !exists(keys::java_expires(&laptop)).await);
    let left: bool = redis::cmd("SISMEMBER")
        .arg(keys::java_index(user))
        .arg(spring(&laptop))
        .query_async(&mut redis.clone())
        .await
        .unwrap();
    assert!(!left, "its index entry goes, by the bytes Java wrote");
    assert!(my_sessions::end(&redis, &mut tx, user, &phone).await.unwrap());
    assert!(!exists(keys::rust_session(&phone)).await);
    let told: Vec<String> = sqlx::query_scalar(
        "SELECT payload->>'sessionHash' FROM outbox.messages WHERE kind = 'identity.signed_out' AND payload->>'userId' = $1",
    )
    .bind(user.to_string())
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert!(told.contains(&laptop_id) && told.contains(&phone), "{told:?}");

    // gone already, someone else's, or not a hash: nothing
    assert!(!my_sessions::end(&redis, &mut tx, user, &phone).await.unwrap());
    let theirs = rust(&redis, Uuid::new_v4(), now, MAC).await;
    assert!(!my_sessions::end(&redis, &mut tx, user, &theirs).await.unwrap());
    assert!(exists(keys::rust_session(&theirs)).await, "someone else's stays");
    assert!(!my_sessions::end(&redis, &mut tx, user, "*").await.unwrap());
    tx.rollback().await.unwrap();
}
