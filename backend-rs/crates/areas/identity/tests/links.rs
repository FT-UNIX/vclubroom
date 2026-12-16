//! #597 C3: the emailed links against a real database (and Redis for the sessions they end), as Java's
//! `PasswordResetService`. Skipped without `TEST_DATABASE_URL` and `TEST_REDIS_URL`.

use identity::links::{self, Error, Refusal};
use identity::revocation::keys;
use identity::{secrets, sessions};
use sqlx::{PgConnection, PgPool};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

/// A person with a password and an email, their login unique to the test.
async fn person(pool: &PgPool) -> (Uuid, String, String) {
    let tag = &Uuid::now_v7().simple().to_string()[20..];
    let id = identity::test_person(pool, &format!("lk{tag}"), None).await;
    let (login, email) = (format!("lk{tag}"), format!("lk{tag}@x.invalid"));
    sqlx::query("UPDATE identity.users SET login = $2, email = $3, password_hash = $4 WHERE id = $1")
        .bind(id)
        .bind(&login)
        .bind(&email)
        .bind(secrets::hash_password("the old password 1").unwrap())
        .execute(pool)
        .await
        .unwrap();
    (id, login, email)
}

async fn links_of(conn: &mut PgConnection, user: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM identity.password_resets WHERE user_id = $1 AND purpose = 'RESET'")
        .bind(user)
        .fetch_one(conn)
        .await
        .unwrap()
}

/// The notices asked of notify for `user` of `kind` (title, body, link), as `notices::send` writes them.
async fn drafts(conn: &mut PgConnection, user: Uuid, kind: &str) -> Vec<(String, String, String)> {
    sqlx::query_as(
        "SELECT payload->'draft'->>'title', payload->'draft'->>'body', payload->'draft'->>'link' FROM outbox.messages
          WHERE kind = 'notify.requested' AND payload->'draft'->>'type' = $2 AND payload->'recipients' ? $1 ORDER BY id",
    )
    .bind(user.to_string())
    .bind(kind)
    .fetch_all(conn)
    .await
    .unwrap()
}

