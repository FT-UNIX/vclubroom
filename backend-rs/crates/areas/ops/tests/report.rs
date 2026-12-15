//! The operators' report against a real database (Java's `OpsIntegrationTests`), plus the Rust outbox's rows and the
//! Rust role's read of Java's publications. Skipped without `TEST_DATABASE_URL`; Redis is one that isn't there, so
//! the refused count is 0 and the 42 app's state unknown, as when Redis doesn't answer.

use std::time::Duration;

use platform::db::PgPool;
use platform::kv::ConnectionManager;

fn no_redis() -> ConnectionManager {
    let nowhere = platform::kv::RedisConfig { host: "127.0.0.1".into(), port: 1 };
    platform::kv::connect_lazy(&nowhere, Duration::from_millis(200)).unwrap()
}

async fn exec(pool: &PgPool, sql: &'static str) {
    sqlx::query(sql).execute(pool).await.unwrap();
}

#[tokio::test]
async fn admins_see_stuck_listeners_both_outboxes_emails_and_the_tracker() {
    let Some(pool) = platform::testing::database().await else { return };
    exec(
        &pool,
        "INSERT INTO public.event_publication (id, listener_id, event_type, serialized_event, publication_date)
         VALUES (gen_random_uuid(), 'pt.vclubroom.test.StuckListener.on(pt.vclubroom.test.Happened)',
                 'pt.vclubroom.test.Happened', '{}', now() - interval '1 hour')",
    )
    .await;
    exec(
        &pool,
        "INSERT INTO outbox.messages (id, target, kind, payload, created_at) VALUES
           (gen_random_uuid(), 'rust', 'forum.post_published', '{}', now() - interval '5 minutes'),
           (gen_random_uuid(), 'rust', 'forum.post_published', '{}', now()),
           (gen_random_uuid(), 'java', 'probe.ping', '{}', now() - interval '10 minutes')",
    )
    .await;
    exec(
        &pool,
        "INSERT INTO outbox.messages (id, target, kind, payload, delivered_at) VALUES
           (gen_random_uuid(), 'rust', 'calendar.event_created', '{}', now())",
    )
    .await;
    exec(
        &pool,
        "INSERT INTO notification.notifications (id, recipient_id, type, title, dedup_key, in_app, email_requested,
           email_attempts, email_next_attempt_at, email_last_error, created_at)
         VALUES (gen_random_uuid(), gen_random_uuid(), 'CLUB_APPROVED', 'Chess is approved', 'TEST:ops', true, true, 8,
                 now(), 'SMTP delivery failed: 550 no such user', now())",
    )
    .await;
    exec(
        &pool,
        "INSERT INTO support.tickets (id, number, reporter_id, type, title, description, status, tracker_attempts,
           tracker_next_attempt_at, tracker_last_error, created_at, updated_at)
         VALUES (gen_random_uuid(), nextval('support.ticket_number_seq'), gen_random_uuid(), 'BUG', 'Broken', 'It is',
                 'RECEIVED', 3, now() + interval '1 hour', 'Forgejo unreachable: Connection refused',
                 now() - interval '20 minutes', now())",
    )
    .await;

    let report = ops::report::report(&pool, &mut no_redis(), "https://tickets.example/").await.unwrap();
    let outbox: Vec<(&str, &str, i64)> =
        report.outbox.iter().map(|l| (l.listener.as_str(), l.event_type.as_str(), l.count)).collect();
    assert_eq!(
        outbox,
        [
            ("StuckListener.on", "Happened", 1), // Java's first, as Java lists them
            ("outbox:java", "probe.ping", 1),    // then the Rust outbox's, oldest first; delivered rows aren't
            ("outbox:rust", "forum.post_published", 2),
        ]
    );
    assert_eq!(report.emails.failed, 1);
    assert_eq!(report.emails.last_error.as_deref(), Some("SMTP delivery failed: 550 no such user"));
    assert_eq!(report.tickets.unsent_tickets, 1);
    assert!(report.tickets.oldest_unsent.is_some() && report.tickets.last_read.is_some());
    assert_eq!(report.tickets.last_error.as_deref(), Some("Forgejo unreachable: Connection refused"));
    assert_eq!(report.tickets.tracker_url, "https://tickets.example/");
    assert_eq!((report.refused_api_requests, &report.forty_two_app), (0, &None));

    let json = serde_json::to_value(&report).unwrap();
    let keys: Vec<&str> = json.as_object().unwrap().keys().map(String::as_str).collect();
    for key in ["outbox", "emails", "tickets", "refusedApiRequests", "measuredAt", "fortyTwoApp"] {
        assert!(keys.contains(&key), "{key} in {keys:?}");
    }
    assert_eq!(json["fortyTwoApp"], serde_json::Value::Null, "Java writes the null");
}

/// V202612172800: the Rust backend's role counts Java's publications through `ops.java_publications` and reaches
/// nothing in schema public: not the publications themselves, nor a table Flyway creates there later.
#[tokio::test]
async fn the_rust_role_reads_the_publication_counts_only() {
    let Some(pool) = platform::testing::database().await else { return };
    exec(&pool, "CREATE TABLE public.created_later (id int)").await;
    for (sql, refused) in [
        ("SELECT count(*) FROM ops.java_publications", None),
        ("INSERT INTO ops.java_publications VALUES ('l', 'e', 1, now())", Some("cannot insert into view")),
        ("SELECT count(*) FROM public.event_publication", Some("permission denied for schema public")),
        ("SELECT count(*) FROM public.created_later", Some("permission denied for schema public")),
    ] {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("SET LOCAL ROLE vclubroom_dml").execute(&mut *tx).await.unwrap();
        let result = sqlx::query(sql).execute(&mut *tx).await;
        match (refused, result) {
            (None, result) => assert!(result.is_ok(), "{sql}: {result:?}"),
            (Some(why), Err(e)) => assert!(e.to_string().contains(why), "{sql}: {e}"),
            (Some(_), Ok(_)) => panic!("{sql}: allowed"),
        }
    }
}
