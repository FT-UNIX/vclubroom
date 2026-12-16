//! #1338 (FA-2): the break-glass command against a real database and Redis. Skipped without `TEST_DATABASE_URL` and
//! `TEST_REDIS_URL`.

use server::setup::{Outcome, reset_two_factor};
use time::OffsetDateTime;

#[tokio::test]
async fn the_break_glass_turns_two_factor_off_audits_and_emails() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let now = OffsetDateTime::now_utc();
    assert_eq!(
        reset_two_factor(&pool, &redis, "nobody-here", now).await.unwrap(),
        (Outcome::NoAccount("nobody-here".into()), 0)
    );

    let id = identity::test_person(&pool, "glass", None).await;
    let login: String =
        sqlx::query_scalar("SELECT handle FROM identity.users WHERE id = $1").bind(id).fetch_one(&pool).await.unwrap();
    // #1827: the lost phone signed in through a Rust session (a §16 record and the person's index, as Rust writes them)
    let phone = format!("{:064x}", uuid::Uuid::new_v4().as_u128());
    let at = identity::sessions::instant(now);
    let fields = [
        ("v", "1".to_owned()),
        ("userId", id.to_string()),
        ("factor", "done".to_owned()),
        ("started", at.clone()),
        ("lastActive", at.clone()),
        ("authTime", at),
        ("amr", "pwd otp".to_owned()),
    ];
    redis::pipe()
        .hset_multiple(identity::revocation::keys::rust_session(&phone), &fields)
        .sadd(identity::revocation::keys::rust_index(id), &phone)
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();
    let outcome = reset_two_factor(&pool, &redis, &login.to_uppercase(), now).await.unwrap();
    assert_eq!(outcome, (Outcome::Reset(login.clone()), 0));
    let audited: (uuid::Uuid, String) = sqlx::query_as(
        "SELECT actor_id, details->>'by' FROM audit.entries WHERE action = 'USER_TWO_FACTOR_RESET' AND target_id = $1",
    )
    .bind(id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audited, (uuid::Uuid::nil(), "Clubroom setup".to_owned()));
    let asked: serde_json::Value = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'recipients' ? $1::text",
    )
    .bind(id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(asked["draft"]["type"], "TWO_FACTOR_RESET");
    assert_eq!(asked["draft"]["link"], "/settings/security");
    // the design lead's words, one builder with an admin's reset (identity::two_factor_off pins them)
    assert_eq!(asked["draft"]["title"], "Two-factor login was turned off on your account");
    let body = asked["draft"]["body"].as_str().expect("a body");
    assert!(
        body.starts_with("It was turned off from the server on ") && body.contains(" (Lisbon time), after a request"),
        "{body}"
    );
    let ended: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE target = 'java' AND kind = 'identity.sessions_end' AND payload->>'userId' = $1
           AND (payload->>'before')::timestamptz IS NOT NULL",
    )
    .bind(id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(ended, 1, "its sessions end too");
    // #1827: the Rust session ends at once, and push unbinds every device of theirs
    let left: bool = redis::cmd("EXISTS")
        .arg(identity::revocation::keys::rust_session(&phone))
        .query_async(&mut redis.clone())
        .await
        .unwrap();
    assert!(!left, "the lost phone is signed out");
    let unbound: Option<serde_json::Value> = sqlx::query_scalar(
        "SELECT payload->'keptSessionHash' FROM outbox.messages WHERE target = 'rust' AND kind = 'identity.signed_out'
           AND payload->>'userId' = $1",
    )
    .bind(id.to_string())
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert_eq!(unbound, Some(serde_json::Value::Null), "push unbinds all of them, the phone's included");
}

/// #1827's review: a stray member of Java's session index (one that isn't a serialized id) never stops the break-glass:
/// the reset goes through, the Rust session ends, push hears of it, and the stray one is counted (and said on stderr).
#[tokio::test]
async fn a_stray_java_index_member_never_stops_the_break_glass() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let now = OffsetDateTime::now_utc();
    let id = identity::test_person(&pool, "stray", None).await;
    let login: String =
        sqlx::query_scalar("SELECT handle FROM identity.users WHERE id = $1").bind(id).fetch_one(&pool).await.unwrap();
    let phone = format!("{:064x}", uuid::Uuid::new_v4().as_u128());
    let at = identity::sessions::instant(now);
    let fields = [
        ("v", "1".to_owned()),
        ("userId", id.to_string()),
        ("factor", "done".to_owned()),
        ("started", at.clone()),
        ("lastActive", at.clone()),
        ("authTime", at),
        ("amr", "pwd otp".to_owned()),
    ];
    redis::pipe()
        .hset_multiple(identity::revocation::keys::rust_session(&phone), &fields)
        .sadd(identity::revocation::keys::rust_index(id), &phone)
        .sadd(identity::revocation::keys::java_index(id), "plain-id")
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();

    let outcome = reset_two_factor(&pool, &redis, &login, now).await.unwrap();
    assert_eq!(outcome, (Outcome::Reset(login), 1), "reset, one entry unread");
    let left: bool = redis::cmd("EXISTS")
        .arg(identity::revocation::keys::rust_session(&phone))
        .query_async(&mut redis.clone())
        .await
        .unwrap();
    assert!(!left, "the lost phone's Rust session ends anyway");
    let told: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE target = 'rust' AND kind = 'identity.signed_out'
           AND payload->>'userId' = $1",
    )
    .bind(id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(told, 1, "push hears of it");
}