/// A reset link of the person's, made as `request` makes one; its token.
async fn reset_link(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> String {
    let token = sessions::new_cookie();
    sqlx::query(
        "INSERT INTO identity.password_resets (token_hash, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4)",
    )
    .bind(secrets::token_hash(&token))
    .bind(user)
    .bind(now)
    .bind(now + links::VALID)
    .execute(conn)
    .await
    .unwrap();
    token
}

/// A login link an admin sent (B1a's restore access); its token.
async fn sign_in_link(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> String {
    let token = sessions::new_cookie();
    sqlx::query(
        "INSERT INTO identity.password_resets (token_hash, user_id, created_at, expires_at, purpose)
         VALUES ($1, $2, $3, $4, 'SIGN_IN')",
    )
    .bind(secrets::token_hash(&token))
    .bind(user)
    .bind(now)
    .bind(now + links::VALID)
    .execute(conn)
    .await
    .unwrap();
    token
}

#[tokio::test]
async fn a_reset_request_says_nothing_and_keeps_to_java_s_caps() {
    let Some(pool) = platform::testing::database().await else { return };
    let (ana, login, email) = person(&pool).await;
    let now = OffsetDateTime::now_utc();
    let mut tx = pool.begin().await.unwrap();

    links::request(&mut tx, Some(&login.to_uppercase()), "here", now).await.unwrap();
    assert_eq!(links_of(&mut tx, ana).await, 1, "by login, its case ignored");
    let notice = drafts(&mut tx, ana, "PASSWORD_RESET_LINK").await.remove(0);
    assert_eq!(notice.0, "Reset your password");
    assert!(notice.1.starts_with("We got a request to reset your Clubroom password."), "{}", notice.1);
    assert!(notice.2.starts_with("/reset-password?token="));

    // one per two minutes from an address; another address may ask
    links::request(&mut tx, Some(&email), "here", now + Duration::minutes(1)).await.unwrap();
    assert_eq!(links_of(&mut tx, ana).await, 1, "too soon from here");
    links::request(&mut tx, Some(&email), "there", now + Duration::minutes(1)).await.unwrap();
    assert_eq!(links_of(&mut tx, ana).await, 2, "by email, from elsewhere");
    // three an hour from one address
    links::request(&mut tx, Some(&login), "here", now + Duration::minutes(3)).await.unwrap();
    links::request(&mut tx, Some(&login), "here", now + Duration::minutes(6)).await.unwrap();
    links::request(&mut tx, Some(&login), "here", now + Duration::minutes(9)).await.unwrap();
    assert_eq!(links_of(&mut tx, ana).await, 4, "the hour's third from here, then no more");

    // nobody, no password, a blank name: nothing, and the same answer
    links::request(&mut tx, Some("nobody-at-all"), "here", now).await.unwrap();
    links::request(&mut tx, Some("   "), "here", now).await.unwrap();
    links::request(&mut tx, None, "here", now).await.unwrap();
    let (bea, bea_login, _) = person(&pool).await;
    sqlx::query("UPDATE identity.users SET password_hash = NULL, ft_id = $2 WHERE id = $1")
        .bind(bea)
        .bind(i64::try_from(Uuid::now_v7().as_u128() % 1_000_000_000_000).unwrap())
        .execute(&mut *tx)
        .await
        .unwrap();
    links::request(&mut tx, Some(&bea_login), "here", now).await.unwrap();
    assert_eq!(links_of(&mut tx, bea).await, 0, "a 42-only account gets no reset link");
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn a_reset_sets_the_password_and_ends_everything_else() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let (ana, _, _) = person(&pool).await;
    let now = OffsetDateTime::now_utc();
    // committed first: the refused try below runs in a transaction of its own
    let mut setup = pool.acquire().await.unwrap();
    let token = reset_link(&mut setup, ana, now).await;
    let other = reset_link(&mut setup, ana, now).await;
    drop(setup);
    let mut tx = pool.begin().await.unwrap();
    let (cookie, _) = sessions::create(&redis, ana, "pwd", false, now, None).await.unwrap();

    // a refusal leaves the link working: the caller's transaction never commits it
    let mut weak = pool.begin().await.unwrap();
    let refused = links::reset(&mut weak, &redis, Some(&token), Some("short"), now).await;
    assert!(matches!(refused, Err(Error::Refused(Refusal::Password(_)))), "{refused:?}");
    weak.rollback().await.unwrap();

    let version_before: i64 = sqlx::query_scalar("SELECT version FROM identity.users WHERE id = $1")
        .bind(ana)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    links::reset(&mut tx, &redis, Some(&token), Some("a brand new password"), now).await.unwrap();
    let (hash, must_change, version): (String, bool, i64) =
        sqlx::query_as("SELECT password_hash, password_must_change, version FROM identity.users WHERE id = $1")
            .bind(ana)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert!(secrets::password_matches("a brand new password", &hash, false) && !must_change);
    // Java's @Version: a Java save of the account loaded before the reset can't write the old password back
    assert_eq!(version, version_before + 1);
    assert_eq!(sessions::read(&redis, &cookie).await.unwrap(), None, "every session ends");
    let told = drafts(&mut tx, ana, "SIGN_IN_METHOD_CHANGED").await;
    assert_eq!(told.len(), 1, "the person is told");
    assert_eq!(told[0].0, "Your password was changed");
    for used in [&token, &other] {
        let again = links::reset(&mut tx, &redis, Some(used), Some("another new password"), now).await;
        assert!(matches!(again, Err(Error::Refused(Refusal::ResetLinkInvalid))), "used, and the other one with it");
    }
    let unknown = links::reset(&mut tx, &redis, Some("not-a-link"), Some("another new password"), now).await;
    assert!(matches!(unknown, Err(Error::Refused(Refusal::ResetLinkInvalid))));
    let expired = reset_link(&mut tx, ana, now - links::VALID - Duration::minutes(1)).await;
    let late = links::reset(&mut tx, &redis, Some(&expired), Some("another new password"), now).await;
    assert!(matches!(late, Err(Error::Refused(Refusal::ResetLinkInvalid))));
    tx.rollback().await.unwrap();
}

/// #1221, #1400: a login link is only peeked at until it's used, once; a sign-in waiting for its code holds it by its
/// hash and uses it then, or finds it gone.
#[tokio::test]
async fn a_login_link_is_peeked_at_held_and_used_once() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let (ana, login, _) = person(&pool).await;
    let now = OffsetDateTime::now_utc();
    let mut tx = pool.begin().await.unwrap();
    let token = sign_in_link(&mut tx, ana, now).await;
    let hash = secrets::token_hash(&token);

    for _ in 0..2 {
        assert_eq!(links::peek_sign_in_link(&mut tx, Some(&token), now).await.unwrap(), Some((ana, login.clone())));
    }
    assert_eq!(links::peek_sign_in_link(&mut tx, Some("nope"), now).await.unwrap(), None);
    assert_eq!(links::peek_sign_in_link(&mut tx, None, now).await.unwrap(), None);
    let reset_token = reset_link(&mut tx, ana, now).await;
    assert_eq!(
        links::peek_sign_in_link(&mut tx, Some(&reset_token), now).await.unwrap(),
        None,
        "a reset link isn't one"
    );

    // held by a sign-in waiting for its code
    let (_, waiting) = sessions::create(&redis, ana, "pwd", true, now, None).await.unwrap();
    links::hold(&redis, &waiting, &hash).await.unwrap();
    let held: Option<String> = redis::cmd("HGET")
        .arg(keys::rust_session(&waiting.hash))
        .arg(links::HELD_LINK)
        .query_async(&mut redis.clone())
        .await
        .unwrap();
    assert_eq!(held.as_deref(), Some(hash.as_str()));

    assert!(!links::use_sign_in_link(&mut tx, &redis, &hash, Uuid::new_v4(), now).await.unwrap(), "not theirs");
    let (other_browser, _) = sessions::create(&redis, ana, "pwd", false, now, None).await.unwrap();
    assert!(links::use_sign_in_link(&mut tx, &redis, &hash, ana, now).await.unwrap());
    assert_eq!(sessions::read(&redis, &other_browser).await.unwrap(), None, "#411: every other session ends");
    assert!(!links::use_sign_in_link(&mut tx, &redis, &hash, ana, now).await.unwrap(), "once");
    assert_eq!(links::peek_sign_in_link(&mut tx, Some(&token), now).await.unwrap(), None);

    let old = sign_in_link(&mut tx, ana, now - links::VALID - Duration::minutes(1)).await;
    assert!(!links::use_sign_in_link(&mut tx, &redis, &secrets::token_hash(&old), ana, now).await.unwrap(), "expired");
    sqlx::query("UPDATE identity.users SET status = 'DISABLED' WHERE id = $1")
        .bind(ana)
        .execute(&mut *tx)
        .await
        .unwrap();
    let fresh = sign_in_link(&mut tx, ana, now).await;
    assert_eq!(links::peek_sign_in_link(&mut tx, Some(&fresh), now).await.unwrap(), None, "a disabled account's");
    tx.rollback().await.unwrap();
}
