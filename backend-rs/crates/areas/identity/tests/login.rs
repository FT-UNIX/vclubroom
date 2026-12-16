//! #597 C2: logging in with a password against a real database and Redis, as Java's login answers, with the throttle
//! in Java's own keys. Skipped without `TEST_DATABASE_URL` and `TEST_REDIS_URL`.

use base64::Engine as _;
use identity::login::{self, Error, Refusal};
use identity::password_check;
use identity::secrets;
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

/// The vector both backends key typed names by (Java's `LoginNamesContractTests` reads it too).
#[test]
fn typed_names_are_keyed_as_java_keys_them() {
    let vector: serde_json::Value =
        serde_json::from_str(include_str!("../../../../contracts/login-names.json")).unwrap();
    for name in vector["names"].as_array().unwrap() {
        let typed = name["typed"].as_str().unwrap();
        assert_eq!(password_check::normalized_name(typed), name["normalized"].as_str().unwrap(), "{typed:?}");
        assert_eq!(password_check::name_subject(typed), name["subject"].as_str().unwrap(), "{typed:?}");
    }
}

/// Someone with a password; their sign-in login and Clubroom name.
async fn person(pool: &PgPool, login: &str, handle: &str, password: &str) -> Uuid {
    let id = identity::test_person(pool, &format!("lg{}", &Uuid::now_v7().simple().to_string()[22..]), None).await;
    sqlx::query("UPDATE identity.users SET login = $2, handle = $3, password_hash = $4 WHERE id = $1")
        .bind(id)
        .bind(login)
        .bind(handle)
        .bind(secrets::hash_password(password).unwrap())
        .execute(pool)
        .await
        .unwrap();
    id
}

fn refused(r: Result<login::LoggedIn, Error>) -> Refusal {
    match r {
        Err(Error::Refused(r)) => r,
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_name_signs_in_to_a_login_first_then_a_clubroom_name() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let tag = &Uuid::now_v7().simple().to_string()[22..];
    let bob = format!("bob{tag}");
    let a = person(&pool, &bob, &format!("ann{tag}"), "a's long password").await;
    let b = person(&pool, &format!("bee{tag}"), &bob, "b's long password").await;
    let mut c = pool.acquire().await.unwrap();
    let signed =
        login::login(&mut c, &redis, &bob.to_uppercase(), "a's long password", None, false, now()).await.unwrap();
    assert_eq!(signed.user, a, "the login wins, in any case");
    assert_eq!(
        refused(login::login(&mut c, &redis, &bob, "b's long password", None, false, now()).await),
        Refusal::InvalidCredentials,
        "B's password doesn't sign in to A"
    );
    let by_handle =
        login::login(&mut c, &redis, &format!("ann{tag}"), "a's long password", None, false, now()).await.unwrap();
    assert_eq!(by_handle.user, a, "A's own Clubroom name signs in to A");
    let b_signed =
        login::login(&mut c, &redis, &format!("bee{tag}"), "b's long password", None, false, now()).await.unwrap();
    assert_eq!(b_signed.user, b);
    assert!(!signed.second_factor_waiting && signed.record.fields["factor"] == "done");
    assert_eq!(signed.record.amr(), Some("pwd"));
    let last: Option<OffsetDateTime> = sqlx::query_scalar("SELECT last_login_at FROM identity.users WHERE id = $1")
        .bind(a)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert!(last.is_some(), "recorded");
}

#[tokio::test]
async fn ten_wrong_pause_the_account_and_the_typed_name_in_java_s_keys() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let tag = &Uuid::now_v7().simple().to_string()[22..];
    let name = format!("tess{tag}");
    let tess = person(&pool, &name, &format!("t{tag}"), "tess's long password").await;
    let mut c = pool.acquire().await.unwrap();
    for _ in 0..10 {
        let r = login::login(&mut c, &redis, &format!("  {}\t", name.to_uppercase()), "nope", None, false, now()).await;
        assert_eq!(refused(r), Refusal::InvalidCredentials);
    }
    let mut r = redis.clone();
    let paused = |key: String| {
        let mut r = r.clone();
        async move { redis::cmd("EXISTS").arg(key).query_async::<bool>(&mut r).await.unwrap() }
    };
    assert!(paused(format!("password-paused:{tess}")).await, "the account, as Java's PasswordCheck keys it");
    assert!(paused(format!("password-paused:{}", password_check::name_subject(&name))).await, "and the typed name");
    let still = login::login(&mut c, &redis, &name, "tess's long password", None, false, now()).await;
    assert!(matches!(refused(still), Refusal::Paused(left) if left > 0), "the right password waits too");
    let told: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'recipients' ? $1
           AND payload->'draft'->>'title' = 'Someone tried to log in to your account'",
    )
    .bind(tess.to_string())
    .fetch_one(&mut *c)
    .await
    .unwrap();
    assert_eq!(told, 1);
    let () = redis::cmd("DEL").arg(format!("password-paused:{tess}")).query_async(&mut r).await.unwrap();
}

