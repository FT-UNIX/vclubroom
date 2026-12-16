//! #597 C1 against a real Redis: a Java login becomes one Rust session however many requests of a burst ask, never
//! once Spring has let it go, and the Rust session is timed and kept by the shared script. Java's session is planted
//! as Spring Session stores it (the handoff a serialized String). Skipped without `TEST_REDIS_URL`.

use identity::revocation::keys;
use identity::sessions::{self, Verdict, more_keys};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

fn java_string(text: &str) -> Vec<u8> {
    let mut bytes = vec![0xAC, 0xED, 0x00, 0x05, 0x74];
    bytes.extend(u16::try_from(text.len()).unwrap().to_be_bytes());
    bytes.extend(text.as_bytes());
    bytes
}

/// A signed-in Java session, as Spring keeps it (the hash, its `expires` key) with Java's handoff; its id.
async fn java_login(
    redis: &platform::kv::ConnectionManager,
    user: Uuid,
    started: OffsetDateTime,
    alive: bool,
) -> String {
    let id = Uuid::new_v4().to_string();
    let at = |t: OffsetDateTime| t.format(&time::format_description::well_known::Rfc3339).unwrap();
    let json = format!(
        r#"{{"v":1,"factor":"done","userId":"{user}","started":"{}","lastActive":"{}","authTime":"{}","amr":"pwd otp","lastProof":"{}"}}"#,
        at(started),
        at(started + Duration::minutes(30)),
        at(started),
        at(started)
    );
    let mut r = redis.clone();
    let mut pipe = redis::pipe();
    pipe.hset(keys::java_session(&id), "sessionAttr:vc:handoff", java_string(&json))
        .pexpire(keys::java_session(&id), 3_600_000);
    if alive {
        pipe.set(keys::java_expires(&id), "").pexpire(keys::java_expires(&id), 1_800_000);
    }
    pipe.query_async::<()>(&mut r).await.unwrap();
    id
}

#[tokio::test]
async fn a_java_login_becomes_one_rust_session_however_many_ask() {
    let Some(redis) = platform::testing::redis().await else { return };
    let user = Uuid::new_v4();
    let now = OffsetDateTime::now_utc();
    let id = java_login(&redis, user, now - Duration::hours(1), true).await;
    let h = sessions::read_handoff(&redis, &id).await.unwrap().expect("handed off");
    assert_eq!(h.user, user);

    let first = sessions::convert(&redis, &id, &h, now, None, Some("Firefox")).await.unwrap().unwrap();
    let again = sessions::convert(&redis, &id, &h, now, None, Some("Firefox")).await.unwrap().unwrap();
    assert!(first.made_here && !again.made_here, "the burst's second request reuses the first's");
    assert_eq!(first.cookie, again.cookie);
    let record = sessions::read(&redis, &first.cookie).await.unwrap().expect("the Rust session");
    assert_eq!(sessions::judge(&record, now, None), Verdict::Accepted);
    assert_eq!(record.user(), Some(user));
    assert_eq!(record.amr(), Some("pwd otp"));
    assert_eq!(record.started().map(sessions::instant), Some(sessions::instant(h.started)), "the Java login's start");
    assert_eq!(record.fields.get("userAgent").map(String::as_str), Some("Firefox"));

    let mut r = redis.clone();
    let members: Vec<String> = redis::cmd("SMEMBERS").arg(keys::rust_index(user)).query_async(&mut r).await.unwrap();
    assert_eq!(members, std::slice::from_ref(&record.hash), "indexed, once");
    let mark: Option<String> = redis::cmd("GET").arg(more_keys::converted(&id)).query_async(&mut r).await.unwrap();
    assert_eq!(mark, Some(record.hash.clone()), "Java's mark names the Rust session");
    let ttl: i64 = redis::cmd("PTTL").arg(more_keys::mapping(&id)).query_async(&mut r).await.unwrap();
    assert!(ttl > 0 && ttl <= 120_000, "the raw cookie is kept 120 s at most: {ttl}");
    let ttl: i64 = redis::cmd("PTTL").arg(keys::rust_session(&record.hash)).query_async(&mut r).await.unwrap();
    let expected = (h.last_active + sessions::IDLE).min(h.started + sessions::ABSOLUTE) - now;
    assert!((expected.whole_milliseconds() - i128::from(ttl)).abs() < 5_000, "timed as the script times it: {ttl}");
}

