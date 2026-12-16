//! The community rules and moderators against a real database (Java's `CommunityRulesIntegrationTests` and the
//! appointment parts of `ModerationIntegrationTests`). Skipped without `TEST_DATABASE_URL`. The rules are one
//! sequence shared by every test in the database, so one test walks through them.

use clubs::Actor;
use moderation::rules::{self, PublishRequest};
use moderation::{Error, Refusal, moderators, removals};
use platform::db::PgPool;
use serde_json::json;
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

    // #1825: the notice itself, to everyone who can sign in (the admin too, as Java's did), nothing for Java
    let told: Vec<serde_json::Value> = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE kind = 'notify.requested'
           AND payload->'draft'->>'dedupKey' = $1 ORDER BY id",
    )
    .bind(format!("COMMUNITY_RULES_UPDATED:{}", base + 1))
    .fetch_all(&pool)
    .await
    .unwrap();
    let draft = &told[0]["draft"];
    assert_eq!(
        (&draft["type"], &draft["title"], &draft["body"], &draft["link"], &draft["data"]),
        (
            &json!("COMMUNITY_RULES_UPDATED"),
            &json!("The Community rules changed"),
            &json!("Kinder."),
            &json!("/rules#what-changed"),
            &json!({ "version": base + 1 })
        )
    );
    let everyone: Vec<String> = told
        .iter()
        .flat_map(|t| t["recipients"].as_array().unwrap().iter().map(|r| r.as_str().unwrap().to_owned()))
        .collect();
    assert!(everyone.contains(&admin.user.to_string()), "everyone who can sign in");
    assert_eq!(told[0]["actorId"], serde_json::Value::Null);
    let java: i64 =
        sqlx::query_scalar("SELECT count(*) FROM outbox.messages WHERE kind = 'moderation.community_rules_published'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(java, 0, "nothing for Java any more");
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
    // #1762: reported 3 hours ago, still open
    let reported = |target: Uuid| {
        let pool = pool.clone();
        async move {
            sqlx::query(
                "INSERT INTO report.reports (id, reporter_id, target_type, target_id, target_author_id, reason, created_at)
                 VALUES (gen_random_uuid(), $1, 'COMMUNITY_POST', $2, $3, 'SPAM', now() - interval '3 hours')",
            )
            .bind(boss)
            .bind(target.to_string())
            .bind(ana)
            .execute(&pool)
            .await
            .unwrap();
        }
    };
    reported(live).await;
    let mut tx = pool.begin().await.unwrap();
    assert_eq!(removals::post(&mut tx, mia, live, &why, now).await.unwrap(), removals::Removal::Done);
    tx.commit().await.unwrap();
    let count: i32 = sqlx::query_scalar("SELECT reply_count FROM community.posts WHERE id = $1")
        .bind(root)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);

    // #1762: removing it decided its reports, as a decision does: the reporter is told, nothing waits on it
    let (status, by): (String, Option<Uuid>) = sqlx::query_as(
        "SELECT status, decided_by FROM report.reports WHERE target_type = 'COMMUNITY_POST' AND target_id = $1",
    )
    .bind(live.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((status.as_str(), by), ("ACTIONED", Some(mia.user)));
    let told: Vec<String> = sqlx::query_scalar(
        "SELECT payload->'draft'->>'title' FROM outbox.messages WHERE kind = 'notify.requested'
           AND payload->'draft'->>'type' = 'REPORT_HANDLED' AND payload->'recipients' ? $1 ORDER BY id",
    )
    .bind(boss.to_string())
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(told.last().map(String::as_str), Some("We took action on your report"));
    // a report left open on a post removed before (as before #1762): the escalation passes it over, once
    let hidden = post(ana, "removed earlier").await;
    sqlx::query("UPDATE community.posts SET hidden_at = now(), hidden_by = $2 WHERE id = $1")
        .bind(hidden)
        .bind(mia.user)
        .execute(&pool)
        .await
        .unwrap();
    reported(hidden).await;
    moderation::reports::escalation::escalate_due(&pool, OffsetDateTime::now_utc()).await.unwrap();
    let waiting: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE payload->'draft'->>'type' = 'REPORT_WAITING'
           AND (payload->'draft'->>'dedupKey' LIKE '%' || $1 || '%' OR payload->'draft'->>'dedupKey' LIKE '%' || $2 || '%')",
    )
    .bind(live.to_string())
    .bind(hidden.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(waiting, 0, "nothing removed is put before the admins");
    let marked: bool = sqlx::query_scalar(
        "SELECT escalated_at IS NOT NULL FROM report.reports WHERE target_type = 'COMMUNITY_POST' AND target_id = $1",
    )
    .bind(hidden.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(marked, "marked, so it isn't picked again");
}

async fn scalar<T>(pool: &PgPool, sql: &'static str, id: Uuid) -> T
where
    T: for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + Send + Unpin,
{
    sqlx::query_scalar(sql).bind(id).fetch_one(pool).await.unwrap()
}

async fn restore(pool: &PgPool, by: Actor, id: Uuid, reason: Option<&str>, at: OffsetDateTime) -> Result<(), Error> {
    let mut tx = pool.begin().await.unwrap();
    let done = removals::restore_post(&mut tx, by, id, reason, at).await;
    if done.is_ok() {
        tx.commit().await.unwrap();
    }
    done
}

/// #1080 (MO-14): the remover's 10 s Undo takes the removal and its notice back; after it, only admins restore, with a
/// reason, within 90 days; the author hears it's back, the reply counts again, the audit log keeps both.
#[tokio::test]
#[allow(clippy::too_many_lines)] // one restore story in order: Undo, the refusals, an admin's restore
async fn the_remover_undoes_and_admins_restore_with_a_reason() {
    let Some(pool) = platform::testing::database().await else { return };
    let ana = identity::test_person(&pool, "rsana", None).await;
    let mia = Actor { user: identity::test_person(&pool, "rsmia", None).await, admin: false };
    let leo = Actor { user: identity::test_person(&pool, "rsleo", None).await, admin: false };
    let boss = Actor { user: identity::test_person(&pool, "rsboss", None).await, admin: true };
    for m in [mia.user, leo.user] {
        sqlx::query("INSERT INTO community.moderators (user_id, appointed_by, appointed_at) VALUES ($1, $1, now())")
            .bind(m)
            .execute(&pool)
            .await
            .unwrap();
    }
    let post = |body: &'static str| {
        let pool = pool.clone();
        async move {
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO community.posts (id, topic_id, author_id, body, created_at)
                 SELECT $1, id, $2, $3, now() FROM community.topics WHERE slug = 'general'",
            )
            .bind(id)
            .bind(ana)
            .bind(body)
            .execute(&pool)
            .await
            .unwrap();
            id
        }
    };
    let root = post("root").await;
    let reply = post("a reply").await;
    sqlx::query("UPDATE community.posts SET root_id = $1, reply_to_id = $1 WHERE id = $2")
        .bind(root)
        .bind(reply)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE community.posts SET reply_count = 1 WHERE id = $1").bind(root).execute(&pool).await.unwrap();
    let why = notify::removal::Why {
        reason: Some("Rule 1: Be respectful.".into()),
        note: Some("Repeated after a warning.".into()),
    };
    let remove = |at: OffsetDateTime| {
        let (pool, why) = (pool.clone(), why.clone());
        async move {
            let mut tx = pool.begin().await.unwrap();
            removals::post(&mut tx, mia, reply, &why, at).await.unwrap();
            tx.commit().await.unwrap();
        }
    };
    let count = "SELECT reply_count FROM community.posts WHERE id = $1";
    let requests = |kind: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, serde_json::Value>(
                "SELECT payload->'draft' FROM outbox.messages WHERE kind = 'notify.requested'
                 AND payload->'draft'->>'type' = $1 AND payload->'draft'->'data'->>'contentId' = $2 ORDER BY id",
            )
            .bind(kind)
            .bind(reply.to_string())
            .fetch_all(&pool)
            .await
            .unwrap()
        }
    };
    let now = OffsetDateTime::now_utc();

    remove(now).await;
    let kept: (Option<String>, Option<String>) =
        sqlx::query_as("SELECT hidden_reason, hidden_note FROM community.posts WHERE id = $1")
            .bind(reply)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(kept, (Some("Rule 1: Be respectful.".into()), Some("Repeated after a warning.".into())));
    assert_eq!(scalar::<i32>(&pool, count, root).await, 0);
    assert_eq!(requests("COMMUNITY_CONTENT_REMOVED").await.len(), 1);

    // the remover's Undo, 5 s on: no reason, the notice not delivered yet is taken back, nothing new is said
    restore(&pool, mia, reply, None, now + time::Duration::seconds(5)).await.unwrap();
    assert_eq!(
        scalar::<Option<OffsetDateTime>>(&pool, "SELECT hidden_at FROM community.posts WHERE id = $1", reply).await,
        None
    );
    assert_eq!(scalar::<i32>(&pool, count, root).await, 1);
    assert!(requests("COMMUNITY_CONTENT_REMOVED").await.is_empty(), "the removal notice is taken back");
    assert!(requests("COMMUNITY_CONTENT_RESTORED").await.is_empty(), "an Undo says nothing new");
    assert_eq!(refused(restore(&pool, boss, reply, Some("x"), now).await), Refusal::NotRemoved);

    // removed again; past the Undo, a moderator can't, an admin can with a reason, within 90 days
    let later = now + time::Duration::minutes(1);
    remove(later).await;
    let after = later + time::Duration::seconds(11);
    assert_eq!(refused(restore(&pool, mia, reply, None, after).await), Refusal::NotAnAdmin);
    assert_eq!(refused(restore(&pool, leo, reply, Some("mistake"), later).await), Refusal::NotAnAdmin);
    assert_eq!(refused(restore(&pool, boss, reply, Some("  "), after).await), Refusal::ReasonRequired);
    assert_eq!(refused(restore(&pool, boss, reply, Some(&"r".repeat(501)), after).await), Refusal::ReasonTooLong);
    let expired = later + time::Duration::days(90) + time::Duration::seconds(1);
    assert_eq!(refused(restore(&pool, boss, reply, Some("mistake"), expired).await), Refusal::RestoreExpired);
    restore(&pool, boss, reply, Some("Removed by mistake"), after).await.unwrap();
    assert_eq!(
        scalar::<Option<String>>(&pool, "SELECT hidden_reason FROM community.posts WHERE id = $1", reply).await,
        None
    );
    assert_eq!(scalar::<i32>(&pool, count, root).await, 1);
    let told = requests("COMMUNITY_CONTENT_RESTORED").await;
    assert_eq!(told.len(), 1);
    assert_eq!(told[0]["title"], "Your Community post in General is back");
    assert_eq!(told[0]["body"], "A moderator restored it.");
    assert_eq!(told[0]["link"], format!("/community/posts/{root}"));
    let audits: Vec<serde_json::Value> = sqlx::query_scalar(
        "SELECT details FROM audit.entries WHERE action = 'COMMUNITY_POST_RESTORED' AND target_id = $1 ORDER BY at",
    )
    .bind(reply.to_string())
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        audits,
        vec![
            serde_json::json!({"authorId": ana, "undo": true}),
            serde_json::json!({"authorId": ana, "reason": "Removed by mistake"}),
        ]
    );

    // the code review on #1080: an Undo of a removal its author may have seen (its email sent) keeps that notice and
    // says it's back instead; each removal has its own notice
    let third = after + time::Duration::minutes(1);
    remove(third).await;
    let key = format!("COMMUNITY_CONTENT_REMOVED:POST:{reply}:{}", third.unix_timestamp());
    sqlx::query("UPDATE outbox.messages SET delivered_at = now() WHERE payload->'draft'->>'dedupKey' = $1")
        .bind(&key)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO notification.notifications (id, recipient_id, type, title, dedup_key, in_app, email_requested,
                                                 email_sent_at, created_at)
         VALUES (gen_random_uuid(), $1, 'COMMUNITY_CONTENT_REMOVED', 'removed', $2, true, true, now(), now())",
    )
    .bind(ana)
    .bind(&key)
    .execute(&pool)
    .await
    .unwrap();
    restore(&pool, mia, reply, None, third + time::Duration::seconds(3)).await.unwrap();
    let kept: i64 = sqlx::query_scalar("SELECT count(*) FROM notification.notifications WHERE dedup_key = $1")
        .bind(&key)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(kept, 1, "seen, so kept");
    assert_eq!(requests("COMMUNITY_CONTENT_RESTORED").await.len(), 2, "and told it's back");

    // what its author deleted isn't put back
    sqlx::query("UPDATE community.posts SET deleted_at = now() WHERE id = $1")
        .bind(reply)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(refused(restore(&pool, boss, reply, Some("x"), after).await), Refusal::NotRemoved);
}