#[tokio::test]
async fn a_name_that_isn_t_an_account_pauses_the_same_way_and_tells_nobody() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let nobody = format!("nobody{}", &Uuid::now_v7().simple().to_string()[22..]);
    let mut c = pool.acquire().await.unwrap();
    for _ in 0..10 {
        assert_eq!(
            refused(login::login(&mut c, &redis, &nobody, "nope", None, false, now()).await),
            Refusal::InvalidCredentials
        );
    }
    assert!(matches!(
        refused(login::login(&mut c, &redis, &nobody, "nope", None, false, now()).await),
        Refusal::Paused(_)
    ));
}

#[tokio::test]
async fn a_disabled_account_is_told_after_its_password_and_two_factor_waits_for_the_code() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let tag = &Uuid::now_v7().simple().to_string()[22..];
    let off = person(&pool, &format!("off{tag}"), &format!("o{tag}"), "off's long password").await;
    sqlx::query("UPDATE identity.users SET status = 'DISABLED' WHERE id = $1").bind(off).execute(&pool).await.unwrap();
    let mut c = pool.acquire().await.unwrap();
    assert_eq!(
        refused(login::login(&mut c, &redis, &format!("off{tag}"), "wrong", None, false, now()).await),
        Refusal::InvalidCredentials,
        "a wrong password says nothing of the account"
    );
    assert_eq!(
        refused(login::login(&mut c, &redis, &format!("off{tag}"), "off's long password", None, false, now()).await),
        Refusal::Disabled
    );

    let two = person(&pool, &format!("two{tag}"), &format!("w{tag}"), "two's long password").await;
    sqlx::query("INSERT INTO identity.two_factor (user_id, secret, created_at, confirmed_at) VALUES ($1, '\\x01', now(), now())")
        .bind(two)
        .execute(&pool)
        .await
        .unwrap();
    let waiting =
        login::login(&mut c, &redis, &format!("two{tag}"), "two's long password", None, false, now()).await.unwrap();
    assert!(waiting.second_factor_waiting);
    assert_eq!(waiting.record.fields["factor"], "pending");
    let ttl: i64 = redis::cmd("PTTL")
        .arg(identity::revocation::keys::rust_session(&waiting.record.hash))
        .query_async(&mut redis.clone())
        .await
        .unwrap();
    assert!(ttl > 0 && ttl <= 600_000, "Java's 10 minutes: {ttl}");
    assert_ne!(
        waiting.cookie,
        login::login(&mut c, &redis, &format!("two{tag}"), "two's long password", None, false, now())
            .await
            .unwrap()
            .cookie,
        "a new cookie each time"
    );
}