#[tokio::test]
async fn a_login_spring_let_go_or_past_its_time_is_never_converted() {
    let Some(redis) = platform::testing::redis().await else { return };
    let user = Uuid::new_v4();
    let now = OffsetDateTime::now_utc();
    let gone = java_login(&redis, user, now - Duration::hours(1), false).await;
    let h = sessions::read_handoff(&redis, &gone).await.unwrap().unwrap();
    assert_eq!(sessions::convert(&redis, &gone, &h, now, None, None).await.unwrap(), None, "expired for Spring");

    let old = java_login(&redis, user, now - Duration::days(15), true).await;
    let h = sessions::read_handoff(&redis, &old).await.unwrap().unwrap();
    assert_eq!(sessions::convert(&redis, &old, &h, now, None, None).await.unwrap(), None, "past the absolute limit");

    let carried = java_login(&redis, user, now - Duration::days(9), true).await;
    let h = sessions::read_handoff(&redis, &carried).await.unwrap().unwrap();
    let cut = Some(now - Duration::days(8));
    assert_eq!(sessions::convert(&redis, &carried, &h, now, cut, None).await.unwrap(), None, "ended by the update");

    let mut r = redis.clone();
    let members: Vec<String> = redis::cmd("SMEMBERS").arg(keys::rust_index(user)).query_async(&mut r).await.unwrap();
    assert!(members.is_empty(), "no Rust session made");
}

#[tokio::test]
async fn activity_keeps_a_rust_session_and_a_revoked_one_stays_gone() {
    let Some(redis) = platform::testing::redis().await else { return };
    let user = Uuid::new_v4();
    let now = OffsetDateTime::now_utc();
    let id = java_login(&redis, user, now - Duration::hours(2), true).await;
    let h = sessions::read_handoff(&redis, &id).await.unwrap().unwrap();
    let cookie = sessions::convert(&redis, &id, &h, now, None, None).await.unwrap().unwrap().cookie;
    let record = sessions::read(&redis, &cookie).await.unwrap().unwrap();
    assert!(sessions::active(&redis, &record, now).await.unwrap());
    let after = sessions::read(&redis, &cookie).await.unwrap().unwrap();
    assert_eq!(after.fields["lastActive"], sessions::instant(now));
    assert!(sessions::active(&redis, &record, now - Duration::minutes(1)).await.unwrap());
    let after = sessions::read(&redis, &cookie).await.unwrap().unwrap();
    assert_eq!(after.fields["lastActive"], sessions::instant(now), "never moves back");
    sessions::revoke(&redis, &record.hash, user).await.unwrap();
    assert!(!sessions::active(&redis, &record, now).await.unwrap(), "a revoke is never undone");
    assert_eq!(sessions::read(&redis, &cookie).await.unwrap(), None);
}

#[tokio::test]
async fn a_handoff_that_isnt_a_plain_string_is_none() {
    let Some(redis) = platform::testing::redis().await else { return };
    let id = Uuid::new_v4().to_string();
    let mut r = redis.clone();
    let mut object = java_string("{}");
    object[4] = 0x73;
    redis::cmd("HSET")
        .arg(keys::java_session(&id))
        .arg("sessionAttr:vc:handoff")
        .arg(object)
        .query_async::<()>(&mut r)
        .await
        .unwrap();
    assert_eq!(sessions::read_handoff(&redis, &id).await.unwrap(), None);
    assert_eq!(sessions::read_handoff(&redis, &Uuid::new_v4().to_string()).await.unwrap(), None, "no session");
}

