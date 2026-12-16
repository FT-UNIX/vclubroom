//! B1a's review (#1226, privacy): a deleted account's placeholder (status `DELETED`) is never changed, restored or
//! given a password by an admin, or an admin could open it and read the deleted person's messages. Its own test
//! binary: until #1226's migration the status check allows only ACTIVE and DISABLED, so this lifts it inside its one
//! transaction (rolled back), which locks the users table while it lasts; no other test runs beside it here. Skipped
//! without `TEST_DATABASE_URL` and `TEST_REDIS_URL`.

use identity::admin_users::{self, Refusal, Update, UpdateError};
use time::OffsetDateTime;

#[tokio::test]
async fn a_deleted_account_s_placeholder_is_never_changed_restored_or_given_a_password() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let me = identity::test_person(&pool, "dpa", None).await;
    let ghost = identity::test_person(&pool, "dpg", None).await;
    let now = OffsetDateTime::now_utc();
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(me)
        .execute(&mut *tx)
        .await
        .unwrap();
    // TODO(#1226): once #1226's migration lets the status check allow DELETED, whichever of B1a and #1226 merges
    // second plants a plain DELETED row here and drops this constraint lifting (and the table lock it takes).
    sqlx::query(
        "DO $$ DECLARE c text; BEGIN
           FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'identity.users'::regclass AND contype = 'c'
                      AND pg_get_constraintdef(oid) LIKE '%status%'
           LOOP EXECUTE format('ALTER TABLE identity.users DROP CONSTRAINT %I', c); END LOOP;
         END $$",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("UPDATE identity.users SET status = 'DELETED' WHERE id = $1")
        .bind(ghost)
        .execute(&mut *tx)
        .await
        .unwrap();

    let enable = Update { status: Some("ACTIVE"), reason: Some("Back"), ..Update::default() };
    match admin_users::update(&mut tx, &redis, me, ghost, &enable, now).await {
        Err(UpdateError::Error(admin_users::Error::Refused(Refusal::AccountDeleted))) => {}
        other => panic!("update: {other:?}"),
    }
    match admin_users::restore(&mut tx, &redis, ghost, Some("TEMPORARY_PASSWORD"), None, None, now).await {
        Err(admin_users::Error::Refused(Refusal::AccountDeleted)) => {}
        other => panic!("restore: {other:?}"),
    }
    match admin_users::reset_password(&mut tx, &redis, me, ghost, Some("temporary-pass-1"), "Asked", now).await {
        Err(admin_users::Error::Refused(Refusal::AccountDeleted)) => {}
        other => panic!("reset_password: {other:?}"),
    }
    assert_eq!(
        Refusal::AccountDeleted.problem().code,
        "ACCOUNT_DELETED",
        "422 \"This account was deleted.\", #1226's words"
    );
    tx.rollback().await.unwrap();
}
