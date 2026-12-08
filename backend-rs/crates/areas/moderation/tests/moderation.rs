//! The community rules and moderators against a real database (Java's `CommunityRulesIntegrationTests` and the
//! appointment parts of `ModerationIntegrationTests`). Skipped without `TEST_DATABASE_URL`. The rules are one
//! sequence shared by every test in the database, so one test walks through them.

use clubs::Actor;
use moderation::rules::{self, PublishRequest};
use moderation::{Error, Refusal, moderators};
use platform::db::PgPool;
use time::OffsetDateTime;

fn refused<T: std::fmt::Debug>(r: Result<T, Error>) -> Refusal {
    match r {
        Err(Error::Refused(r)) => r,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

async fn publish(pool: &PgPool, by: Actor, request: PublishRequest) -> Result<rules::Current, Error> {
    let mut tx = pool.begin().await.unwrap();
    let published = rules::publish(&mut tx, by, request, OffsetDateTime::now_utc()).await;
    if published.is_ok() {
        tx.commit().await.unwrap();
    }
    published
}

fn request(base: i32, body: &str, note: Option<&str>, tell: bool) -> PublishRequest {
    PublishRequest {
        base_version: Some(base),
        body: Some(body.into()),
        note: note.map(Into::into),
        tell_everyone: Some(tell),
    }
}

#[tokio::test]
async fn admins_publish_versions_on_top_of_the_one_they_opened() {
    let Some(pool) = platform::testing::database().await else { return };
    let admin = Actor { user: identity::test_person(&pool, "rulesadm", None).await, admin: true };
    let latest = rules::current(&pool).await.unwrap();
    let base = latest.version;

    assert_eq!(refused(publish(&pool, admin, request(base, "  ", None, false)).await), Refusal::RulesEmpty);
    let long = "x".repeat(20_001);
    assert_eq!(refused(publish(&pool, admin, request(base, &long, None, false)).await), Refusal::RulesTooLong);
    let note = "n".repeat(301);
    assert_eq!(
        refused(publish(&pool, admin, request(base, "Be kind.", Some(&note), false)).await),
        Refusal::NoteTooLong
    );
    assert_eq!(
        refused(publish(&pool, admin, request(base, "Be kind.", Some("  "), true)).await),
        Refusal::NoteRequired
    );
    assert_eq!(refused(publish(&pool, admin, request(base - 1, "Be kind.", None, false)).await), Refusal::RulesChanged);
    let same = format!("  {}\n", latest.body);
    assert_eq!(refused(publish(&pool, admin, request(base, &same, None, false)).await), Refusal::RulesUnchanged);

    let body = format!("Be kind. ({})", uuid::Uuid::now_v7());
    let published = publish(&pool, admin, request(base, &format!(" {body} "), Some(" Kinder. "), true)).await.unwrap();
    assert_eq!(
        (published.version, published.body.as_str(), published.note.as_deref()),
        (base + 1, body.as_str(), Some("Kinder."))
    );
    assert_eq!(rules::current(&pool).await.unwrap(), published);

    let mut conn = pool.acquire().await.unwrap();
    let history = rules::history(&mut conn).await.unwrap();
    assert_eq!(history[0].version, base + 1);
    assert_eq!(history[0].published_by.as_ref().map(|p| p.id), Some(admin.user));
    let one = rules::version(&mut conn, base + 1).await.unwrap();
    assert_eq!((one.body.as_str(), one.published_by.map(|p| p.id)), (body.as_str(), Some(admin.user)));
    assert_eq!(refused(rules::version(&mut conn, 99_999).await), Refusal::VersionNotFound);

    let told: serde_json::Value = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE kind = 'moderation.community_rules_published' ORDER BY id DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(told, serde_json::json!({ "version": base + 1, "note": "Kinder.", "tellEveryone": true }));
    let (label, details): (String, serde_json::Value) = sqlx::query_as(
        "SELECT target_label, details FROM audit.entries WHERE action = 'RULES_UPDATED' AND target_id = $1",
    )
    .bind((base + 1).to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(label, format!("Community rules v{}", base + 1));
    assert_eq!(details, serde_json::json!({ "version": base + 1, "toldEveryone": true, "note": "Kinder." }));
}

#[tokio::test]
async fn admins_appoint_moderators_by_name_and_dismiss_them() {
    let Some(pool) = platform::testing::database().await else { return };
    let admin = Actor { user: identity::test_person(&pool, "modadm", None).await, admin: true };
    let mia = Actor { user: identity::test_person(&pool, "mia", None).await, admin: false };
    let handle: String = sqlx::query_scalar("SELECT handle FROM identity.users WHERE id = $1")
        .bind(mia.user)
        .fetch_one(&pool)
        .await
        .unwrap();

    assert!(!moderators::is_moderator(&pool, mia).await.unwrap());
    assert!(moderators::is_moderator(&pool, admin).await.unwrap(), "admins always moderate");
    let mut tx = pool.begin().await.unwrap();
    let now = OffsetDateTime::now_utc();
    assert_eq!(refused(moderators::appoint(&mut tx, admin, "nobody-at-all", now).await), Refusal::UserNotFound);
    let appointed = moderators::appoint(&mut tx, admin, &format!(" {} ", handle.to_uppercase()), now).await.unwrap();
    assert_eq!(appointed.person.id, mia.user);
    let again = moderators::appoint(&mut tx, admin, &handle, now + time::Duration::hours(1)).await.unwrap();
    assert_eq!(again.appointed_at, appointed.appointed_at, "appointing again changes nothing");
    tx.commit().await.unwrap();
    assert!(moderators::is_moderator(&pool, mia).await.unwrap());
    let listed = moderators::list(&mut pool.acquire().await.unwrap()).await.unwrap();
    assert!(listed.iter().any(|m| m.person.id == mia.user));

    let mut tx = pool.begin().await.unwrap();
    moderators::dismiss(&mut tx, admin, mia.user, now).await.unwrap();
    tx.commit().await.unwrap();
    assert!(!moderators::is_moderator(&pool, mia).await.unwrap());
    let actions: Vec<String> =
        sqlx::query_scalar("SELECT action FROM audit.entries WHERE target_id = $1 ORDER BY action")
            .bind(mia.user.to_string())
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        actions,
        ["COMMUNITY_MODERATOR_APPOINTED", "COMMUNITY_MODERATOR_APPOINTED", "COMMUNITY_MODERATOR_DISMISSED"]
    );
}
