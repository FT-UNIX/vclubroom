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
    sqlx::query("UPDATE identity.users SET update_card_dismissed_at = $2 WHERE id = $1")
        .bind(ana)
        .bind(now)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(!me::of(&mut tx, ana, None, None, now).await.unwrap().unwrap().update_card_due, "dismissed");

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
