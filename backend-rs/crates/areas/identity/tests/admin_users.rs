//! #597 B1a against a real database and Redis: people, for administrators, as Java's `AdminUserController`,
//! `LocalAccountService`, `AccessRestoreService` and `TwoFactorService.resetByAdmin` decide. Skipped without
//! `TEST_DATABASE_URL` and `TEST_REDIS_URL`.

use identity::admin_users::{self, NewAccount, Refusal, Update, UpdateError};
use identity::revocation::keys;
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use uuid::Uuid;

/// A session id as Spring Session's value serializer writes it into the principal index (JDK serialization, #1799).
fn spring(id: &str) -> Vec<u8> {
    let mut bytes = vec![0xAC, 0xED, 0x00, 0x05, 0x74];
    bytes.extend(u16::try_from(id.len()).unwrap().to_be_bytes());
    bytes.extend(id.as_bytes());
    bytes
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

fn refused<T: std::fmt::Debug>(r: Result<T, admin_users::Error>) -> Refusal {
    match r {
        Err(admin_users::Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

fn update_refused<T: std::fmt::Debug>(r: Result<T, UpdateError>) -> Refusal {
    match r {
        Err(UpdateError::Error(admin_users::Error::Refused(r))) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

async fn admin(pool: &PgPool) -> Uuid {
    let id = identity::test_person(pool, "adm", None).await;
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    id
}

async fn java_rows(conn: &mut PgConnection, kind: &str, user: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE target = 'java' AND kind = $1 AND payload->>'userId' = $2",
    )
    .bind(kind)
    .bind(user.to_string())
    .fetch_one(&mut *conn)
    .await
    .unwrap()
}

#[tokio::test]
async fn a_local_account_is_made_with_java_s_checks() {
    let Some(pool) = platform::testing::database().await else { return };
    let me = admin(&pool).await;
    let mut c = pool.acquire().await.unwrap();
    let login = format!("guest-{}", &Uuid::now_v7().simple().to_string()[20..]);
    let new = |username: &'static str| NewAccount {
        username,
        display_name: " Gil ",
        temporary_password: "temporary-pass-1",
        ..NewAccount::default()
    };
    assert_eq!(refused(admin_users::create(&mut c, me, &new("A!"), now()).await), Refusal::InvalidLogin);
    assert_eq!(
        refused(admin_users::create(&mut c, me, &new("admin"), now()).await),
        Refusal::LoginTaken("admin".into())
    );
    let typed = format!("  {} ", login.to_uppercase());
    let partner = NewAccount {
        username: &typed,
        display_name: " Gil ",
        temporary_password: "temporary-pass-1",
        label: Some("PARTNER"),
        email: Some(" gil@example.org "),
        ..NewAccount::default()
    };
    let (view, line) = admin_users::create(&mut c, me, &partner, now()).await.unwrap();
    assert_eq!(
        (view.login.as_str(), view.display_name.as_str(), view.email.as_deref()),
        (login.as_str(), "Gil", Some("gil@example.org"))
    );
    assert_eq!(view.label, Some(identity::Label::Partner));
    assert_eq!((view.provider.as_str(), view.role.as_str(), view.status.as_str()), ("LOCAL", "USER", "ACTIVE"));
    assert_eq!((line.action, line.label.as_deref()), ("USER_CREATED", Some(login.as_str())));
    let must_change: bool = sqlx::query_scalar("SELECT password_must_change FROM identity.users WHERE id = $1")
        .bind(view.id)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert!(must_change, "a temporary password");
    let staff = NewAccount { label: Some("STAFF"), ..new("staffer1") };
    assert_eq!(refused(admin_users::create(&mut c, me, &staff, now()).await), Refusal::InvalidLocalLabel);
}

#[tokio::test]
async fn disabling_ends_sessions_tells_java_and_is_audited() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let (me, other_admin) = (admin(&pool).await, admin(&pool).await);
    let them = identity::test_person(&pool, "dis", None).await;
    let mut c = pool.acquire().await.unwrap();
    let mut r = redis.clone();
    let sid = format!("s-{them}");
    redis::pipe()
        .hset(keys::java_session(&sid), "a", "b")
        .sadd(keys::java_index(them), spring(&sid)) // #1799: as Java's serializer writes it
        .query_async::<()>(&mut r)
        .await
        .unwrap();

    assert_eq!(
        update_refused(admin_users::update(&mut c, &redis, me, me, &Update::default(), now()).await),
        Refusal::CannotChangeSelf
    );
    let both = Update { role: Some("ADMIN"), status: Some("DISABLED"), reason: Some("x"), ..Update::default() };
    assert_eq!(
        update_refused(admin_users::update(&mut c, &redis, me, them, &both, now()).await),
        Refusal::GrantAndDisable
    );
    let no_reason = Update { status: Some("DISABLED"), ..Update::default() };
    assert!(matches!(
        admin_users::update(&mut c, &redis, me, them, &no_reason, now()).await,
        Err(UpdateError::Reason(_))
    ));

    let disable =
        Update { status: Some("DISABLED"), reason: Some(" Spam "), remove_posts: Some("DAY"), ..Update::default() };
    let (view, lines) = admin_users::update(&mut c, &redis, me, them, &disable, now()).await.unwrap();
    assert_eq!(view.status, "DISABLED");
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].action, "ACCOUNT_DISABLED");
    assert_eq!(lines[0].details["reason"], "Spam");
    assert_eq!(lines[0].details["removePosts"], "DAY");
    assert_eq!(java_rows(&mut c, admin_users::ACCOUNT_DISABLED, them).await, 1, "Java's modules hear of it");
    let left: i64 = redis::cmd("EXISTS").arg(keys::java_session(&sid)).query_async(&mut r).await.unwrap();
    assert_eq!(left, 0, "their sessions ended");

    // an admin disabled: the second audit line, and the other admins are told
    let disable_admin = Update { status: Some("DISABLED"), reason: Some("Left"), ..Update::default() };
    let (view, lines) = admin_users::update(&mut c, &redis, me, other_admin, &disable_admin, now()).await.unwrap();
    assert!(view.disabled_as_admin && view.role == "USER");
    assert_eq!(lines.iter().map(|l| l.action).collect::<Vec<_>>(), ["ACCOUNT_DISABLED", "ADMIN_REMOVED"]);
    let enable = Update { status: Some("ACTIVE"), reason: Some("Back"), ..Update::default() };
    admin_users::update(&mut c, &redis, me, them, &enable, now()).await.unwrap();
    assert_eq!(java_rows(&mut c, admin_users::ACCOUNT_ENABLED, them).await, 1);

    // the label, even unchanged, is audited
    let label = Update { label_override: Some(" none "), ..Update::default() };
    let (view, lines) = admin_users::update(&mut c, &redis, me, them, &label, now()).await.unwrap();
    assert_eq!((view.label, view.label_override.as_deref()), (None, Some("NONE")));
    assert_eq!(lines[0].details["override"], "NONE");
    let bad = Update { label_override: Some("boss"), ..Update::default() };
    assert_eq!(update_refused(admin_users::update(&mut c, &redis, me, them, &bad, now()).await), Refusal::InvalidLabel);
}

#[tokio::test]
async fn access_is_restored_with_a_temporary_password_and_never_for_an_admin() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let me = admin(&pool).await;
    let them = identity::test_person(&pool, "res", None).await;
    let mut c = pool.acquire().await.unwrap();
    assert_eq!(
        refused(admin_users::restore(&mut c, &redis, me, Some("TEMPORARY_PASSWORD"), None, now()).await),
        Refusal::AdminAccountRestore
    );
    assert_eq!(
        refused(admin_users::restore(&mut c, &redis, them, Some("EMAIL"), None, now()).await),
        Refusal::RestoreMethod
    );
    let (restored, line) =
        admin_users::restore(&mut c, &redis, them, Some("TEMPORARY_PASSWORD"), Some(" T-1 "), now()).await.unwrap();
    let plain = restored.temporary_password.unwrap();
    assert_eq!(plain.len(), 14);
    let hash: String = sqlx::query_scalar("SELECT password_hash FROM identity.users WHERE id = $1")
        .bind(them)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert!(identity::secrets::password_matches(&plain, &hash, false));
    assert_eq!(
        (line.action, line.label.clone(), line.details["ticket"].as_str()),
        ("ACCESS_RESTORED", None, Some("T-1"))
    );
    let by_email = admin_users::restore(&mut c, &redis, them, Some("SIGN_IN_LINK"), None, now()).await.unwrap().0;
    assert!(by_email.sent_to.is_some(), "the test person has an email");
    let links: i64 =
        sqlx::query_scalar("SELECT count(*) FROM identity.password_resets WHERE user_id = $1 AND purpose = 'SIGN_IN'")
            .bind(them)
            .fetch_one(&mut *c)
            .await
            .unwrap();
    assert_eq!(links, 1);
}