/// #598 F5: the gateway's sweep asks which sessions still hold, by whoami's handle, in one round trip.
#[tokio::test]
async fn session_alive_answers_for_each_handle_as_whoami_names_it() {
    let Some(redis) = platform::testing::redis().await else { return };
    let user = Uuid::new_v4();
    let now = OffsetDateTime::now_utc();
    let live_java = java_login(&redis, user, now - Duration::hours(1), true).await;
    let gone_java = java_login(&redis, user, now - Duration::hours(1), false).await; // Spring let it go
    let old_java = java_login(&redis, user, now - sessions::ABSOLUTE - Duration::hours(1), true).await; // past its time
    let h = sessions::read_handoff(&redis, &live_java).await.unwrap().expect("handed off");
    let rust = sessions::convert(&redis, &live_java, &h, now, None, None).await.unwrap().unwrap();
    let rust_hash = sessions::hash(&rust.cookie);

    let handles: Vec<sessions::Handle> = [
        live_java.clone(),
        gone_java,
        old_java,
        format!("rs:{rust_hash}"),
        format!("rs:{}", sessions::hash("never-a-cookie")),
    ]
    .iter()
    .map(|h| sessions::Handle::parse(h).expect("whoami's form"))
    .collect();
    assert_eq!(sessions::session_alive(&redis, &handles, now, None).await.unwrap(), [true, false, false, true, false]);
    assert_eq!(sessions::session_alive(&redis, &[], now, None).await.unwrap(), Vec::<bool>::new());

    // the cut-over ends a Java login from before it once the carry-over is over, as it ends the Rust one
    let before = java_login(&redis, user, now - Duration::days(8), true).await; // within its idle and absolute limits
    let before = [sessions::Handle::parse(&before).expect("an id")];
    assert_eq!(sessions::session_alive(&redis, &before, now, None).await.unwrap(), [true]);
    let cutover = Some(now - sessions::CARRY - Duration::minutes(1));
    assert_eq!(sessions::session_alive(&redis, &before, now, cutover).await.unwrap(), [false]);

    assert_eq!(sessions::Handle::parse("rs:not-a-hash"), None);
    assert_eq!(sessions::Handle::parse("not-a-session-id"), None);

    // #1793 B: the converted Java login lives on only as its Rust session: once that has ended, so has the Java one
    redis::cmd("DEL").arg(keys::rust_session(&rust_hash)).query_async::<()>(&mut redis.clone()).await.unwrap();
    assert_eq!(sessions::session_alive(&redis, &handles[..1], now, None).await.unwrap(), [false]);
}

/// #1793 B: a Java login is converted once. After the burst's 120 s, the same Java cookie gets nothing: the Rust
/// session it became is the login, and once that has ended (here: its record gone, as after a logout), no new one is made.
#[tokio::test]
async fn a_java_login_is_converted_once() {
    let Some(redis) = platform::testing::redis().await else { return };
    let user = Uuid::new_v4();
    let now = OffsetDateTime::now_utc();
    let java = java_login(&redis, user, now - Duration::hours(1), true).await;
    let h = sessions::read_handoff(&redis, &java).await.unwrap().expect("handed off");
    let made = sessions::convert(&redis, &java, &h, now, None, None).await.unwrap().expect("converted");
    let again = sessions::convert(&redis, &java, &h, now, None, None).await.unwrap().expect("the burst's");
    assert_eq!((again.cookie.as_str(), again.made_here), (made.cookie.as_str(), false));

    redis::pipe()
        .del(more_keys::mapping(&java))
        .del(keys::rust_session(&sessions::hash(&made.cookie)))
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();
    assert!(sessions::convert(&redis, &java, &h, now, None, None).await.unwrap().is_none(), "never a second session");
    let index: Vec<String> =
        redis::cmd("SMEMBERS").arg(keys::rust_index(user)).query_async(&mut redis.clone()).await.unwrap();
    assert_eq!(index, [sessions::hash(&made.cookie)], "nothing new in the person's sessions");
}