/// #1772 (notifications-cold.md): a removal closes the post's reports, but its reporters hear of it only after the Undo
/// window; the remover's Undo reopens exactly those reports as they were, sends them nothing, and says the moderators'
/// notice again; an admin's later restore keeps them decided.
#[tokio::test]
#[allow(clippy::too_many_lines)] // one story in order: remove, Undo, remove again, an admin's restore
async fn an_undo_reopens_the_reports_a_removal_closed_and_nobody_was_told() {
    let Some(pool) = platform::testing::database().await else { return };
    let ana = identity::test_person(&pool, "unana", None).await;
    let mia = Actor { user: identity::test_person(&pool, "unmia", None).await, admin: false };
    let rui = identity::test_person(&pool, "unrui", None).await;
    let eva = identity::test_person(&pool, "uneva", None).await;
    let boss = Actor { user: identity::test_person(&pool, "unboss", None).await, admin: true };
    sqlx::query("INSERT INTO community.moderators (user_id, appointed_by, appointed_at) VALUES ($1, $1, now())")
        .bind(mia.user)
        .execute(&pool)
        .await
        .unwrap();
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO community.posts (id, topic_id, author_id, body, created_at)
         SELECT $1, id, $2, 'buy now', now() FROM community.topics WHERE slug = 'general'",
    )
    .bind(id)
    .bind(ana)
    .execute(&pool)
    .await
    .unwrap();
    let mut reports = Vec::new();
    for (reporter, hours) in [(rui, 3), (eva, 1)] {
        let report: Uuid = sqlx::query_scalar(
            "INSERT INTO report.reports (id, reporter_id, target_type, target_id, target_author_id, reason, created_at)
             VALUES (gen_random_uuid(), $1, 'COMMUNITY_POST', $2, $3, 'SPAM', now() - make_interval(hours => $4))
             RETURNING id",
        )
        .bind(reporter)
        .bind(id.to_string())
        .bind(ana)
        .bind(hours)
        .fetch_one(&pool)
        .await
        .unwrap();
        reports.push(report);
    }
    let state = || {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (String, Option<Uuid>, OffsetDateTime)>(
                "SELECT status, decided_by, created_at FROM report.reports
                 WHERE target_type = 'COMMUNITY_POST' AND target_id = $1 ORDER BY created_at",
            )
            .bind(id.to_string())
            .fetch_all(&pool)
            .await
            .unwrap()
        }
    };
    let before = state().await;
    let keys: Vec<String> = reports.iter().map(|r| format!("REPORT_HANDLED:{r}")).collect();
    let handled = |pool: PgPool, keys: Vec<String>| async move {
        sqlx::query_as::<_, (String, OffsetDateTime)>(
            "SELECT payload->'draft'->>'dedupKey', available_at FROM outbox.messages
             WHERE kind = 'notify.requested' AND payload->'draft'->>'type' = 'REPORT_HANDLED'
               AND payload->'draft'->>'dedupKey' = ANY($1) ORDER BY 1",
        )
        .bind(keys)
        .fetch_all(&pool)
        .await
        .unwrap()
    };
    let received = format!("REPORT_RECEIVED:COMMUNITY_POST:{id}:{}", reports[0]);
    let settled = |pool: PgPool, key: String| async move {
        sqlx::query_scalar::<_, bool>("SELECT EXISTS (SELECT 1 FROM notification.settled_keys WHERE dedup_key = $1)")
            .bind(key)
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    let rewrites = |pool: PgPool, key: String| async move {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM outbox.messages WHERE kind = 'notify.rewrite' AND payload->'draft'->>'dedupKey' = $1",
        )
        .bind(key)
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    let why = notify::removal::Why::default();
    let now = OffsetDateTime::now_utc().replace_nanosecond(0).unwrap(); // as stored

    // removed: decided at once, the reporters' notices wait for the Undo window (10 s) and 30 s more
    let mut tx = pool.begin().await.unwrap();
    removals::post(&mut tx, mia, id, &why, now).await.unwrap();
    tx.commit().await.unwrap();
    assert!(state().await.iter().all(|(s, by, _)| s == "ACTIONED" && *by == Some(mia.user)));
    let waiting = handled(pool.clone(), keys.clone()).await;
    assert_eq!(waiting.len(), 2, "one per reporter");
    assert!(waiting.iter().all(|(_, due)| *due == now + time::Duration::seconds(40)), "{waiting:?}");
    assert!(settled(pool.clone(), received.clone()).await, "the moderators' notice reads it's dealt with");
    let said = rewrites(pool.clone(), received.clone()).await;

    // the remover's Undo within the window: the reports are as they were, and nobody hears a thing
    restore(&pool, mia, id, None, now + time::Duration::seconds(5)).await.unwrap();
    assert_eq!(state().await, before, "open again, the same times");
    assert!(handled(pool.clone(), keys.clone()).await.is_empty(), "the waiting notices never go");
    assert!(!settled(pool.clone(), received.clone()).await, "the round speaks again");
    assert_eq!(rewrites(pool.clone(), received.clone()).await, said + 1, "its count is said again, in the same round");

    // removed again, then an admin's restore with a reason after the window: the reports stay decided
    let later = now + time::Duration::seconds(30);
    let mut tx = pool.begin().await.unwrap();
    removals::post(&mut tx, mia, id, &why, later).await.unwrap();
    tx.commit().await.unwrap();
    restore(&pool, boss, id, Some("a mistake"), later + time::Duration::minutes(1)).await.unwrap();
    assert!(state().await.iter().all(|(s, _, _)| s == "ACTIONED"), "an admin's restore keeps them decided");
    assert_eq!(handled(pool.clone(), keys).await.len(), 2, "this time they're told, once the window is over");
}

