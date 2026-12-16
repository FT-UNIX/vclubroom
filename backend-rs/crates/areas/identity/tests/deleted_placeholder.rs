//! B1a's review (#1226, privacy): a deleted account's placeholder (status `DELETED`) is never changed, restored or
//! given a password by an admin, or an admin could open it and read the deleted person's messages; nor does an admin
//! set status DELETED by hand (only Delete account does, clearing the row). Skipped without `TEST_DATABASE_URL` and
//! `TEST_REDIS_URL`.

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
    // #1226's migration allows a plain DELETED row (its status check), so no constraint is lifted here
    sqlx::query(
        "UPDATE identity.users SET status = 'DELETED', deleted_at = now(), version = version + 1 WHERE id = $1",
    )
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
    // Java's order: a deleted account is refused first; anyone else's status DELETED is STATUS_INVALID
    let delete = Update { status: Some("DELETED"), reason: Some("Gone"), ..Update::default() };
    match admin_users::update(&mut tx, &redis, me, ghost, &delete, now).await {
        Err(UpdateError::Error(admin_users::Error::Refused(Refusal::AccountDeleted))) => {}
        other => panic!("update of the placeholder: {other:?}"),
    }
    let other = identity::test_person(&pool, "dpo", None).await;
    match admin_users::update(&mut tx, &redis, me, other, &delete, now).await {
        Err(UpdateError::Error(admin_users::Error::Refused(Refusal::StatusDeleted))) => {}
        other => panic!("status DELETED: {other:?}"),
    }
    let invalid = Refusal::StatusDeleted.problem();
    assert_eq!(
        (invalid.status, invalid.code.as_str(), invalid.detail.as_deref()),
        (400, "STATUS_INVALID", Some("Use Delete account to delete an account."))
    );
    assert_eq!(
        Refusal::AccountDeleted.problem().code,
        "ACCOUNT_DELETED",
        "422 \"This account was deleted.\", #1226's words"
    );
    tx.rollback().await.unwrap();
}
