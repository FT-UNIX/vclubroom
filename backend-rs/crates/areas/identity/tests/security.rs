//! #597 B1 against a real database and Redis: tokens, the second factor and the password as Java's `AccessTokenService`,
//! `TwoFactorService`, `PasswordCheck` and `SignInMethodsService` decide. Skipped without `TEST_DATABASE_URL` (and,
//! for what asks a password, `TEST_REDIS_URL`).

use identity::password_check::Refusal as PasswordRefusal;
use identity::revocation::{self, Kept as KeptSession};
use identity::secrets::{self, TwoFactorKey};
use identity::sign_in_methods::{self, PasswordChange, Refusal as MethodRefusal, ThisSession};
use identity::tokens::{self, Refusal as TokenRefusal};
use identity::two_factor::{self, FirstFactor, Refusal as TwoFactorRefusal};
use sqlx::{PgConnection, PgPool};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

/// A session id as Spring Session's value serializer writes it into its principal index (JDK serialization, #1799).
fn spring(id: &str) -> Vec<u8> {
    let mut bytes = vec![0xAC, 0xED, 0x00, 0x05, 0x74];
    bytes.extend(u16::try_from(id.len()).unwrap().to_be_bytes());
    bytes.extend(id.as_bytes());
    bytes
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

/// Someone whose password is `password` (None: a 42-only account, linked).
async fn person(pool: &PgPool, password: Option<&str>) -> Uuid {
    let id = identity::test_person(pool, "sec", None).await;
    match password {
        Some(p) => {
            sqlx::query("UPDATE identity.users SET password_hash = $2 WHERE id = $1")
                .bind(id)
                .bind(secrets::hash_password(p).unwrap())
                .execute(pool)
                .await
                .unwrap();
        }
        // a 42-only account: linked and without a password at once (ck_users_sign_in_method wants one of them)
        None => {
            sqlx::query(
                "UPDATE identity.users SET password_hash = NULL, ft_id = $2, ft_login = $3, auth_provider = 'FORTY_TWO'
                  WHERE id = $1",
            )
            .bind(id)
            .bind(i64::try_from(id.as_u128() % 1_000_000_000).unwrap())
            .bind(format!("stu{}", &id.simple().to_string()[24..]))
            .execute(pool)
            .await
            .unwrap();
        }
    }
    id
}

async fn notices(conn: &mut PgConnection, user: Uuid, kind: &str) -> Vec<(String, String)> {
    sqlx::query_as(
        "SELECT payload->'draft'->>'title', payload->'draft'->>'body' FROM outbox.messages
          WHERE kind = 'notify.requested' AND payload->'draft'->>'type' = $2 AND payload->'recipients' ? $1 ORDER BY id",
    )
    .bind(user.to_string())
    .bind(kind)
    .fetch_all(&mut *conn)
    .await
    .unwrap()
}

fn token_refusal<T: std::fmt::Debug>(r: Result<T, tokens::Error>) -> TokenRefusal {
    match r {
        Err(tokens::Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

fn two_factor_refusal<T: std::fmt::Debug>(r: Result<T, two_factor::Error>) -> TwoFactorRefusal {
    match r {
        Err(two_factor::Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

fn method_refusal<T: std::fmt::Debug>(r: Result<T, sign_in_methods::Error>) -> MethodRefusal {
    match r {
        Err(sign_in_methods::Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

#[tokio::test]
async fn tokens_are_made_listed_capped_and_revoked_as_java_does() {
    let Some(pool) = platform::testing::database().await else { return };
    let me = person(&pool, Some("right-password-1")).await;
    let mut c = pool.acquire().await.unwrap();
    let s = |v: &[&str]| v.iter().map(|x| (*x).to_owned()).collect::<Vec<_>>();

    assert_eq!(
        token_refusal(tokens::create(&mut c, me, "x", &s(&["forum:read", "nope"]), None, now()).await),
        TokenRefusal::ScopesInvalid
    );
    assert_eq!(
        token_refusal(
            tokens::create(&mut c, me, "x", &s(&["forum:read"]), Some(now() - Duration::seconds(1)), now()).await
        ),
        TokenRefusal::ExpiryPast
    );
    let made =
        tokens::create(&mut c, me, "  Script  ", &s(&["forum:write", "profile:read"]), None, now()).await.unwrap();
    assert_eq!(made.token.len(), 51);
    assert_eq!(made.details.name, "Script", "stored stripped");
    assert_eq!(made.details.scopes, ["profile:read", "forum:write"], "the catalogue's order");
    assert_eq!(made.details.last_four, made.token[47..]);
    let told = notices(&mut c, me, "SIGN_IN_METHOD_CHANGED").await;
    assert_eq!(told[0].0, "New token “  Script  ” created", "the name as it was sent");
    assert!(told[0].1.ends_with("then log out other devices and change your password."), "{told:?}");
    let stored: String = sqlx::query_scalar("SELECT token_hash FROM identity.personal_access_tokens WHERE id = $1")
        .bind(made.details.id)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(stored, secrets::token_hash(&made.token));

    for i in 0..4 {
        tokens::create(&mut c, me, &format!("t{i}"), &s(&["clubs:read"]), None, now()).await.unwrap();
    }
    assert_eq!(
        token_refusal(tokens::create(&mut c, me, "sixth", &s(&["clubs:read"]), None, now()).await),
        TokenRefusal::LimitReached
    );
    let list = tokens::list(&mut c, me, now()).await.unwrap();
    assert_eq!(list.len(), 5);
    assert_eq!(list[4].id, made.details.id, "newest first");
    tokens::revoke(&mut c, me, made.details.id, now()).await.unwrap();
    assert_eq!(token_refusal(tokens::revoke(&mut c, me, made.details.id, now()).await), TokenRefusal::NotFound);
    assert_eq!(
        token_refusal(tokens::revoke(&mut c, Uuid::now_v7(), list[0].id, now()).await),
        TokenRefusal::NotFound,
        "not theirs"
    );
    tokens::create(&mut c, me, "again", &s(&["clubs:read"]), None, now()).await.unwrap();
}

#[tokio::test]
async fn the_second_factor_turns_on_counts_wrong_codes_and_turns_off() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let me = person(&pool, Some("right-password-1")).await;
    let key = TwoFactorKey::parse(Some("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=")).unwrap().unwrap();
    let mut c = pool.acquire().await.unwrap();

    // the password first, counted even when the server has no key
    assert_eq!(
        two_factor_refusal(two_factor::start(&mut c, &redis, None, me, Some("nope"), None, now()).await),
        TwoFactorRefusal::Password(PasswordRefusal::Wrong)
    );
    assert_eq!(
        two_factor_refusal(two_factor::start(&mut c, &redis, None, me, Some("right-password-1"), None, now()).await),
        TwoFactorRefusal::Unavailable
    );
    let setup = two_factor::start(&mut c, &redis, Some(&key), me, Some("right-password-1"), None, now()).await.unwrap();
    assert_eq!(setup.secret.len(), 32);
    assert!(
        setup.otpauth_uri.starts_with("otpauth://totp/Clubroom:sec-")
            && setup.otpauth_uri.ends_with("&issuer=Clubroom&algorithm=SHA1&digits=6&period=30")
    );
    let secret = base32_decode(&setup.secret);
    let step = secrets::step_at(now().unix_timestamp());

    // the first admin's last setup step (the code review: Java's User::twoFactorSetUp) is done once it's on
    sqlx::query("UPDATE identity.users SET admin_setup = 'TWO_FACTOR' WHERE id = $1")
        .bind(me)
        .execute(&pool)
        .await
        .unwrap();
    // a recovery code never turns it on; the right app code does, once
    assert_eq!(
        two_factor_refusal(two_factor::confirm(&mut c, Some(&key), me, "abcde-fghjk", now()).await),
        TwoFactorRefusal::CodeWrong
    );
    let codes = two_factor::confirm(&mut c, Some(&key), me, &secrets::code_at(&secret, step), now()).await.unwrap();
    assert_eq!(codes.len(), 10);
    let setup_left: Option<String> = sqlx::query_scalar("SELECT admin_setup FROM identity.users WHERE id = $1")
        .bind(me)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(setup_left, None, "the TWO_FACTOR step is done");
    assert_eq!(
        two_factor_refusal(two_factor::confirm(&mut c, Some(&key), me, &secrets::code_at(&secret, step), now()).await),
        TwoFactorRefusal::NotStarted
    );
    let status = two_factor::status(&mut c, me).await.unwrap();
    assert!(status.enabled);
    assert_eq!(status.recovery_codes_left, 10);
    assert_eq!(
        two_factor_refusal(
            two_factor::start(&mut c, &redis, Some(&key), me, Some("right-password-1"), None, now()).await
        ),
        TwoFactorRefusal::AlreadyOn
    );

    // a recovery code gives a new set (the old set goes); a used one is wrong
    let fresh = two_factor::new_codes(&mut c, Some(&key), me, &codes[0].to_uppercase(), now()).await.unwrap();
    assert_eq!(
        two_factor_refusal(two_factor::new_codes(&mut c, Some(&key), me, &codes[1], now()).await),
        TwoFactorRefusal::RecoveryCodeWrong
    );

    // five wrong codes in a row lock it for 15 minutes ("16 minutes", Java's); the count survives the refusals
    for _ in 0..3 {
        assert_eq!(
            two_factor_refusal(two_factor::new_codes(&mut c, Some(&key), me, "000000", now()).await),
            TwoFactorRefusal::CodeWrong
        );
    }
    assert_eq!(
        two_factor_refusal(two_factor::new_codes(&mut c, Some(&key), me, "000000", now()).await),
        TwoFactorRefusal::CodeWrong
    );
    // (16 only in the lock's first second: the unit test pins Java's arithmetic)
    let locked = two_factor_refusal(two_factor::new_codes(&mut c, Some(&key), me, &fresh[0], now()).await);
    assert!(matches!(locked, TwoFactorRefusal::Locked(15 | 16)), "{locked:?}");
    let lockouts: i64 = sqlx::query_scalar("SELECT count(*) FROM identity.two_factor_lockouts WHERE user_id = $1")
        .bind(me)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(lockouts, 1);

    // off, after the lock: an administrator can't, where they must keep it
    let later = now() + Duration::minutes(16);
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(me)
        .execute(&mut *c)
        .await
        .unwrap();
    assert_eq!(
        two_factor_refusal(two_factor::turn_off(&mut c, Some(&key), true, me, &fresh[0], later).await),
        TwoFactorRefusal::RequiredForAdmins
    );
    two_factor::turn_off(&mut c, Some(&key), false, me, &fresh[0], later).await.unwrap();
    assert!(!two_factor::status(&mut c, me).await.unwrap().enabled);
}

#[tokio::test]
async fn the_first_factor_is_the_password_or_a_recent_42_login() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let (local, student) = (person(&pool, Some("right-password-1")).await, person(&pool, None).await);
    let mut c = pool.acquire().await.unwrap();
    let first = |password, forty_two_at| FirstFactor { password, forty_two_at };
    assert_eq!(
        two_factor_refusal(two_factor::prove_first(&mut c, &redis, local, first(None, None), now()).await),
        TwoFactorRefusal::ProofRequired { has_password: true }
    );
    two_factor::prove_first(&mut c, &redis, local, first(Some("right-password-1"), None), now()).await.unwrap();
    assert_eq!(
        two_factor_refusal(
            two_factor::prove_first(&mut c, &redis, student, first(None, Some(now() - Duration::minutes(11))), now())
                .await
        ),
        TwoFactorRefusal::ProofRequired { has_password: false }
    );
    two_factor::prove_first(&mut c, &redis, student, first(None, Some(now())), now()).await.unwrap();
}

#[tokio::test]
async fn a_password_change_logs_others_out_and_says_what_still_works() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let me = person(&pool, Some("right-password-1")).await;
    let mut c = pool.acquire().await.unwrap();
    tokens::create(&mut c, me, "Script", &["forum:read".to_owned()], None, now()).await.unwrap();
    // this browser and another, both Java's sessions
    let mut r = redis.clone();
    for id in ["here", "there"] {
        let sid = format!("{id}-{me}");
        redis::pipe()
            .hset(revocation::keys::java_session(&sid), "a", "b")
            .sadd(revocation::keys::java_index(me), spring(&sid)) // #1799: as Java writes it
            .query_async::<()>(&mut r)
            .await
            .unwrap();
    }
    let session = ThisSession { kept: Some(KeptSession::Java(format!("here-{me}"))), ..ThisSession::default() };
    let change = |current, new| PasswordChange { current, new, log_out_others: true, remove_access: false };

    assert_eq!(
        method_refusal(
            sign_in_methods::set_password(
                &mut c,
                &redis,
                me,
                &change(Some("nope"), Some("long enough 2")),
                &session,
                now()
            )
            .await
        ),
        MethodRefusal::Password(PasswordRefusal::Wrong)
    );
    assert_eq!(
        method_refusal(
            sign_in_methods::set_password(
                &mut c,
                &redis,
                me,
                &change(Some("right-password-1"), Some("short")),
                &session,
                now()
            )
            .await
        ),
        MethodRefusal::WeakPassword
    );
    let done = sign_in_methods::set_password(
        &mut c,
        &redis,
        me,
        &change(Some("right-password-1"), Some("long enough 2")),
        &session,
        now(),
    )
    .await
    .unwrap();
    assert!(done.password_set);
    assert_eq!((done.tokens_left, done.apps_left, done.calendar_link_kept), (1, 0, false));
    let left: Vec<Vec<u8>> =
        redis::cmd("SMEMBERS").arg(revocation::keys::java_index(me)).query_async(&mut r).await.unwrap();
    assert_eq!(left, [spring(&format!("here-{me}"))], "this browser stays signed in");
    let told = notices(&mut c, me, "SIGN_IN_METHOD_CHANGED").await;
    let (title, body) = told.last().unwrap();
    assert_eq!(title, "Your password was changed");
    assert!(
        body.starts_with("On ")
            && body.contains(" (Lisbon time). If this wasn't you, change your password and tell us.\n"),
        "{body}"
    );
    assert!(body.ends_with("\n1 API token can still use your account. Check it in Settings › Developer."), "{body}");

    // asked to remove access: the token goes, and the person is told
    let removing = PasswordChange { remove_access: true, ..change(Some("long enough 2"), Some("long enough 3")) };
    let done = sign_in_methods::set_password(&mut c, &redis, me, &removing, &session, now()).await.unwrap();
    assert_eq!(done.tokens_left, 0);
    assert_eq!(notices(&mut c, me, "ACCESS_REMOVED").await.len(), 1);
}

#[tokio::test]
async fn removing_the_password_takes_a_recent_confirmation_with_two_factor_on() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let me = person(&pool, Some("right-password-1")).await;
    let mut c = pool.acquire().await.unwrap();
    let stale = ThisSession::default();
    // not linked to 42: the password is the last way in (after the proof)
    assert_eq!(
        method_refusal(
            sign_in_methods::remove_password(&mut c, &redis, me, Some("right-password-1"), &stale, now()).await
        ),
        MethodRefusal::LastMethodPassword
    );
    sqlx::query("UPDATE identity.users SET ft_id = $2, ft_login = 'linked' WHERE id = $1")
        .bind(me)
        .bind(i64::try_from(me.as_u128() % 1_000_000_000).unwrap())
        .execute(&mut *c)
        .await
        .unwrap();
    // #1372: no confirmation and no password: "Confirm it's you"
    assert_eq!(
        method_refusal(sign_in_methods::remove_password(&mut c, &redis, me, None, &stale, now()).await),
        MethodRefusal::ConfirmFirst
    );
    // with two-factor on, the password alone doesn't do
    sqlx::query("INSERT INTO identity.two_factor (user_id, secret, created_at, confirmed_at) VALUES ($1, '\\x01', now(), now())")
        .bind(me)
        .execute(&mut *c)
        .await
        .unwrap();
    assert_eq!(
        method_refusal(
            sign_in_methods::remove_password(&mut c, &redis, me, Some("right-password-1"), &stale, now()).await
        ),
        MethodRefusal::ConfirmFirst
    );
    let confirmed = ThisSession { last_proof: Some(now() - Duration::minutes(2)), ..ThisSession::default() };
    let done = sign_in_methods::remove_password(&mut c, &redis, me, None, &confirmed, now()).await.unwrap();
    assert!(!done.password_set && done.forty_two_linked);
    let told = notices(&mut c, me, "SIGN_IN_METHOD_CHANGED").await;
    assert_eq!(told.last().unwrap().0, "The password was removed from your account");
}

/// RFC 4648 base32 (no padding) back to bytes, for the test's own codes.
fn base32_decode(text: &str) -> Vec<u8> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let (mut out, mut buffer, mut bits) = (Vec::new(), 0u32, 0u32);
    for c in text.bytes() {
        let value = u32::try_from(ALPHABET.iter().position(|a| *a == c).unwrap()).unwrap();
        buffer = (buffer << 5) | value;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(u8::try_from((buffer >> bits) & 0xff).unwrap());
        }
    }
    out
}