/// #1773: Ana's Community things, reported by Rui; Mia moderates, Boss is an admin.
struct Removals {
    pool: PgPool,
    ana: Uuid,
    rui: Uuid,
    mia: Uuid,
    boss: Uuid,
}

impl Removals {
    async fn new(tag: &str) -> Option<Self> {
        let pool = platform::testing::database().await?;
        let ana = identity::test_person(&pool, &format!("{tag}ana"), None).await;
        let rui = identity::test_person(&pool, &format!("{tag}rui"), None).await;
        let mia = identity::test_person(&pool, &format!("{tag}mia"), None).await;
        let boss = identity::test_person(&pool, &format!("{tag}boss"), None).await;
        sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
            .bind(boss)
            .execute(&pool)
            .await
            .unwrap();
        Some(Self { pool, ana, rui, mia, boss })
    }

    async fn message(&self, body: &str, hours: i32) -> i64 {
        sqlx::query_scalar::<_, i64>(
            "INSERT INTO community.room_messages (topic_id, author_id, body, created_at)
             SELECT id, $1, $2, now() - make_interval(hours => $3) FROM community.topics WHERE slug = 'general'
             RETURNING id",
        )
        .bind(self.ana)
        .bind(body)
        .bind(hours)
        .fetch_one(&self.pool)
        .await
        .unwrap()
    }

