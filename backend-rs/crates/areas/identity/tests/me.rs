//! #597 C2: GET /api/me's facts as Java's `UserDirectoryService.me` gives them. Skipped without `TEST_DATABASE_URL`.

use identity::me;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

#[tokio::test]
async fn me_says_what_java_s_me_says() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let ana = identity::test_person(&pool, &format!("me{}", &Uuid::now_v7().simple().to_string()[22..]), None).await;
    // never committed: the release's first start is shared by every test
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("UPDATE identity.users SET created_at = $2, password_must_change = true WHERE id = $1")
        .bind(ana)
        .bind(now - Duration::days(30))
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("DELETE FROM identity.release_starts WHERE release = '1.5'").execute(&mut *tx).await.unwrap();

    let plain = me::of(&mut tx, ana, None, None, now).await.unwrap().unwrap();
    assert_eq!(plain.id, ana);
    assert!(plain.password_change_required && !plain.admin && !plain.two_factor_setup_required);
    assert!(!plain.update_card_due, "1.5 hasn't started");
    assert_eq!(plain.session_ends_at, None);
    let json = serde_json::to_value(&plain).unwrap();
    for field in [
        "id",
        "login",
        "displayName",
        "email",
        "avatarUrl",
        "provider",
        "admin",
        "twoFactorSetupRequired",
        "welcomePending",
        "fortyTwoLogin",
        "passwordChangeRequired",
        "adminSetup",
        "soleAdmin",
        "emailConfirmed",
        "updateCardDue",
        "sessionEndsAt",
    ] {
        assert!(json.get(field).is_some(), "{field} is written, null or not: {json}");
    }

    // U-321: an account from before 1.5 first started sees the card once that moment has passed, until dismissed
    sqlx::query("INSERT INTO identity.release_starts (release, first_started_at) VALUES ('1.5', $1)")
        .bind(now - Duration::days(1))
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(me::of(&mut tx, ana, None, None, now).await.unwrap().unwrap().update_card_due);
    me::dismiss_update_card(&mut tx, ana, now).await.unwrap();
    assert!(!me::of(&mut tx, ana, None, None, now).await.unwrap().unwrap().update_card_due, "dismissed");
    me::dismiss_update_card(&mut tx, ana, now + Duration::hours(1)).await.unwrap();
    let kept: Option<OffsetDateTime> =
        sqlx::query_scalar("SELECT update_card_dismissed_at FROM identity.users WHERE id = $1")
            .bind(ana)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(
        kept.map(OffsetDateTime::unix_timestamp),
        Some(now.unix_timestamp()),
        "kept once: a second press changes nothing"
    );

    // #1610: only a login from before the cut-over ends with it, 7 days after; nothing before the cut-over comes
    let cut = now - Duration::days(1);
    let carried = me::of(&mut tx, ana, Some(now - Duration::days(9)), Some(cut), now).await.unwrap().unwrap();
    assert_eq!(carried.session_ends_at, Some(cut + Duration::days(7)));
    let fresh = me::of(&mut tx, ana, Some(now - Duration::hours(1)), Some(cut), now).await.unwrap().unwrap();
    assert_eq!(fresh.session_ends_at, None, "logged in since the cut-over");
    let ahead = me::of(&mut tx, ana, Some(now - Duration::days(9)), Some(now + Duration::days(1)), now).await;
    assert_eq!(ahead.unwrap().unwrap().session_ends_at, None, "a cut-over set ahead of time says nothing yet");

    assert_eq!(me::of(&mut tx, Uuid::now_v7(), None, None, now).await.unwrap(), None);
    tx.rollback().await.unwrap();
}

/// #1338 and #1720, as Java's `UserDirectoryService.me`: the setup step only for an admin, the only active admin,
/// and an address that has been confirmed.
#[tokio::test]
async fn me_says_the_admin_setup_the_sole_admin_and_the_confirmed_email() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let ana = identity::test_person(&pool, &format!("ms{}", &Uuid::now_v7().simple().to_string()[22..]), None).await;
    let bea = identity::test_person(&pool, &format!("ms{}", &Uuid::now_v7().simple().to_string()[22..]), None).await;
    // never committed: the other admins are demoted for this transaction only
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("UPDATE identity.users SET admin_setup = 'TWO_FACTOR', email_confirmed_at = NULL WHERE id = $1")
        .bind(ana)
        .execute(&mut *tx)
        .await
        .unwrap();

    let member = me::of(&mut tx, ana, None, None, now).await.unwrap().unwrap();
    assert_eq!(member.admin_setup, None, "#1720: a setup step is an admin's own, never anyone else's");
    assert!(!member.sole_admin);
    assert!(!member.email_confirmed, "an address, but not confirmed");

    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN', email_confirmed_at = $2 WHERE id = $1")
        .bind(ana)
        .bind(now)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("UPDATE identity.users SET platform_role = 'USER' WHERE platform_role = 'ADMIN' AND id <> $1")
        .bind(ana)
        .execute(&mut *tx)
        .await
        .unwrap();
    let alone = me::of(&mut tx, ana, None, None, now).await.unwrap().unwrap();
    assert_eq!(alone.admin_setup.as_deref(), Some("TWO_FACTOR"));
    assert!(alone.sole_admin && alone.email_confirmed);
    let json = serde_json::to_value(&alone).unwrap();
    assert_eq!((json["adminSetup"].as_str(), json["soleAdmin"].as_bool()), (Some("TWO_FACTOR"), Some(true)));

    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(bea)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(!me::of(&mut tx, ana, None, None, now).await.unwrap().unwrap().sole_admin, "another active admin");
    sqlx::query("UPDATE identity.users SET status = 'DISABLED' WHERE id = $1")
        .bind(bea)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(me::of(&mut tx, ana, None, None, now).await.unwrap().unwrap().sole_admin, "a disabled admin doesn't count");
    sqlx::query("UPDATE identity.users SET email = NULL WHERE id = $1").bind(ana).execute(&mut *tx).await.unwrap();
    assert!(!me::of(&mut tx, ana, None, None, now).await.unwrap().unwrap().email_confirmed, "no address");
    tx.rollback().await.unwrap();
}