#[tokio::test]
async fn a_lost_phone_s_second_factor_is_reset_but_never_one_s_own() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let me = admin(&pool).await;
    let them = identity::test_person(&pool, "tfa", None).await;
    let mut c = pool.acquire().await.unwrap();
    assert_eq!(
        refused(admin_users::reset_two_factor(&mut c, &redis, me, me, "x", now()).await),
        Refusal::CannotResetOwnTwoFactor
    );
    assert_eq!(
        refused(admin_users::reset_two_factor(&mut c, &redis, me, them, "x", now()).await),
        Refusal::TwoFactorNotOn
    );
    sqlx::query("INSERT INTO identity.two_factor (user_id, secret, created_at, confirmed_at) VALUES ($1, '\\x01', now(), now())")
        .bind(them)
        .execute(&mut *c)
        .await
        .unwrap();
    let line = admin_users::reset_two_factor(&mut c, &redis, me, them, "Lost phone", now()).await.unwrap();
    assert_eq!(line.action, "USER_TWO_FACTOR_RESET");
    let on: i64 = sqlx::query_scalar("SELECT count(*) FROM identity.two_factor WHERE user_id = $1")
        .bind(them)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(on, 0);
    let told: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'draft'->>'type' = 'TWO_FACTOR_RESET'
            AND payload->'recipients' ? $1",
    )
    .bind(them.to_string())
    .fetch_one(&mut *c)
    .await
    .unwrap();
    assert_eq!(told, 1);
    let (title, body): (String, String) = sqlx::query_as(
        "SELECT payload->'draft'->>'title', payload->'draft'->>'body' FROM outbox.messages
          WHERE kind = 'notify.requested' AND payload->'draft'->>'type' = 'TWO_FACTOR_RESET' AND payload->'recipients' ? $1",
    )
    .bind(them.to_string())
    .fetch_one(&mut *c)
    .await
    .unwrap();
    assert_eq!(title, "Two-factor login was turned off on your account");
    assert!(
        body.starts_with("A Clubroom admin turned it off on ") && body.contains(" (Lisbon time), after a request"),
        "{body}"
    );
    assert!(body.ends_with("Turn it on again in Settings › Account and security."), "{body}");
}