    async fn post(&self, hours: i32) -> Uuid {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO community.posts (id, topic_id, author_id, body, created_at)
             SELECT $1, id, $2, 'a post', now() - make_interval(hours => $3) FROM community.topics WHERE slug = 'general'",
        )
        .bind(id)
        .bind(self.ana)
        .bind(hours)
        .execute(&self.pool)
        .await
        .unwrap();
        id
    }

    async fn report(&self, kind: &str, id: String) {
        sqlx::query(
            "INSERT INTO report.reports (id, reporter_id, target_type, target_id, target_author_id, reason, created_at)
             VALUES (gen_random_uuid(), $1, $2, $3, $4, 'SPAM', now())",
        )
        .bind(self.rui)
        .bind(kind)
        .bind(id)
        .bind(self.ana)
        .execute(&self.pool)
        .await
        .unwrap();
    }

    async fn status(&self, kind: &str, id: String) -> (String, Option<Uuid>) {
        sqlx::query_as::<_, (String, Option<Uuid>)>(
            "SELECT status, decided_by FROM report.reports WHERE target_type = $1 AND target_id = $2",
        )
        .bind(kind)
        .bind(id)
        .fetch_one(&self.pool)
        .await
        .unwrap()
    }

    /// A post's id is a uuid, a room message's a number: one of the two answers.
    async fn hidden_by(&self, id: String) -> Option<Uuid> {
        sqlx::query_scalar::<_, Option<Uuid>>(
            "SELECT hidden_by FROM community.posts WHERE id::text = $1
             UNION ALL SELECT hidden_by FROM community.room_messages WHERE id::text = $1",
        )
        .bind(id)
        .fetch_one(&self.pool)
        .await
        .unwrap()
    }

    /// As Java's `ModerationService` writes it (Jackson: an ISO instant).
    fn removed_by_java(&self, id: i64, what: &str) -> removals::ContentRemoved {
        serde_json::from_value(serde_json::json!({
            "targetType": "ROOM_MESSAGE", "targetId": id.to_string(), "by": self.mia,
            "at": "2026-12-16T01:02:03.456789Z", "what": what,
        }))
        .unwrap()
    }
}