/// #597 C2: the code at sign-in: a recovery code is used up by it, a wrong one counts as Settings' do; without the
/// second factor on there's nothing to check.
#[tokio::test]
async fn a_recovery_code_finishes_a_sign_in_once() {
    let Some(pool) = platform::testing::database().await else { return };
    let tag = &Uuid::now_v7().simple().to_string()[22..];
    let rae = person(&pool, &format!("rae{tag}"), &format!("r{tag}"), "rae's long password").await;
    let mut c = pool.acquire().await.unwrap();
    assert!(matches!(
        identity::two_factor::verify_sign_in(&mut c, None, rae, None, Some("abcd-efgh-ijkl"), now()).await,
        Err(identity::two_factor::Error::Refused(identity::two_factor::Refusal::NotOn))
    ));
    sqlx::query("INSERT INTO identity.two_factor (user_id, secret, created_at, confirmed_at) VALUES ($1, '\\x01', now(), now())")
        .bind(rae)
        .execute(&mut *c)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO identity.two_factor_recovery_codes (id, user_id, code_hash, created_at) VALUES ($1, $2, $3, now())",
    )
    .bind(Uuid::now_v7())
    .bind(rae)
    .bind(secrets::recovery_code_hash("abcd-efgh-ijkl"))
    .execute(&mut *c)
    .await
    .unwrap();
    assert!(matches!(
        identity::two_factor::verify_sign_in(&mut c, None, rae, Some("123456"), Some("zzzz-zzzz-zzzz"), now()).await,
        Err(identity::two_factor::Error::Refused(identity::two_factor::Refusal::RecoveryCodeWrong))
    ));
    identity::two_factor::verify_sign_in(&mut c, None, rae, Some("ignored"), Some("ABCD EFGH IJKL"), now())
        .await
        .unwrap();
    assert!(
        matches!(
            identity::two_factor::verify_sign_in(&mut c, None, rae, None, Some("abcd-efgh-ijkl"), now()).await,
            Err(identity::two_factor::Error::Refused(identity::two_factor::Refusal::RecoveryCodeWrong))
        ),
        "used up"
    );
    let failed: i32 = sqlx::query_scalar("SELECT failed_attempts FROM identity.two_factor WHERE user_id = $1")
        .bind(rae)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(failed, 1, "the right one reset the count; the used-up one counted");
}

/// #597 C2: logging out ends the Rust session behind the cookie and the Java one the browser also sent, and tells push
/// each signed-in one signed out.
#[tokio::test]
async fn logging_out_ends_both_sessions_and_tells_push() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let tag = &Uuid::now_v7().simple().to_string()[22..];
    let lou = person(&pool, &format!("lou{tag}"), &format!("l{tag}"), "lou's long password").await;
    let mut c = pool.acquire().await.unwrap();
    let signed =
        login::login(&mut c, &redis, &format!("lou{tag}"), "lou's long password", None, false, now()).await.unwrap();
    // a Java login of Lou's in the same browser, handed off as Java writes it
    let java_id = Uuid::new_v4().to_string();
    let json = format!(
        r#"{{"v":1,"factor":"done","userId":"{lou}","started":null,"lastActive":null,"authTime":"2026-12-14T10:00:00Z","amr":"pwd","lastProof":null}}"#
    );
    let mut bytes = vec![0xAC, 0xED, 0x00, 0x05, 0x74];
    bytes.extend(u16::try_from(json.len()).unwrap().to_be_bytes());
    bytes.extend(json.as_bytes());
    redis::pipe()
        .hset(identity::revocation::keys::java_session(&java_id), "sessionAttr:vc:handoff", bytes)
        .set(identity::revocation::keys::java_expires(&java_id), "")
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();
    let mut headers = axum::http::HeaderMap::new();
    let java_cookie = base64::engine::general_purpose::STANDARD.encode(&java_id);
    headers.insert(
        "cookie",
        format!("{}={}; SESSION={java_cookie}", identity::sessions::COOKIE, signed.cookie).parse().unwrap(),
    );
    identity::auth_http::log_out(&mut c, &redis, &headers).await.unwrap();

    assert_eq!(identity::sessions::read(&redis, &signed.cookie).await.unwrap(), None, "the Rust session ended");
    let java_left: bool = redis::cmd("EXISTS")
        .arg(identity::revocation::keys::java_session(&java_id))
        .query_async(&mut redis.clone())
        .await
        .unwrap();
    assert!(!java_left, "the Java one too");
    let told: Vec<String> = sqlx::query_scalar(
        "SELECT payload->>'sessionHash' FROM outbox.messages WHERE kind = 'identity.signed_out' AND payload->>'userId' = $1",
    )
    .bind(lou.to_string())
    .fetch_all(&mut *c)
    .await
    .unwrap();
    assert!(told.contains(&signed.record.hash) && told.contains(&secrets::token_hash(&java_id)), "{told:?}");
}

