//! The activity log (#1634) against a real database: one row per kind and target, clipped as Java clips, and pruned
//! after 90 days. Skipped without `TEST_DATABASE_URL`.

use platform::activity::Activity;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

/// A `NEW_CLUB` row: the one kind the prune keeps while it's recent whatever its target (#1246 drops the others whose
/// post, event or join went).
fn posted(target: Uuid, at: OffsetDateTime) -> Activity {
    Activity {
        kind: "NEW_CLUB".into(),
        actor_id: Uuid::now_v7(),
        club_id: Uuid::now_v7(),
        space_id: Some(Uuid::now_v7()),
        target_id: target,
        title: Some("t".repeat(250)),
        excerpt: Some("e".into()),
        at,
        private_join: false,
        closed_join: false,
    }
}

#[tokio::test]
async fn an_activity_is_recorded_once_and_pruned_after_ninety_days() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let (fresh, old) = (Uuid::now_v7(), Uuid::now_v7());
    social::activity::record(&pool, posted(fresh, now)).await.unwrap();
    social::activity::record(&pool, posted(fresh, now)).await.unwrap(); // Java's recorder, or a redelivery
    social::activity::record(&pool, posted(old, now - Duration::days(91))).await.unwrap();
    let titles: Vec<String> = sqlx::query_scalar("SELECT title FROM social.activities WHERE target_id = $1")
        .bind(fresh)
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(titles.len(), 1, "once");
    assert_eq!((titles[0].chars().count(), titles[0].ends_with('…')), (200, true), "clipped as Java clips");
    assert!(
        social::activity::prune(&pool, now).await.unwrap() >= 1,
        "the old one, at least (other tests share the table)"
    );
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM social.activities WHERE target_id = ANY($1)")
        .bind(vec![fresh, old])
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(left, 1);
}
