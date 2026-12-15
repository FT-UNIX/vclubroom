//! #1486's one-off against a real database: it reports without changing anything, and revokes only live links when
//! asked, audited. Skipped without `TEST_DATABASE_URL`.

use time::{Duration, OffsetDateTime};
use uuid::Uuid;

#[tokio::test]
async fn leaked_invites_are_reported_then_revoked_when_asked() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let (owner, member, someone) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let club = clubs::testing::club(&pool, owner, &[member]).await;
    // two live links, an expired one, and the hash of each token as the app stores them
    for (token, expires) in [
        ("LiveToken_1", now + Duration::days(3)),
        ("LiveToken_3", now + Duration::days(3)),
        ("OldToken_2", now - Duration::days(1)),
    ] {
        sqlx::query(
            "INSERT INTO membership.invite_links (id, club_id, token_hash, created_by, created_at, expires_at)
             VALUES ($1, $2, encode(sha256(convert_to($3, 'UTF8')), 'hex'), $4, $5, $6)",
        )
        .bind(Uuid::now_v7())
        .bind(club)
        .bind(token)
        .bind(someone)
        .bind(now - Duration::days(5))
        .bind(expires)
        .execute(&pool)
        .await
        .unwrap();
    }
    for (number, page) in [
        (900_001_i64, "/invite/LiveToken_1?tab=x"),
        (900_002, "/invite/OldToken_2"),
        (900_003, "/reset-password?token=abc"),
        (900_004, "/invite/…"),
        (900_005, "/c/chess?tab=events"),
        (900_006, "/sign-in?next=%2FINVITE%2FLiveToken_3"), // encoded, any case
    ] {
        sqlx::query(
            "INSERT INTO support.tickets (id, number, reporter_id, type, title, description, page_url, status, created_at,
                                          updated_at)
             VALUES ($1, $2, $3, 'BUG', 't', 'd', $4, 'RECEIVED', now(), now())",
        )
        .bind(Uuid::now_v7())
        .bind(number)
        .bind(someone)
        .bind(page)
        .execute(&pool)
        .await
        .unwrap();
    }
    let report = admin::leaked_invites::run(&pool, false, now).await.unwrap();
    assert_eq!(
        (report.tickets_with_invites, report.live_links, report.revoked, report.tickets_with_other_tokens),
        (3, 2, 0, 1)
    );
    let revoked = |pool: platform::db::PgPool| async move {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM membership.invite_links WHERE club_id = $1 AND revoked_at IS NOT NULL
               AND revoked_by_clubroom",
        )
        .bind(club)
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    assert_eq!(revoked(pool.clone()).await, 0, "reporting changes nothing");
    let acted = admin::leaked_invites::run(&pool, true, now).await.unwrap();
    assert_eq!((acted.live_links, acted.revoked), (2, 2));
    assert_eq!(revoked(pool.clone()).await, 2, "only the live links, marked as turned off by Clubroom");
    let audited: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit.entries WHERE action = 'INVITE_LINK_REVOKED' AND actor_id = $1
           AND details->>'clubId' = $2 AND target_label LIKE 'Clubroom turned off an invite link%'",
    )
    .bind(Uuid::nil())
    .bind(club.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audited, 2);
    // one notice for the club, to whoever makes its invite links (the owner here), never pushed
    let told: Vec<serde_json::Value> = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'draft'->'data'->>'clubId' = $1",
    )
    .bind(club.to_string())
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0]["recipients"], serde_json::json!([owner]));
    assert_eq!(told[0]["draft"]["type"], "INVITE_LINK_TURNED_OFF");
    assert!(told[0]["draft"]["title"].as_str().unwrap().starts_with("2 invite links for "));
    assert!(told[0]["draft"]["link"].as_str().unwrap().ends_with("/settings/invites"));
    assert_eq!(admin::leaked_invites::run(&pool, true, now).await.unwrap().revoked, 0, "a second run finds none live");
}
