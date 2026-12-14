//! The community rules and moderators against a real database (Java's `CommunityRulesIntegrationTests` and the
//! appointment parts of `ModerationIntegrationTests`). Skipped without `TEST_DATABASE_URL`. The rules are one
//! sequence shared by every test in the database, so one test walks through them.

use clubs::Actor;
use moderation::rules::{self, PublishRequest};
use moderation::{Error, Refusal, moderators, removals};
use platform::db::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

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

#[tokio::test]
#[allow(clippy::too_many_lines)] // one removal story in order: the refusals, the notice, the reports, the audit
async fn moderators_remove_posts_and_the_author_hears_why() {
    let Some(pool) = platform::testing::database().await else { return };
    let ana = identity::test_person(&pool, "rmana", None).await;
    let mia = Actor { user: identity::test_person(&pool, "rmmia", None).await, admin: false };
    let boss = identity::test_person(&pool, "rmboss", None).await;
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(boss)
        .execute(&pool)
        .await
        .unwrap();
    let post = |author: Uuid, body: &'static str| {
        let pool = pool.clone();
        async move {
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO community.posts (id, topic_id, author_id, body, created_at)
                 SELECT $1, id, $2, $3, now() FROM community.topics WHERE slug = 'general'",
            )
            .bind(id)
            .bind(author)
            .bind(body)
            .execute(&pool)
            .await
            .unwrap();
            id
        }
    };
    let spam = post(ana, "buy now").await;
    let admins = post(boss, "rules").await;
    let why = notify::removal::Why { reason: Some("Spam".into()), note: Some("keeps posting links".into()) };
    let now = OffsetDateTime::now_utc();

    let mut tx = pool.begin().await.unwrap();
    assert_eq!(refused(removals::post(&mut tx, mia, spam, &why, now).await), Refusal::NotAModerator);
    sqlx::query("INSERT INTO community.moderators (user_id, appointed_by, appointed_at) VALUES ($1, $1, now())")
        .bind(mia.user)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(refused(removals::post(&mut tx, mia, Uuid::now_v7(), &why, now).await), Refusal::PostNotFound);
    assert_eq!(refused(removals::post(&mut tx, mia, admins, &why, now).await), Refusal::AdminsContent);
    removals::post(&mut tx, mia, spam, &why, now).await.unwrap();
    removals::post(&mut tx, mia, spam, &why, now).await.unwrap();
    tx.commit().await.unwrap();

    let hidden_by: Option<Uuid> = sqlx::query_scalar("SELECT hidden_by FROM community.posts WHERE id = $1")
        .bind(spam)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(hidden_by, Some(mia.user));
    let told: Vec<serde_json::Value> = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'draft'->'data'->>'contentId' = $1",
    )
    .bind(spam.to_string())
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(told.len(), 1, "once, however often it's removed");
    let draft = &told[0]["draft"];
    assert_eq!(draft["title"], "A moderator removed your Community post in General");
    assert_eq!(
        draft["body"],
        format!(
            "Reason: Spam.\nTheir note: “keeps posting links”\nWhat you posted: buy now\n{}",
            notify::removal::RECOURSE
        )
    );
    assert_eq!(told[0]["recipients"], serde_json::json!([ana]));
    let details: serde_json::Value = sqlx::query_scalar(
        "SELECT details FROM audit.entries WHERE action = 'COMMUNITY_POST_REMOVED' AND target_id = $1",
    )
    .bind(spam.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(details, serde_json::json!({"reason": "Spam", "note": "keeps posting links", "authorId": ana}));

    // An admin removes an admin's post.
    let mut tx = pool.begin().await.unwrap();
    removals::post(&mut tx, Actor { user: boss, admin: true }, admins, &notify::removal::Why::default(), now)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    // #1531: a post its author deleted: 409 ALREADY_DELETED naming them, no notice, its open reports decided
    // (each reporter told), and a reply's root counted down once only.
    let root = post(ana, "root").await;
    let reply = post(ana, "a reply").await;
    sqlx::query("UPDATE community.posts SET root_id = $1, reply_to_id = $1 WHERE id = $2")
        .bind(root)
        .bind(reply)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE community.posts SET reply_count = 0 WHERE id = $1").bind(root).execute(&pool).await.unwrap();
    sqlx::query("UPDATE community.posts SET deleted_at = now() WHERE id = $1")
        .bind(reply)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO report.reports (id, reporter_id, target_type, target_id, target_author_id, reason, created_at)
         VALUES (gen_random_uuid(), $1, 'COMMUNITY_POST', $2, $3, 'SPAM', now())",
    )
    .bind(boss)
    .bind(reply.to_string())
    .bind(ana)
    .execute(&pool)
    .await
    .unwrap();
    let mut tx = pool.begin().await.unwrap();
    let removal = removals::post(&mut tx, mia, reply, &why, now).await.unwrap();
    tx.commit().await.unwrap();
    let ana_name = identity::summaries(&pool, &[ana]).await.unwrap().remove(&ana).unwrap().display_name;
    let problem = removal.problem().expect("409");
    assert_eq!((problem.status, problem.code.as_str()), (409, "ALREADY_DELETED"));
    assert_eq!(problem.detail, Some(format!("{ana_name} already deleted this, so there's nothing to remove.")));
    let (status, by): (String, Option<Uuid>) = sqlx::query_as(
        "SELECT status, decided_by FROM report.reports WHERE target_type = 'COMMUNITY_POST' AND target_id = $1",
    )
    .bind(reply.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((status.as_str(), by), ("ACTIONED", Some(mia.user)));
    let handled: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE kind = 'notify.requested'
           AND payload->'draft'->>'type' = 'REPORT_HANDLED' AND payload->'recipients' ? $1",
    )
    .bind(boss.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(handled >= 1, "the reporter is told");
    let notices: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'draft'->'data'->>'contentId' = $1",
    )
    .bind(reply.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(notices, 0, "the author hears nothing");
    let hidden: bool = sqlx::query_scalar("SELECT hidden_at IS NOT NULL FROM community.posts WHERE id = $1")
        .bind(reply)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(!hidden, "nothing removed");

    // A live reply removed: its root counts one fewer (the author deleting it afterwards: posts' community tests).
    let live = post(ana, "another reply").await;
    sqlx::query("UPDATE community.posts SET root_id = $1, reply_to_id = $1 WHERE id = $2")
        .bind(root)
        .bind(live)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE community.posts SET reply_count = 1 WHERE id = $1").bind(root).execute(&pool).await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    assert_eq!(removals::post(&mut tx, mia, live, &why, now).await.unwrap(), removals::Removal::Done);
    tx.commit().await.unwrap();
    let count: i32 = sqlx::query_scalar("SELECT reply_count FROM community.posts WHERE id = $1")
        .bind(root)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}
