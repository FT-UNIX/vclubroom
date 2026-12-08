//! History against PostgreSQL (`TEST_DATABASE_URL`; skipped without it), over Java's tables.

use history::timeline::{self, Approved, Archived, CreationRequested, Cursor, OwnerChanged, OwnerSteppedDown, Revived};
use time::macros::datetime;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

#[tokio::test]
async fn each_fact_is_recorded_once_with_java_s_dedup_keys() {
    let Some(pool) = platform::testing::database().await else { return };
    let founder = identity::test_person(&pool, "founder", None).await;
    let admin = identity::test_person(&pool, "admin", None).await;
    let club = clubs::testing::club(&pool, founder, &[]).await;
    let t0 = datetime!(2026-12-01 10:00:00 UTC);
    let at = |hours: i64| t0 + Duration::hours(hours);
    // Java's instants keep their microseconds: the owner keys end with them as Instant.toString writes them.
    let owner_at = datetime!(2026-12-01 15:00:00.1234 UTC);
    for _ in 0..2 {
        timeline::creation_requested(
            &pool,
            CreationRequested { club_id: club, founder_id: founder, occurred_at: at(0) },
        )
        .await
        .unwrap();
        let approved =
            Approved { club_id: club, founder_id: founder, approved_by: Some(admin), era: 1, occurred_at: at(1) };
        timeline::approved(&pool, approved).await.unwrap();
        let added = OwnerChanged {
            club_id: club,
            user_id: admin,
            reason: Some("INVITATION".to_owned()),
            by: Some(founder),
            occurred_at: owner_at,
        };
        timeline::owner_added(&pool, added).await.unwrap();
        timeline::owner_stepped_down(&pool, OwnerSteppedDown { club_id: club, user_id: admin, occurred_at: at(6) })
            .await
            .unwrap();
        let archived = Archived {
            club_id: club,
            ended_era: Some(1),
            archived_by: Some(admin),
            reason: None,
            occurred_at: Some(at(7)),
        };
        assert!(timeline::archived(&pool, archived).await.unwrap());
        let revived =
            Revived { club_id: club, new_era: 2, new_owner_id: founder, approved_by: Some(admin), occurred_at: at(8) };
        timeline::revived(&pool, revived).await.unwrap();
    }
    let old = Archived { club_id: club, ended_era: None, archived_by: None, reason: None, occurred_at: None };
    assert!(!timeline::archived(&pool, old).await.unwrap(), "an old row without the details is left to Java");

    let keys: Vec<(String, i32, String)> = sqlx::query_as(
        "SELECT dedup_key, era, data::text FROM history.timeline_entries WHERE club_id = $1 ORDER BY occurred_at",
    )
    .bind(club)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        keys,
        [
            (format!("CREATION_REQUESTED:{club}"), 0, "{}".to_owned()),
            (format!("FOUNDED:{club}"), 1, "{}".to_owned()),
            (
                format!("OWNER_ADDED:{club}:{admin}:2026-12-01T15:00:00.123400Z"),
                1,
                r#"{"reason": "INVITATION"}"#.to_owned()
            ),
            (format!("OWNER_STEPPED_DOWN:{club}:{admin}:2026-12-01T16:00:00Z"), 1, "{}".to_owned()),
            (format!("ARCHIVED:{club}:1"), 1, r#"{"reason": ""}"#.to_owned()),
            (format!("REVIVED:{club}:2"), 2, "{}".to_owned()),
        ]
    );
}

#[tokio::test]
async fn a_timeline_is_read_newest_first_a_page_at_a_time() {
    let Some(pool) = platform::testing::database().await else { return };
    let founder = identity::test_person(&pool, "founder", None).await;
    let club = clubs::testing::club(&pool, founder, &[]).await;
    let now = OffsetDateTime::now_utc();
    // Two facts at the same instant: the id breaks the tie, as Java's keyset does.
    for (i, hours) in [0, 1, 1, 2].into_iter().enumerate() {
        let e = OwnerSteppedDown { club_id: club, user_id: founder, occurred_at: now + Duration::hours(hours) };
        if i == 2 {
            // Same club, user and instant would be the same fact: give the twin another subject.
            let other = identity::test_person(&pool, "other", None).await;
            timeline::owner_stepped_down(&pool, OwnerSteppedDown { user_id: other, ..e }).await.unwrap();
        } else {
            timeline::owner_stepped_down(&pool, e).await.unwrap();
        }
    }
    let mut conn = pool.acquire().await.unwrap();
    let first = timeline::page(&mut conn, club, Cursor::FIRST, 3).await.unwrap();
    assert_eq!(first.items.len(), 3);
    assert!(first.items.windows(2).all(|w| (w[0].occurred_at, w[0].id) > (w[1].occurred_at, w[1].id)), "newest first");
    let actor = first.items[0].actor.as_ref().expect("the person who stepped down");
    assert_eq!((actor.id, first.items[0].kind.as_str()), (founder, "OWNER_STEPPED_DOWN"));
    let next = Cursor::decode(first.next_cursor.as_deref().expect("more")).unwrap();
    let second = timeline::page(&mut conn, club, next, 3).await.unwrap();
    assert_eq!((second.items.len(), second.next_cursor), (1, None));
    let all: Vec<Uuid> = first.items.iter().chain(&second.items).map(|e| e.id).collect();
    let mut unique = all.clone();
    unique.dedup();
    assert_eq!(unique.len(), 4, "no entry twice, none skipped");
}