/// #1773: Java's removals reach the reports through the outbox. A room message a moderator removed (REMOVED), or went
/// to remove after its author deleted it (HANDLED, #1531), has its open reports decided by them, each reporter told
/// once; its Undo opens them again, and a removal's row arriving after its Undo closes nothing. Idempotent (retries).
#[tokio::test]
async fn javas_removals_decide_the_reports_in_rust() {
    let Some(w) = Removals::new("jr").await else { return };
    let (pool, rui, mia) = (&w.pool, w.rui, w.mia);
    let removed = w.message("rude", 0).await;
    sqlx::query("UPDATE community.room_messages SET hidden_at = now(), hidden_by = $2 WHERE id = $1")
        .bind(removed)
        .bind(mia)
        .execute(pool)
        .await
        .unwrap();
    w.report("ROOM_MESSAGE", removed.to_string()).await;
    removals::content_removed(pool, w.removed_by_java(removed, "REMOVED")).await.unwrap();
    removals::content_removed(pool, w.removed_by_java(removed, "REMOVED")).await.unwrap(); // a retry: nothing more
    assert_eq!(w.status("ROOM_MESSAGE", removed.to_string()).await, ("ACTIONED".to_owned(), Some(mia)));
    // its Undo (#1772 for room messages): the reports open again, the reporter's waiting notice never goes
    let hidden_at: OffsetDateTime = sqlx::query_scalar("SELECT hidden_at FROM community.room_messages WHERE id = $1")
        .bind(removed)
        .fetch_one(pool)
        .await
        .unwrap();
    sqlx::query("UPDATE community.room_messages SET hidden_at = NULL, hidden_by = NULL WHERE id = $1")
        .bind(removed)
        .execute(pool)
        .await
        .unwrap();
    let restored = removals::ContentRestored {
        target_type: "ROOM_MESSAGE".into(),
        target_id: removed.to_string(),
        by: mia,
        removed_at: hidden_at,
        at: hidden_at + time::Duration::seconds(5),
    };
    removals::content_restored(pool, restored.clone()).await.unwrap();
    removals::content_restored(pool, restored).await.unwrap(); // a retry: nothing more
    assert_eq!(w.status("ROOM_MESSAGE", removed.to_string()).await, ("OPEN".to_owned(), None));
    // out of order: the removal's row after its Undo finds the message back and closes nothing
    removals::content_removed(pool, w.removed_by_java(removed, "REMOVED")).await.unwrap();
    assert_eq!(w.status("ROOM_MESSAGE", removed.to_string()).await, ("OPEN".to_owned(), None));
    sqlx::query("UPDATE report.reports SET status = 'DISMISSED' WHERE target_type = 'ROOM_MESSAGE' AND target_id = $1")
        .bind(removed.to_string())
        .execute(pool)
        .await
        .unwrap(); // out of the way of the count below
    let deleted = w.message("gone", 0).await;
    sqlx::query("UPDATE community.room_messages SET deleted_at = now() WHERE id = $1")
        .bind(deleted)
        .execute(pool)
        .await
        .unwrap();
    w.report("ROOM_MESSAGE", deleted.to_string()).await;
    removals::content_removed(pool, w.removed_by_java(deleted, "HANDLED")).await.unwrap();
    assert_eq!(w.status("ROOM_MESSAGE", deleted.to_string()).await, ("ACTIONED".to_owned(), Some(mia)));
    let told: Vec<String> = sqlx::query_scalar(
        "SELECT payload->'draft'->>'title' FROM outbox.messages WHERE kind = 'notify.requested'
           AND payload->'draft'->>'type' = 'REPORT_HANDLED' AND payload->'recipients' ? $1 ORDER BY id",
    )
    .bind(rui.to_string())
    .fetch_all(pool)
    .await
    .unwrap();
    // the undone removal's notice was withdrawn; the deleted one's is there
    assert_eq!(told, ["We took action on your report"], "told once, and not about what was undone");
}

