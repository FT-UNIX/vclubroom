//! Reports against a real database (Java's `ReportIntegrationTests`, the parts below the web layer). Skipped without
//! `TEST_DATABASE_URL`. The database is shared, so the queues are read for this test's own reports only.

use clubs::Actor;
use moderation::reports::{self, Error, Files, New, Refusal};
use platform::db::PgPool;
use platform::storage::PublicFiles;
use serde_json::Value;
use time::OffsetDateTime;
use uuid::Uuid;

struct World {
    pool: PgPool,
    files: PublicFiles,
    club: Uuid,
    channel: Uuid,
    owner: Uuid,
    ana: Uuid,
    bob: Uuid,
    admin: Uuid,
}

impl World {
    fn files(&self) -> Files<'_> {
        Files { public: &self.files, objects: None }
    }
}

fn member(user: Uuid) -> Actor {
    Actor { user, admin: false }
}

async fn world(tag: &str) -> Option<World> {
    let pool = platform::testing::database().await?;
    let owner = identity::test_person(&pool, &format!("{tag}own"), None).await;
    let ana = identity::test_person(&pool, &format!("{tag}ana"), None).await;
    let bob = identity::test_person(&pool, &format!("{tag}bob"), None).await;
    let admin = identity::test_person(&pool, &format!("{tag}adm"), None).await;
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(admin)
        .execute(&pool)
        .await
        .unwrap();
    let club = clubs::testing::club(&pool, owner, &[ana, bob]).await;
    let space = clubs::testing::space(&pool, club, "CLUB_MEMBERS", &[]).await;
    let channel = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO space.channels (id, space_id, type, name, slug, created_at) VALUES ($1, $2, 'FORUM', 'Forum', 'forum', now())",
    )
    .bind(channel)
    .bind(space)
    .execute(&pool)
    .await
    .unwrap();
    Some(World { pool, files: PublicFiles::new("https://club.invalid/"), club, channel, owner, ana, bob, admin })
}

async fn post(w: &World, author: Uuid, title: &str, body: &str) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO forum.posts (id, channel_id, space_id, club_id, author_id, era, title, body, status, created_at,
                                  last_activity_at)
         SELECT $1, $2, c.space_id, $3, $4, 1, $5, $6, 'PUBLISHED', now(), now() FROM space.channels c WHERE c.id = $2",
    )
    .bind(id)
    .bind(w.channel)
    .bind(w.club)
    .bind(author)
    .bind(title)
    .bind(body)
    .execute(&w.pool)
    .await
    .unwrap();
    id
}

fn new(kind: &str, id: &str, reason: &str) -> New {
    New { target_type: Some(kind.into()), target_id: Some(id.into()), reason: Some(reason.into()), details: None }
}

async fn file(w: &World, by: Actor, new: &New) -> Result<Uuid, Error> {
    let mut tx = w.pool.begin().await.unwrap();
    let filed = reports::file(&mut tx, by, new, OffsetDateTime::now_utc()).await;
    if filed.is_ok() {
        tx.commit().await.unwrap();
    }
    filed
}

