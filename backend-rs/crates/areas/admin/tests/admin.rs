//! The audit log's reading and prune, and Needs you's counts, against a real database (Java's
//! `AuditIntegrationTests` and `NeedsYouIntegrationTests`). Skipped without `TEST_DATABASE_URL`.

use admin::audit::{self, Entry};
use admin::audit_log::{self, Filters, Query};
use admin::needs_you;
use platform::db::PgPool;
use serde_json::json;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

async fn record(
    pool: &PgPool,
    actor: Uuid,
    action: &str,
    target: &str,
    details: serde_json::Value,
    at: OffsetDateTime,
) {
    let mut conn = pool.acquire().await.unwrap();
    let entry = Entry {
        actor,
        action,
        target_type: "CLUB",
        target_id: target.to_owned(),
        label: Some(format!("{action} label")),
        details,
    };
    audit::record(&mut conn, entry, at).await.unwrap();
}

fn query(filters: Filters) -> Query {
    filters.read().unwrap()
}

#[tokio::test]
async fn entries_come_newest_first_and_each_filter_narrows_them() {
    let Some(pool) = platform::testing::database().await else { return };
    let (admin, other) = (Uuid::now_v7(), Uuid::now_v7());
    let now = OffsetDateTime::now_utc().replace_nanosecond(0).unwrap();
    record(&pool, admin, "CLUB_APPROVED", "c1", json!({}), now - Duration::hours(3)).await;
    record(&pool, other, "USER_TOKENS_REVOKED", "u1", json!({ "reason": "Leaked token" }), now - Duration::hours(2))
        .await;
    record(
        &pool,
        admin,
        "CLUB_ARCHIVED",
        "c1",
        json!({ "reason": "Inactive", "previous": 1 }),
        now - Duration::hours(1),
    )
    .await;

    let all = audit_log::page(&pool, &Query::default()).await.unwrap();
    let actions: Vec<&str> = all.items.iter().map(|e| e.action.as_str()).collect();
    assert_eq!(actions, ["CLUB_ARCHIVED", "USER_TOKENS_REVOKED", "CLUB_APPROVED"]);
    assert_eq!(all.next_before, None, "not a full page");
    let newest = serde_json::to_string(&all.items[0]).unwrap();
    // Java's AuditEntry, field for field and in its order; details keep jsonb's key order (shorter keys first), which
    // isn't serde_json's alphabetical one.
    let at = platform::instant::format(now - Duration::hours(1));
    assert_eq!(
        newest,
        format!(
            r#"{{"id":"{}","at":"{at}","actorId":"{admin}","action":"CLUB_ARCHIVED","targetType":"CLUB","targetId":"c1","targetLabel":"CLUB_ARCHIVED label","details":{{"reason":"Inactive","previous":1}},"actorLabel":null}}"#,
            all.items[0].id
        )
    );

    let mine =
        audit_log::page(&pool, &query(Filters { actor: Some(admin.to_string()), ..Filters::default() })).await.unwrap();
    assert_eq!(mine.items.len(), 2);
    let approved =
        Filters { actor: Some(admin.to_string()), action: Some("CLUB_APPROVED".into()), ..Filters::default() };
    let approved = audit_log::page(&pool, &query(approved)).await.unwrap();
    assert_eq!(approved.items.len(), 1);
    assert_eq!(approved.items[0].target_id, "c1");
    let about_u1 =
        audit_log::page(&pool, &query(Filters { target: Some(" u1 ".into()), ..Filters::default() })).await.unwrap();
    assert_eq!(about_u1.items.len(), 1);
    assert_eq!(about_u1.items[0].details.get(), r#"{"reason":"Leaked token"}"#);
    let window = Filters {
        from: Some(platform::instant::format(now - Duration::minutes(150))),
        to: Some(platform::instant::format(now - Duration::hours(1))),
        ..Filters::default()
    };
    let window = audit_log::page(&pool, &query(window)).await.unwrap();
    let actions: Vec<&str> = window.items.iter().map(|e| e.action.as_str()).collect();
    assert_eq!(actions, ["USER_TOKENS_REVOKED"], "from is inclusive, to exclusive");

    let mut actors = audit_log::actors(&pool).await.unwrap();
    actors.sort();
    let mut expected = vec![admin, other];
    expected.sort();
    assert_eq!(actors, expected);
    assert_eq!(audit_log::actions(&pool).await.unwrap(), ["CLUB_APPROVED", "CLUB_ARCHIVED", "USER_TOKENS_REVOKED"]);
}

#[tokio::test]
async fn a_full_page_says_where_the_next_one_starts_and_setup_is_named() {
    let Some(pool) = platform::testing::database().await else { return };
    let start = OffsetDateTime::now_utc().replace_nanosecond(0).unwrap() - Duration::days(1);
    for i in 0..51 {
        record(&pool, Uuid::nil(), "MIGRATED", &format!("t{i}"), json!({}), start + Duration::minutes(i)).await;
    }
    let first = audit_log::page(&pool, &Query::default()).await.unwrap();
    assert_eq!(first.items.len(), 50);
    assert_eq!(first.next_before, Some(start + Duration::minutes(1)));
    assert_eq!(first.items[0].actor_label, Some("Clubroom setup"));
    let before = Filters { before: first.next_before.map(platform::instant::format), ..Filters::default() };
    let second = audit_log::page(&pool, &query(before)).await.unwrap();
    assert_eq!(second.items.len(), 1);
    assert_eq!(second.items[0].target_id, "t0");
    assert_eq!(second.next_before, None);
}

#[tokio::test]
async fn entries_older_than_a_year_are_pruned() {
    let Some(pool) = platform::testing::database().await else { return };
    let actor = Uuid::now_v7();
    let now = OffsetDateTime::now_utc();
    record(&pool, actor, "OLD", "x", json!({}), now - Duration::days(400)).await;
    record(&pool, actor, "RECENT", "y", json!({}), now - Duration::days(10)).await;
    assert_eq!(audit_log::prune(&pool, now).await.unwrap(), 1);
    let left = sqlx::query_scalar::<_, String>("SELECT action FROM audit.entries WHERE actor_id = $1")
        .bind(actor)
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(left, ["RECENT"]);
}

async fn report(pool: &PgPool, target: &str, author: Uuid) {
    sqlx::query(
        "INSERT INTO report.reports (id, reporter_id, target_type, target_id, target_author_id, reason, status, created_at)
         VALUES (gen_random_uuid(), gen_random_uuid(), 'USER', $1, $2, 'SPAM', 'OPEN', now())",
    )
    .bind(target)
    .bind(author)
    .execute(pool)
    .await
    .unwrap();
}

async fn ticket(pool: &PgPool, kind: &str, reason: Option<&str>, status: &str, age: &str) {
    sqlx::query(
        "INSERT INTO support.tickets (id, number, reporter_id, contact_email, type, title, description, status,
           cant_log_in_reason, created_at, updated_at)
         VALUES (gen_random_uuid(), nextval('support.ticket_number_seq'),
           CASE WHEN $1 = 'CANT_LOG_IN' THEN NULL ELSE gen_random_uuid() END,
           CASE WHEN $1 = 'CANT_LOG_IN' THEN 'x@example.test' END, $1, 'Help', 'Please', $2, $3,
           now() - $4::interval, now() - $4::interval)",
    )
    .bind(kind)
    .bind(status)
    .bind(reason)
    .bind(age)
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn each_kind_counts_once_and_never_the_viewers_own_reports() {
    let Some(pool) = platform::testing::database().await else { return };
    let admin = Uuid::now_v7();
    let before = needs_you::of(&pool, admin, OffsetDateTime::now_utc()).await.unwrap();
    let target = Uuid::now_v7().to_string();
    for _ in 0..2 {
        report(&pool, &target, Uuid::now_v7()).await; // two reporters, one thing (MO-13)
    }
    report(&pool, &Uuid::now_v7().to_string(), admin).await; // MO-9: about the viewer
    ticket(&pool, "CANT_LOG_IN", Some("LOST_42"), "RECEIVED", "3 days").await; // locked out: at once, only there
    ticket(&pool, "CANT_LOG_IN", Some("FORGOT_PASSWORD"), "OPEN", "2 days").await; // waiting over a day
    ticket(&pool, "BUG", None, "RECEIVED", "25 hours").await; // waiting over a day
    ticket(&pool, "BUG", None, "RECEIVED", "2 hours").await; // not yet
    ticket(&pool, "BUG", None, "WAITING_ON_REPORTER", "3 days").await; // waiting for them, not us
    ticket(&pool, "BUG", None, "RESOLVED", "3 days").await;

    let after = needs_you::of(&pool, admin, OffsetDateTime::now_utc()).await.unwrap();
    assert_eq!(after.reports - before.reports, 1);
    assert_eq!(after.locked_out - before.locked_out, 1);
    assert_eq!(after.help_waiting - before.help_waiting, 2);
    assert_eq!((after.reviews, after.offers, after.deletions_due), (0, 0, 0));
    let json = serde_json::to_value(after).unwrap();
    let keys: Vec<&str> = json.as_object().unwrap().keys().map(String::as_str).collect();
    for key in ["reports", "reviews", "clubApprovals", "revivals", "noOwner", "offers", "lockedOut", "helpWaiting"] {
        assert!(keys.contains(&key), "{key} in {keys:?}");
    }
    assert!(keys.contains(&"deletionsDue"));
}