/// C2's review (privacy): a password longer than bcrypt reads, against an account that has one, is never a match but
/// still costs a bcrypt check, as a wrong one and an unknown name do: timing says nothing either way. Compared by ratio
/// with a wrong password's check on the same hash, so a slow machine can't make it pass or fail by itself.
#[test]
fn a_too_long_password_costs_a_check_like_a_wrong_one() {
    let stored = secrets::hash_password("the account's real password").unwrap();
    secrets::spend_a_check(""); // the fixed hash is made once, on first use: not timed
    let timed = |raw: &str| {
        let started = std::time::Instant::now();
        assert!(!secrets::password_matches(raw, &stored, false));
        started.elapsed()
    };
    let wrong = (0..3).map(|_| timed("not the password")).min().unwrap();
    let too_long = (0..3).map(|_| timed(&"x".repeat(73))).min().unwrap();
    assert!(too_long * 4 >= wrong, "73 bytes took {too_long:?}, a wrong password {wrong:?}");
}

/// C2's review (privacy): on a shared browser, someone signing in ends the Java login the browser still held, and push
/// hears it ended, so the next person never gets the last one's notifications.
#[tokio::test]
async fn signing_in_over_a_java_login_tells_push_it_ended() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let tag = &Uuid::now_v7().simple().to_string()[22..];
    let ana = person(&pool, &format!("ana{tag}"), &format!("a{tag}"), "ana's long password").await;
    let mut c = pool.acquire().await.unwrap();
    // Ana's Java login, push on, left in the shared browser
    let java_id = Uuid::new_v4().to_string();
    let json = format!(
        r#"{{"v":1,"factor":"done","userId":"{ana}","started":null,"lastActive":null,"authTime":"2026-12-14T10:00:00Z","amr":"pwd","lastProof":null}}"#
    );
    let mut bytes = vec![0xAC, 0xED, 0x00, 0x05, 0x74];
    bytes.extend(u16::try_from(json.len()).unwrap().to_be_bytes());
    bytes.extend(json.as_bytes());
    redis::pipe()
        .hset(identity::revocation::keys::java_session(&java_id), "sessionAttr:vc:handoff", bytes)
        .set(identity::revocation::keys::java_expires(&java_id), "")
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();
    let mut headers = axum::http::HeaderMap::new();
    let java_cookie = base64::engine::general_purpose::STANDARD.encode(&java_id);
    headers.insert("cookie", format!("SESSION={java_cookie}").parse().unwrap());
    identity::auth_http::end_sent(&mut c, &redis, &headers).await.unwrap();

    let java_left: bool = redis::cmd("EXISTS")
        .arg(identity::revocation::keys::java_session(&java_id))
        .query_async(&mut redis.clone())
        .await
        .unwrap();
    assert!(!java_left, "Ana's Java login ended");
    let told: Vec<String> = sqlx::query_scalar(
        "SELECT payload->>'sessionHash' FROM outbox.messages WHERE kind = 'identity.signed_out' AND payload->>'userId' = $1",
    )
    .bind(ana.to_string())
    .fetch_all(&mut *c)
    .await
    .unwrap();
    assert_eq!(told, [secrets::token_hash(&java_id)], "push unbinds Ana's devices from it");

    // a Java session still waiting for its code has no handoff: it ends, and push has nothing to unbind
    let waiting = Uuid::new_v4().to_string();
    redis::cmd("SET")
        .arg(identity::revocation::keys::java_expires(&waiting))
        .arg("")
        .query_async::<()>(&mut redis.clone())
        .await
        .unwrap();
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        "cookie",
        format!("SESSION={}", base64::engine::general_purpose::STANDARD.encode(&waiting)).parse().unwrap(),
    );
    identity::auth_http::end_sent(&mut c, &redis, &headers).await.unwrap();
    let gone: bool = !redis::cmd("EXISTS")
        .arg(identity::revocation::keys::java_expires(&waiting))
        .query_async::<bool>(&mut redis.clone())
        .await
        .unwrap();
    assert!(gone);
}