/// #1773: a disabled account's Community posts and room messages since the chosen time are removed by the admin with
/// their reports; older ones, and everything when no time was asked, are left alone. Idempotent (retries).
#[tokio::test]
async fn a_disabled_accounts_removals_decide_their_reports() {
    let Some(w) = Removals::new("jd").await else { return };
    let (pool, ana, boss) = (&w.pool, w.ana, w.boss);
    let now = OffsetDateTime::now_utc().replace_nanosecond(0).unwrap();
    let old = w.post(48).await;
    let recent = w.post(1).await;
    let spam = w.message("spam", 1).await;
    w.report("COMMUNITY_POST", old.to_string()).await;
    w.report("COMMUNITY_POST", recent.to_string()).await;
    w.report("ROOM_MESSAGE", spam.to_string()).await;
    removals::account_disabled(pool, ana, w.mia, now, None).await.unwrap(); // not asked: nothing
    assert_eq!(w.status("COMMUNITY_POST", recent.to_string()).await, ("OPEN".to_owned(), None));
    for _ in 0..2 {
        removals::account_disabled(pool, ana, boss, now, Some(now - time::Duration::days(1))).await.unwrap();
    }
    assert_eq!(w.hidden_by(recent.to_string()).await, Some(boss));
    assert_eq!(w.hidden_by(spam.to_string()).await, Some(boss));
    assert_eq!(w.hidden_by(old.to_string()).await, None, "older than asked");
    assert_eq!(w.status("COMMUNITY_POST", recent.to_string()).await, ("ACTIONED".to_owned(), Some(boss)));
    assert_eq!(w.status("ROOM_MESSAGE", spam.to_string()).await, ("ACTIONED".to_owned(), Some(boss)));
    assert_eq!(w.status("COMMUNITY_POST", old.to_string()).await, ("OPEN".to_owned(), None));
}
