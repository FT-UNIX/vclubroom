//! #1338 (FA-2): the break-glass command against a real database. Skipped without `TEST_DATABASE_URL`.

use server::setup::{Outcome, reset_two_factor};
use time::OffsetDateTime;

#[tokio::test]
async fn the_break_glass_turns_two_factor_off_audits_and_emails() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    assert_eq!(reset_two_factor(&pool, "nobody-here", now).await.unwrap(), Outcome::NoAccount("nobody-here".into()));

    let id = identity::test_person(&pool, "glass", None).await;
    let login: String =
        sqlx::query_scalar("SELECT handle FROM identity.users WHERE id = $1").bind(id).fetch_one(&pool).await.unwrap();
    let outcome = reset_two_factor(&pool, &login.to_uppercase(), now).await.unwrap();
    assert_eq!(outcome, Outcome::Reset(login.clone()));
    let audited: (uuid::Uuid, String) = sqlx::query_as(
        "SELECT actor_id, details->>'by' FROM audit.entries WHERE action = 'USER_TWO_FACTOR_RESET' AND target_id = $1",
    )
    .bind(id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audited, (uuid::Uuid::nil(), "Clubroom setup".to_owned()));
    let asked: serde_json::Value = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'recipients' ? $1::text",
    )
    .bind(id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(asked["draft"]["type"], "TWO_FACTOR_RESET");
    assert_eq!(asked["draft"]["link"], "/settings/security");
    // the design lead's words, one builder with an admin's reset (identity::two_factor_off pins them)
    assert_eq!(asked["draft"]["title"], "Two-factor login was turned off on your account");
    let body = asked["draft"]["body"].as_str().expect("a body");
    assert!(
        body.starts_with("It was turned off from the server on ") && body.contains(" (Lisbon time), after a request"),
        "{body}"
    );
    let ended: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE target = 'java' AND kind = 'identity.sessions_end' AND payload->>'userId' = $1
           AND (payload->>'before')::timestamptz IS NOT NULL",
    )
    .bind(id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(ended, 1, "its sessions end too");
}
