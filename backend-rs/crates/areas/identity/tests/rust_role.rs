//! #1863: the paths that end a person's app access, run with the Rust login's rights (`vclubroom_dml`, the group
//! role `vclubroom_rs` belongs to), as production runs them. The contract tests connect as the owner, which can read
//! schema public; these switch role inside their transaction, so a table the Rust role can't reach fails here first.
//! Skipped without `TEST_DATABASE_URL` and `TEST_REDIS_URL`.

use identity::admin_users;
use identity::secrets;
use identity::sign_in_methods::{self, PasswordChange, ThisSession};
use sqlx::{PgPool, Postgres, Transaction};
use time::OffsetDateTime;
use uuid::Uuid;

/// A transaction with the Rust role's rights.
async fn as_rust(pool: &PgPool) -> Transaction<'static, Postgres> {
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SET LOCAL ROLE vclubroom_dml").execute(&mut *tx).await.unwrap();
    tx
}

/// A local account with this password, made as the owner.
async fn person(pool: &PgPool, tag: &str, password: &str) -> Uuid {
    let id = identity::test_person(pool, tag, None).await;
    sqlx::query("UPDATE identity.users SET password_hash = $2 WHERE id = $1")
        .bind(id)
        .bind(secrets::hash_password(password).unwrap())
        .execute(pool)
        .await
        .unwrap();
    let mut c = pool.acquire().await.unwrap();
    identity::tokens::create(&mut c, id, "Script", &["forum:read".to_owned()], None, OffsetDateTime::now_utc())
        .await
        .unwrap();
    id
}

/// PUT /api/me/sign-in-methods/password, both ways: keeping app access (which counts what's left) and removing it.
#[tokio::test]
async fn a_password_change_runs_with_the_rust_role() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let me = person(&pool, "rrp", "right-password-1").await;
    for remove_access in [false, true] {
        let mut tx = as_rust(&pool).await;
        let change = PasswordChange {
            current: Some("right-password-1"),
            new: Some("a brand new password"),
            log_out_others: true,
            remove_access,
        };
        let done = sign_in_methods::set_password(
            &mut tx,
            &redis,
            me,
            &change,
            &ThisSession::default(),
            OffsetDateTime::now_utc(),
        )
        .await;
        assert!(done.is_ok(), "removeAccess {remove_access}: {done:?}");
        tx.rollback().await.unwrap();
    }
}

/// Admin › People: resetting someone's password, and restoring their access.
#[tokio::test]
async fn an_admin_s_reset_and_restore_run_with_the_rust_role() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let admin = identity::test_person(&pool, "rra", None).await;
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(admin)
        .execute(&pool)
        .await
        .unwrap();
    let them = person(&pool, "rrt", "their-password-1").await;
    let now = OffsetDateTime::now_utc();

    let mut tx = as_rust(&pool).await;
    let reset = admin_users::reset_password(&mut tx, &redis, admin, them, Some("temporary-pass-1"), "Asked", now).await;
    assert!(reset.is_ok(), "the admin's reset: {reset:?}");
    tx.rollback().await.unwrap();

    let mut tx = as_rust(&pool).await;
    let restored =
        admin_users::restore(&mut tx, &redis, them, Some("TEMPORARY_PASSWORD"), Some("T-1"), None, now).await;
    assert!(restored.is_ok(), "restore access: {restored:?}");
    tx.rollback().await.unwrap();
}

/// #1863: the views give the Rust role what it uses and nothing more; schema public stays closed to it.
#[tokio::test]
async fn the_rust_role_reaches_the_apps_only_through_the_views() {
    let Some(pool) = platform::testing::database().await else { return };
    for (sql, refused) in [
        ("SELECT count(*) FROM identity.oauth_consents", None),
        ("SELECT count(*) FROM identity.oauth_authorizations", None),
        ("SELECT count(*) FROM identity.oauth_clients", None),
        ("DELETE FROM identity.oauth_consents WHERE principal_name = 'nobody'", None),
        ("DELETE FROM identity.oauth_authorizations WHERE principal_name = 'nobody'", None),
        ("INSERT INTO identity.oauth_consents VALUES ('app', 'someone')", Some("permission denied")),
        ("UPDATE identity.oauth_authorizations SET principal_name = 'x' WHERE false", Some("permission denied")),
        ("DELETE FROM identity.oauth_clients WHERE false", Some("permission denied")),
        ("SELECT count(*) FROM public.oauth2_authorization", Some("permission denied for schema public")),
        ("SELECT count(*) FROM public.oauth2_registered_client", Some("permission denied for schema public")),
    ] {
        let mut tx = as_rust(&pool).await;
        let result = sqlx::query(sql).execute(&mut *tx).await;
        match (refused, result) {
            (None, result) => assert!(result.is_ok(), "{sql}: {result:?}"),
            (Some(why), Err(e)) => assert!(e.to_string().contains(why), "{sql}: {e}"),
            (Some(_), Ok(_)) => panic!("{sql}: allowed"),
        }
        tx.rollback().await.unwrap();
    }
}
