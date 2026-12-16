//! #597 C1: the Rust sign-in check against a real database and Redis: the answers Java's whoami gives, a Java login
//! turned over once with its push devices following, and what's refused. Java's session is planted as Spring Session
//! stores it. Skipped without `TEST_DATABASE_URL` and `TEST_REDIS_URL`.

use axum::http::{HeaderMap, HeaderName, HeaderValue};
use base64::Engine as _;
use identity::revocation::keys;
use identity::sessions;
use identity::whoami::{self, Answer};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

fn headers(pairs: &[(&'static str, String)]) -> HeaderMap {
    let mut h = HeaderMap::new();
    for (name, value) in pairs {
        h.append(HeaderName::from_static(name), HeaderValue::from_str(value).unwrap());
    }
    h
}

fn java_string(text: &str) -> Vec<u8> {
    let mut bytes = vec![0xAC, 0xED, 0x00, 0x05, 0x74];
    bytes.extend(u16::try_from(text.len()).unwrap().to_be_bytes());
    bytes.extend(text.as_bytes());
    bytes
}

/// A signed-in Java login as Spring keeps it, with Java's handoff; its `SESSION` cookie value.
async fn java_login(redis: &platform::kv::ConnectionManager, user: Uuid, amr: &str) -> (String, String) {
    let id = Uuid::new_v4().to_string();
    let at = (OffsetDateTime::now_utc() - Duration::hours(1))
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap();
    let json = format!(
        r#"{{"v":1,"factor":"done","userId":"{user}","started":"{at}","lastActive":"{at}","authTime":"{at}","amr":"{amr}","lastProof":"{at}"}}"#
    );
    redis::pipe()
        .hset(keys::java_session(&id), "sessionAttr:vc:handoff", java_string(&json))
        .set(keys::java_expires(&id), "")
        .pexpire(keys::java_expires(&id), 1_800_000)
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();
    let cookie = base64::engine::general_purpose::STANDARD.encode(&id);
    (id, cookie)
}

fn cookie_of(answer: &Answer) -> String {
    let set = answer.set_cookie.as_deref().expect("a new cookie");
    set.strip_prefix("__Host-vc_session=").unwrap().split(';').next().unwrap().to_owned()
}

#[tokio::test]
async fn a_java_login_is_turned_over_once_and_answers_as_a_session() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let user = identity::test_person(&pool, &format!("wh{}", &Uuid::now_v7().simple().to_string()[20..]), None).await;
    let (java_id, java_cookie) = java_login(&redis, user, "pwd otp").await;
    let now = OffsetDateTime::now_utc();
    let asked = headers(&[
        ("cookie", format!("SESSION={java_cookie}")),
        ("x-vc-original-method", "GET".into()),
        ("x-vc-original-uri", "/api/clubs".into()),
    ]);

    let first = whoami::decide(&pool, &redis, &asked, now, None).await.unwrap();
    assert_eq!(first.verdict, "session");
    assert_eq!(first.header("x-vc-user-id"), Some(user.to_string().as_str()));
    assert_eq!(first.header("x-vc-amr"), Some("pwd otp"));
    assert_eq!(first.header("x-vc-admin"), Some("false"));
    let cookie = cookie_of(&first);
    assert_eq!(first.header("x-vc-session-id"), Some(format!("rs:{}", sessions::hash(&cookie)).as_str()));
    assert!(first.set_cookie.as_deref().unwrap().ends_with("; Path=/; Secure; HttpOnly; SameSite=Lax"));

    // the page's other requests of the burst: the same session, and the push devices move once
    let again = whoami::decide(&pool, &redis, &asked, now, None).await.unwrap();
    assert_eq!(cookie_of(&again), cookie);
    let moved: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE kind = $1 AND payload->>'userId' = $2 AND target = 'rust'",
    )
    .bind(whoami::SESSION_CONVERTED)
    .bind(user.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(moved, 1);
    let payload: serde_json::Value =
        sqlx::query_scalar("SELECT payload FROM outbox.messages WHERE kind = $1 AND payload->>'userId' = $2")
            .bind(whoami::SESSION_CONVERTED)
            .bind(user.to_string())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(payload["from"], identity::secrets::token_hash(&java_id));
    assert_eq!(payload["to"], sessions::hash(&cookie));

    // with the new cookie: the Rust session itself, no new cookie
    let rust = headers(&[("cookie", format!("{}={cookie}; SESSION={java_cookie}", sessions::COOKIE))]);
    let answer = whoami::decide(&pool, &redis, &rust, now, None).await.unwrap();
    assert_eq!((answer.verdict, answer.set_cookie.as_deref()), ("session", None));

    // #1793 B: once the Rust session has ended (its record gone, as after a logout) and the burst is over, the Java
    // cookie alone brings nobody back
    redis::pipe()
        .del(sessions::more_keys::mapping(&java_id))
        .del(keys::rust_session(&sessions::hash(&cookie)))
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();
    let after = whoami::decide(&pool, &redis, &asked, now, None).await.unwrap();
    assert_eq!((after.verdict, after.set_cookie.as_deref()), ("anonymous", None));
}

#[tokio::test]
async fn what_the_check_refuses() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let tag = &Uuid::now_v7().simple().to_string()[20..];
    let now = OffsetDateTime::now_utc();
    // nobody, and a token (Java's until E)
    assert_eq!(whoami::decide(&pool, &redis, &HeaderMap::new(), now, None).await.unwrap().verdict, "anonymous");
    let bearer = headers(&[("authorization", "Bearer vcp_x".into())]);
    assert_eq!(whoami::decide(&pool, &redis, &bearer, now, None).await.unwrap().verdict, "invalid-token");

    // a disabled account's login: nobody's
    let eve = identity::test_person(&pool, &format!("wh{tag}e"), None).await;
    let (_, eve_cookie) = java_login(&redis, eve, "pwd").await;
    sqlx::query("UPDATE identity.users SET status = 'DISABLED' WHERE id = $1").bind(eve).execute(&pool).await.unwrap();
    let asked = headers(&[("cookie", format!("SESSION={eve_cookie}"))]);
    assert_eq!(whoami::decide(&pool, &redis, &asked, now, None).await.unwrap().verdict, "anonymous");

    // a temporary password gates a password sign-in, never a 42 one
    let tim = identity::test_person(&pool, &format!("wh{tag}t"), None).await;
    sqlx::query("UPDATE identity.users SET password_must_change = true WHERE id = $1")
        .bind(tim)
        .execute(&pool)
        .await
        .unwrap();
    let (_, pwd) = java_login(&redis, tim, "pwd").await;
    let asked = headers(&[("cookie", format!("SESSION={pwd}"))]);
    let gated = whoami::decide(&pool, &redis, &asked, now, None).await.unwrap();
    assert_eq!(gated.verdict, "password-change-required");
    // with the session's facts: at rust-login the password change is Rust's and keeps this session by its id
    assert!(
        gated.header("x-vc-session-id").is_some_and(|id| id.starts_with("rs:")),
        "{:?}",
        gated.header("x-vc-session-id")
    );
    assert_eq!(gated.header("x-vc-amr"), Some("pwd"));
    assert!(gated.header("x-vc-auth-time").is_some_and(|t| !t.is_empty()));
    assert_eq!(gated.header("x-vc-user-id"), Some(tim.to_string().as_str()));
    let (_, ext) = java_login(&redis, tim, "ext").await;
    let asked = headers(&[("cookie", format!("SESSION={ext}"))]);
    assert_eq!(whoami::decide(&pool, &redis, &asked, now, None).await.unwrap().verdict, "session");

    // a login past the update's carry: told why
    let old = identity::test_person(&pool, &format!("wh{tag}o"), None).await;
    let (_, old_cookie) = java_login(&redis, old, "pwd").await;
    let asked = headers(&[("cookie", format!("SESSION={old_cookie}"))]);
    let cut = Some(now); // the login (an hour ago) came before it
    let carried = whoami::decide(&pool, &redis, &asked, now + Duration::days(7) - Duration::minutes(1), cut).await;
    assert_eq!(carried.unwrap().verdict, "session", "within the carry");
    let told = whoami::decide(&pool, &redis, &asked, now + Duration::days(7), cut).await.unwrap();
    assert_eq!(told.verdict, "ended-update");

    // a stale Java cookie whose session is gone, in the weeks people are told why
    let gone = base64::engine::general_purpose::STANDARD.encode(Uuid::new_v4().to_string());
    let asked = headers(&[("cookie", format!("SESSION={gone}"))]);
    assert_eq!(
        whoami::decide(&pool, &redis, &asked, now, Some(now - Duration::days(8))).await.unwrap().verdict,
        "ended-update"
    );
    assert_eq!(whoami::decide(&pool, &redis, &asked, now, None).await.unwrap().verdict, "anonymous");
}