/// #597 C2: PUT /api/me/password keeps this session and ends the others; the forced change only on a temporary
/// password; confirm-identity's words follow whether two-factor is on.
#[tokio::test]
async fn the_password_routes_and_confirm_identity_answer_as_java_s() {
    use identity::sign_in_methods::{self, PasswordChange, Refusal as MethodRefusal, ThisSession};
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let tag = &Uuid::now_v7().simple().to_string()[22..];
    let pat = person(&pool, &format!("pat{tag}"), &format!("p{tag}"), "pat's long password").await;
    let mut c = pool.acquire().await.unwrap();
    let here =
        login::login(&mut c, &redis, &format!("pat{tag}"), "pat's long password", None, false, now()).await.unwrap();
    let there =
        login::login(&mut c, &redis, &format!("pat{tag}"), "pat's long password", None, false, now()).await.unwrap();
    let session = ThisSession {
        kept: Some(identity::revocation::Kept::Rust(here.record.hash.clone())),
        ..ThisSession::default()
    };
    let change = |current| PasswordChange {
        current,
        new: Some("a brand new password"),
        log_out_others: true,
        remove_access: false,
    };
    let refused = |r: Result<(), sign_in_methods::Error>| match r {
        Err(sign_in_methods::Error::Refused(r)) => r,
        other => panic!("{other:?}"),
    };
    assert_eq!(
        refused(
            sign_in_methods::change_own_password(&mut c, &redis, pat, &change(Some("nope")), &session, now()).await
        ),
        MethodRefusal::WrongCurrentPassword
    );
    sign_in_methods::change_own_password(&mut c, &redis, pat, &change(Some("pat's long password")), &session, now())
        .await
        .unwrap();
    assert!(identity::sessions::read(&redis, &here.cookie).await.unwrap().is_some(), "this one stays");
    assert_eq!(identity::sessions::read(&redis, &there.cookie).await.unwrap(), None, "the others end");

    assert!(matches!(
        sign_in_methods::replace_temporary_password(&mut c, pat, Some("another long one"), now()).await,
        Err(sign_in_methods::Error::Refused(MethodRefusal::NoTemporaryPassword))
    ));
    sqlx::query("UPDATE identity.users SET password_must_change = true WHERE id = $1")
        .bind(pat)
        .execute(&mut *c)
        .await
        .unwrap();
    sign_in_methods::replace_temporary_password(&mut c, pat, Some("another long one"), now()).await.unwrap();
    let must: bool = sqlx::query_scalar("SELECT password_must_change FROM identity.users WHERE id = $1")
        .bind(pat)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert!(!must);

    let words = |r: Result<(), identity::two_factor::Error>| match r {
        Err(identity::two_factor::Error::Refused(r)) => r.problem().detail.unwrap_or_default(),
        other => panic!("{other:?}"),
    };
    let confirm = identity::two_factor::confirm_identity;
    assert_eq!(words(confirm(&mut c, &redis, None, pat, None, None, None, now()).await), "Enter your password.");
    confirm(&mut c, &redis, None, pat, Some("another long one"), None, None, now()).await.unwrap();
    sqlx::query("INSERT INTO identity.two_factor (user_id, secret, created_at, confirmed_at) VALUES ($1, '\\x01', now(), now())")
        .bind(pat)
        .execute(&mut *c)
        .await
        .unwrap();
    assert_eq!(
        words(confirm(&mut c, &redis, None, pat, None, None, None, now()).await),
        "Enter your password and a two-factor code."
    );
    assert_eq!(
        words(confirm(&mut c, &redis, None, pat, Some("another long one"), None, None, now()).await),
        "Enter a two-factor code too."
    );
}