fn refused<T: std::fmt::Debug>(r: Result<T, Error>) -> Refusal {
    match r {
        Err(Error::Refused(r)) => r,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// The notices asked under this dedup key: each request's draft and recipients.
async fn notices(pool: &PgPool, key: &str) -> Vec<Value> {
    sqlx::query_scalar::<_, Value>(
        "SELECT payload FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'draft'->>'dedupKey' = $1",
    )
    .bind(key)
    .fetch_all(pool)
    .await
    .unwrap()
}

fn recipients(notice: &Value) -> Vec<Uuid> {
    notice["recipients"].as_array().unwrap().iter().map(|r| r.as_str().unwrap().parse().unwrap()).collect()
}

async fn decide(w: &World, by: Actor, report: Uuid, outcome: &str) -> Result<(), Error> {
    let mut tx = w.pool.begin().await.unwrap();
    let decided = reports::decide(&mut tx, by, report, outcome, OffsetDateTime::now_utc()).await;
    if decided.is_ok() {
        tx.commit().await.unwrap();
    }
    decided
}

#[tokio::test]
async fn a_post_report_reaches_the_clubs_moderators_with_a_copy_of_the_post() {
    let Some(w) = world("rpost").await else { return };
    let post = post(&w, w.ana, "Kit list", "Bring\n\nsolder").await;
    let id = post.to_string();

    assert_eq!(refused(file(&w, member(w.bob), &new("PAGE", &id, "SPAM")).await), Refusal::TargetInvalid);
    assert_eq!(refused(file(&w, member(w.bob), &new("POST", &id, "RUDE")).await), Refusal::ReasonInvalid);
    assert_eq!(refused(file(&w, member(w.bob), &new("POST", "not-a-uuid", "SPAM")).await), Refusal::TargetNotFound);
    assert_eq!(refused(file(&w, member(w.ana), &new("POST", &id, "SPAM")).await), Refusal::CannotReportYourself);
    let outsider = identity::test_person(&w.pool, "rpostout", None).await;
    assert_eq!(
        refused(file(&w, member(outsider), &new("POST", &id, "SPAM")).await),
        Refusal::TargetNotFound,
        "what you can't read, you can't report"
    );

    let mut with_details = new("POST", &id, "SPAM");
    with_details.details = Some("  ads  ".into());
    let report = file(&w, member(w.bob), &with_details).await.unwrap();
    assert_eq!(refused(file(&w, member(w.bob), &new("POST", &id, "OTHER")).await), Refusal::AlreadyReported);

    let told = notices(&w.pool, &format!("REPORT_RECEIVED:{report}")).await;
    assert_eq!(told.len(), 1);
    assert_eq!(told[0]["draft"]["title"], "New report in Space Club".replace("Space Club", &club_name(&w).await));
    assert_eq!(told[0]["draft"]["type"], "REPORT_RECEIVED");
    assert_eq!(recipients(&told[0]), [w.owner], "the moderators, never the reported person");

    let mut conn = w.pool.acquire().await.unwrap();
    assert_eq!(
        refused(reports::club_queue(&mut conn, w.files(), member(w.bob), w.club).await),
        Refusal::ClubQueueDenied
    );
    let queue = reports::club_queue(&mut conn, w.files(), member(w.owner), w.club).await.unwrap();
    let view = queue.iter().find(|v| v.id == report).expect("in the club's queue");
    assert_eq!(view.excerpt.as_deref(), Some("Kit list — Bring solder"));
    assert_eq!(view.link.as_deref(), Some(format!("/posts/{post}").as_str()));
    assert_eq!(view.details.as_deref(), Some("ads"));
    assert_eq!(view.target_author.as_ref().map(|a| a.id), Some(w.ana));
    let copy = view.snapshot.as_ref().expect("a copy");
    assert_eq!((copy.text.as_deref(), copy.changed), (Some("Kit list\n\nBring\n\nsolder"), None));

    // #365 (F365-1): removed by a moderator
    sqlx::query("UPDATE forum.posts SET status = 'DELETED', deleted_by = $2, deleted_at = now() WHERE id = $1")
        .bind(post)
        .bind(w.owner)
        .execute(&w.pool)
        .await
        .unwrap();
    let queue = reports::club_queue(&mut conn, w.files(), member(w.owner), w.club).await.unwrap();
    let view = queue.iter().find(|v| v.id == report).unwrap();
    assert_eq!((view.excerpt.as_deref(), view.deleted), (None, true));
    assert_eq!(view.snapshot.as_ref().unwrap().changed, Some("REMOVED"));
    drop(conn);

    assert_eq!(refused(decide(&w, member(w.bob), report, "DISMISSED").await), Refusal::PermissionDenied);
    assert_eq!(refused(decide(&w, member(w.owner), report, "LATER").await), Refusal::OutcomeInvalid);
    decide(&w, member(w.owner), report, "ACTIONED").await.unwrap();
    assert_eq!(refused(decide(&w, member(w.owner), report, "DISMISSED").await), Refusal::AlreadyHandled);
    let told = notices(&w.pool, &format!("REPORT_HANDLED:{report}")).await;
    assert_eq!((told.len(), recipients(&told[0])), (1, vec![w.bob]));
    assert_eq!(told[0]["draft"]["title"], "Your report was handled");
}

async fn club_name(w: &World) -> String {
    sqlx::query_scalar("SELECT name FROM club.clubs WHERE id = $1").bind(w.club).fetch_one(&w.pool).await.unwrap()
}

#[tokio::test]
async fn moderators_send_a_report_on_to_the_admins_once() {
    let Some(w) = world("rsend").await else { return };
    let post = post(&w, w.ana, "Hi", "there").await;
    let report = file(&w, member(w.bob), &new("POST", &post.to_string(), "HARASSMENT")).await.unwrap();

    let send = |by: Actor| {
        let pool = w.pool.clone();
        async move {
            let mut tx = pool.begin().await.unwrap();
            let sent = reports::send_to_admins(&mut tx, by, report, OffsetDateTime::now_utc()).await;
            if sent.is_ok() {
                tx.commit().await.unwrap();
            }
            sent
        }
    };
    assert_eq!(refused(send(member(w.bob)).await), Refusal::PermissionDenied);
    send(member(w.owner)).await.unwrap();
    assert_eq!(refused(send(member(w.owner)).await), Refusal::AlreadySent);

    let told = notices(&w.pool, &format!("REPORT_SENT_TO_ADMINS:{report}")).await;
    assert_eq!(told.len(), 1);
    assert_eq!(told[0]["draft"]["title"], format!("Report from {} needs an admin", club_name(&w).await));
    assert_eq!(told[0]["draft"]["body"], "A moderator sent it to admins.");
    assert!(recipients(&told[0]).contains(&w.admin));

    let mut conn = w.pool.acquire().await.unwrap();
    let page = reports::admin_club_queue(&mut conn, w.files(), w.admin, 0, 100).await.unwrap();
    let item = page.items.iter().find(|i| i.report_ids.contains(&report)).expect("in the admins' club queue");
    assert!(item.report.sent_to_admins);
    assert_eq!(item.reporters, 1);
    drop(conn);
    // admins decide club reports too
    decide(&w, Actor { user: w.admin, admin: true }, report, "DISMISSED").await.unwrap();
}

/// #1482: an admin's own reported post is for the other admins, never their own queue, as in every other queue.
#[tokio::test]
async fn an_admins_own_reported_post_is_left_out_of_their_queue() {
    let Some(w) = world("rown").await else { return };
    let writer = identity::test_person(&w.pool, "rownwes", None).await;
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(writer)
        .execute(&w.pool)
        .await
        .unwrap();
    let mine = post(&w, writer, "Mine", "hm").await;
    file(&w, member(w.owner), &new("POST", &mine.to_string(), "SPAM")).await.unwrap();
    let mut conn = w.pool.acquire().await.unwrap();
    let theirs = reports::admin_club_queue(&mut conn, w.files(), writer, 0, 100).await.unwrap();
    assert!(theirs.items.iter().all(|i| i.report.target_id != mine.to_string()), "not in the writer's own queue");
    let others = reports::admin_club_queue(&mut conn, w.files(), w.admin, 0, 100).await.unwrap();
    assert_eq!(others.items.iter().filter(|i| i.report.target_id == mine.to_string()).count(), 1);
    assert_eq!(others.total_elements, theirs.total_elements + 1, "the count leaves it out too");
}

#[tokio::test]
async fn people_and_their_pictures_go_to_the_admins() {
    let Some(w) = world("rpic").await else { return };
    let admin = Actor { user: w.admin, admin: true };
    let ana = w.ana.to_string();
    assert_eq!(
        refused(file(&w, member(w.bob), &new("PROFILE_PICTURE", &ana, "INAPPROPRIATE")).await),
        Refusal::NoPicture
    );
    sqlx::query("UPDATE identity.users SET ft_avatar_url = 'https://42.invalid/a.jpg', avatar_url = 'https://42.invalid/a.jpg' WHERE id = $1")
        .bind(w.ana)
        .execute(&w.pool)
        .await
        .unwrap();
    let report = file(&w, member(w.bob), &new("PROFILE_PICTURE", &ana, "INAPPROPRIATE")).await.unwrap();
    let other = file(&w, member(w.owner), &new("PROFILE_PICTURE", &ana, "OTHER")).await.unwrap();
    let person = file(&w, member(w.bob), &new("USER", &ana, "SPAM")).await.unwrap();
    let told = notices(&w.pool, &format!("REPORT_RECEIVED:{person}")).await;
    assert_eq!(told[0]["draft"]["title"], "New report about a person");
    assert!(recipients(&told[0]).contains(&w.admin) && !recipients(&told[0]).contains(&w.ana));

    let mut conn = w.pool.acquire().await.unwrap();
    let queue = reports::admin_queue(&mut conn, w.files(), admin).await.unwrap();
    let view = queue.iter().find(|v| v.id == report).expect("in the admins' queue");
    assert_eq!(view.picture_url.as_deref(), Some("https://42.invalid/a.jpg"));
    let login: String = sqlx::query_scalar("SELECT login FROM identity.users WHERE id = $1")
        .bind(w.ana)
        .fetch_one(&w.pool)
        .await
        .unwrap();
    assert_eq!(view.link.as_deref(), Some(format!("/u/{login}").as_str()));
    drop(conn);

    let remove = |reason: Option<&'static str>, by: Actor| {
        let pool = w.pool.clone();
        async move {
            let mut tx = pool.begin().await.unwrap();
            let removed =
                reports::remove_picture(&mut tx, by, report, reason, "https://club.invalid", OffsetDateTime::now_utc())
                    .await;
            if removed.is_ok() {
                tx.commit().await.unwrap();
            }
            removed
        }
    };
    assert_eq!(refused(remove(Some("x"), member(w.owner)).await), Refusal::OnlyAdminsRemovePictures);
    assert_eq!(refused(remove(Some("  "), admin).await), Refusal::ReasonRequired);
    assert_eq!(remove(Some(" nudity "), admin).await.unwrap(), None, "a 42 picture has no file of ours");

    let (avatar, source, removed): (Option<String>, Option<String>, Option<String>) =
        sqlx::query_as("SELECT avatar_url, avatar_source, ft_avatar_removed_url FROM identity.users WHERE id = $1")
            .bind(w.ana)
            .fetch_one(&w.pool)
            .await
            .unwrap();
    assert_eq!(
        (avatar, source.as_deref(), removed.as_deref()),
        (None, Some("INITIALS"), Some("https://42.invalid/a.jpg"))
    );
    let statuses: Vec<String> = sqlx::query_scalar("SELECT status FROM report.reports WHERE id = ANY($1) ORDER BY id")
        .bind([report, other])
        .fetch_all(&w.pool)
        .await
        .unwrap();
    assert_eq!(statuses, ["ACTIONED", "ACTIONED"], "every open report of that picture");
    assert_eq!(notices(&w.pool, &format!("REPORT_HANDLED:{other}")).await.len(), 1);
    let picture: Vec<Value> = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE kind = 'notify.requested'
           AND payload->'draft'->>'type' = 'PROFILE_PICTURE_REMOVED' AND payload->'recipients'->>0 = $1",
    )
    .bind(w.ana.to_string())
    .fetch_all(&w.pool)
    .await
    .unwrap();
    assert_eq!(picture.len(), 1);
    assert!(picture[0]["draft"]["body"].as_str().unwrap().contains("Community rules: https://club.invalid/rules\n\n"));
    let audit: (String, Value) = sqlx::query_as(
        "SELECT target_label, details FROM audit.entries WHERE action = 'PROFILE_PICTURE_REMOVED' AND target_id = $1",
    )
    .bind(ana)
    .fetch_one(&w.pool)
    .await
    .unwrap();
    assert_eq!((audit.0, audit.1["reason"].as_str()), (login, Some("nudity")));

    decide(&w, admin, person, "DISMISSED").await.unwrap();
    let logged: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit.entries WHERE action = 'REPORT_DISMISSED' AND target_id = $1 AND target_label = 'USER'",
    )
    .bind(person.to_string())
    .fetch_one(&w.pool)
    .await
    .unwrap();
    assert_eq!(logged, 1);
}
