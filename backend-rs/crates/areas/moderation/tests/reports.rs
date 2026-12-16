//! Reports against a real database (Java's `ReportIntegrationTests`, the parts below the web layer). Skipped without
//! `TEST_DATABASE_URL`. The database is shared, so the queues are read for this test's own reports only.

use clubs::Actor;
use moderation::reports::{self, Error, Files, New, Refusal, words};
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
    carl: Uuid,
    dan: Uuid,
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
    let carl = identity::test_person(&pool, &format!("{tag}carl"), None).await;
    let dan = identity::test_person(&pool, &format!("{tag}dan"), None).await;
    let admin = identity::test_person(&pool, &format!("{tag}adm"), None).await;
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(admin)
        .execute(&pool)
        .await
        .unwrap();
    let club = clubs::testing::club(&pool, owner, &[ana, bob, carl, dan]).await;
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
    Some(World {
        pool,
        files: PublicFiles::new("https://club.invalid/"),
        club,
        channel,
        owner,
        ana,
        bob,
        carl,
        dan,
        admin,
    })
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

/// The notices asked under this dedup key, oldest first: each request's draft and recipients (new or said again).
/// Staff notices' keys end in their round (`:<oldest open report>`); this takes every round's.
async fn notices(pool: &PgPool, key: &str) -> Vec<Value> {
    sqlx::query_scalar::<_, Value>(
        "SELECT payload FROM outbox.messages WHERE kind IN ('notify.requested', 'notify.rewrite', 'notify.rewrite-quietly')
           AND (payload->'draft'->>'dedupKey' = $1 OR payload->'draft'->>'dedupKey' LIKE $1 || ':%') ORDER BY id",
    )
    .bind(key)
    .fetch_all(pool)
    .await
    .unwrap()
}

/// A person as notices name them.
async fn name(pool: &PgPool, person: Uuid) -> String {
    words::who(identity::summaries(&mut *pool.acquire().await.unwrap(), &[person]).await.unwrap().get(&person))
}

fn late<T: std::fmt::Debug>(r: Result<T, Error>) -> (String, String) {
    match r {
        Err(Error::Late(p)) => (p.code, p.detail.unwrap_or_default()),
        other => panic!("expected a worded refusal, got {other:?}"),
    }
}

async fn slug(w: &World) -> String {
    sqlx::query_scalar("SELECT slug FROM club.clubs WHERE id = $1").bind(w.club).fetch_one(&w.pool).await.unwrap()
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

    // #1125: one notice per reported thing, opening the queue on this report (NM-3)
    let told = notices(&w.pool, &format!("REPORT_RECEIVED:POST:{post}")).await;
    assert_eq!(told.len(), 1);
    assert_eq!(told[0]["draft"]["title"], format!("New report in {}", club_name(&w).await));
    assert_eq!(told[0]["draft"]["type"], "REPORT_RECEIVED");
    assert_eq!(told[0]["draft"]["body"], format!("Spam · post by {} · “ads”", name(&w.pool, w.ana).await));
    assert_eq!(told[0]["draft"]["link"], format!("/c/{}/settings/reports?report={report}", slug(&w).await));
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
    // #1125 (AM-1): who got there first, never "Someone"
    assert_eq!(
        late(decide(&w, member(w.owner), report, "DISMISSED").await),
        ("REPORT_ALREADY_HANDLED".to_owned(), format!("{} already handled this.", name(&w.pool, w.owner).await))
    );
    let told = notices(&w.pool, &format!("REPORT_HANDLED:{report}")).await;
    assert_eq!((told.len(), recipients(&told[0])), (1, vec![w.bob]));
    assert_eq!(told[0]["draft"]["title"], "We took action on your report");
    assert_eq!(told[0]["draft"]["body"], format!("About a post in {}. Thanks for telling us.", club_name(&w).await));
    assert_eq!(told[0]["draft"]["link"], Value::Null, "B1330-1: the post was removed, so no link");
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
    assert_eq!(
        late(send(member(w.owner)).await),
        ("REPORT_ALREADY_SENT".to_owned(), format!("{} already sent this to admins.", name(&w.pool, w.owner).await))
    );

    let told = notices(&w.pool, &format!("REPORT_SENT_TO_ADMINS:POST:{post}")).await;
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
    // admins decide club reports too; the club's moderators never see an admin's name (AC-9)
    decide(&w, Actor { user: w.admin, admin: true }, report, "DISMISSED").await.unwrap();
    assert_eq!(
        late(decide(&w, member(w.owner), report, "ACTIONED").await).1,
        "A Clubroom admin already dismissed this."
    );
    let told = notices(&w.pool, &format!("REPORT_DISMISSED:{report}")).await;
    assert_eq!((told.len(), told[0]["draft"]["title"].as_str()), (1, Some("We looked at your report")));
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
    let told = notices(&w.pool, &format!("REPORT_RECEIVED:USER:{ana}")).await;
    assert_eq!(told[0]["draft"]["title"], "New report about a person");
    assert_eq!(told[0]["draft"]["link"], format!("/admin/reports?report={person}"));
    assert!(recipients(&told[0]).contains(&w.admin) && !recipients(&told[0]).contains(&w.ana));

    let mut conn = w.pool.acquire().await.unwrap();
    let queue = reports::admin_queue(&mut conn, w.files(), admin).await.unwrap();
    // grouped by thing (MOD-1): the row is the picture's newest report, with both in its group
    let view = queue
        .iter()
        .find(|v| v.group.as_ref().is_some_and(|g| g.report_ids.contains(&report) && g.report_ids.contains(&other)))
        .expect("in the admins' queue");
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
    let handled = notices(&w.pool, &format!("REPORT_HANDLED:{other}")).await;
    assert_eq!(handled[0]["draft"]["body"], "About a profile. Thanks for telling us.");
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

#[tokio::test]
async fn reports_of_one_thing_are_one_row_decided_together() {
    let Some(w) = world("rgroup").await else { return };
    let post = post(&w, w.ana, "Deals", "buy now").await;
    let id = post.to_string();
    let mut first = new("POST", &id, "HARASSMENT");
    first.details = Some("rude".into());
    let r1 = file(&w, member(w.bob), &first).await.unwrap();
    let mut second = new("POST", &id, "SPAM");
    second.details = Some("links".into());
    let r2 = file(&w, member(w.carl), &second).await.unwrap();
    let r3 = file(&w, member(w.dan), &new("POST", &id, "SPAM")).await.unwrap();

    // #1125: the moderators' one notice, said again as reports add up
    let told = notices(&w.pool, &format!("REPORT_RECEIVED:POST:{post}")).await;
    assert_eq!(told.len(), 3);
    assert!(told.iter().all(|t| t["draft"]["type"] == "REPORT_RECEIVED"));
    let club = club_name(&w).await;
    let last = &told[2]["draft"];
    assert_eq!(last["title"], format!("3 new reports in {club}"));
    assert_eq!(
        last["body"],
        format!("3 reports · Spam (2), Harassment (1) · post by {}", name(&w.pool, w.ana).await),
        "grouped, without notes"
    );
    assert_eq!(last["link"], format!("/c/{}/settings/reports?report={r3}", slug(&w).await));

    // #1333 (MOD-1): one row, the newest report, with every report of it
    let mut conn = w.pool.acquire().await.unwrap();
    let queue = reports::club_queue(&mut conn, w.files(), member(w.owner), w.club).await.unwrap();
    let rows: Vec<_> = queue.iter().filter(|v| v.target_id == id).collect();
    assert_eq!(rows.len(), 1, "one row per reported thing");
    assert_eq!(rows[0].id, r3);
    let group = rows[0].group.as_ref().expect("its group");
    assert_eq!(group.report_ids, [r3, r2, r1]);
    assert_eq!(group.reporters, 3);
    let reasons: Vec<(&str, usize)> = group.reasons.iter().map(|r| (r.reason.as_str(), r.count)).collect();
    assert_eq!(reasons, [("SPAM", 2), ("HARASSMENT", 1)]);
    assert_eq!(group.notes, ["links", "rude"], "newest first");
    drop(conn);

    // one decision closes them all, and each reporter hears of it, with a link to the post while they can read it
    // (B1330-1): Dan left the club, so not his
    let mut conn = w.pool.acquire().await.unwrap();
    let link = reports::targets::resolve(&mut conn, "POST", &id).await.unwrap().and_then(|t| t.link);
    drop(conn);
    assert!(link.is_some(), "a post has its own link");
    clubs::testing::leave(&w.pool, w.club, w.dan).await;
    decide(&w, member(w.owner), r1, "DISMISSED").await.unwrap();
    let statuses: Vec<String> = sqlx::query_scalar("SELECT status FROM report.reports WHERE id = ANY($1)")
        .bind([r1, r2, r3])
        .fetch_all(&w.pool)
        .await
        .unwrap();
    assert_eq!(statuses, ["DISMISSED"; 3]);
    for (report, reporter, sees) in [(r1, w.bob, true), (r2, w.carl, true), (r3, w.dan, false)] {
        let told = notices(&w.pool, &format!("REPORT_DISMISSED:{report}")).await;
        assert_eq!((told.len(), recipients(&told[0])), (1, vec![reporter]));
        let expected = if sees { link.clone().map_or(Value::Null, Value::from) } else { Value::Null };
        assert_eq!(told[0]["draft"]["link"], expected);
        assert_eq!(told[0]["draft"]["title"], "We looked at your report");
        assert_eq!(
            told[0]["draft"]["body"],
            format!(
                "About a post in {club}. We didn't find a rule broken. If it still bothers you, you can block the \
                 person from their profile."
            )
        );
    }
    assert_eq!(
        late(decide(&w, member(w.owner), r3, "ACTIONED").await).1,
        format!("{} already dismissed this.", name(&w.pool, w.owner).await)
    );

    // #1333 (MOD-3): reported again within 24 hours, closed on arrival; nobody is asked to look again
    let again = file(&w, member(w.owner), &new("POST", &id, "SPAM")).await.unwrap();
    let status: String = sqlx::query_scalar("SELECT status FROM report.reports WHERE id = $1")
        .bind(again)
        .fetch_one(&w.pool)
        .await
        .unwrap();
    assert_eq!(status, "DISMISSED");
    // review SHOULD 4: told the earlier decision, a dismissal
    assert_eq!(notices(&w.pool, &format!("REPORT_DISMISSED:{again}")).await.len(), 1);
    assert_eq!(notices(&w.pool, &format!("REPORT_HANDLED:{again}")).await.len(), 0);
    assert_eq!(notices(&w.pool, &format!("REPORT_RECEIVED:POST:{post}")).await.len(), 3, "no new staff notice");
}

/// Whether a report is still open.
async fn status_of(pool: &PgPool, report: Uuid) -> String {
    sqlx::query_scalar("SELECT status FROM report.reports WHERE id = $1").bind(report).fetch_one(pool).await.unwrap()
}

#[tokio::test]
async fn a_new_reason_after_a_decision_reaches_the_moderators() {
    let Some(w) = world("rround").await else { return };
    let post = post(&w, w.ana, "Deals", "buy now").await;
    let id = post.to_string();
    let first = file(&w, member(w.bob), &new("POST", &id, "SPAM")).await.unwrap();
    decide(&w, member(w.owner), first, "DISMISSED").await.unwrap();
    let staff = format!("REPORT_RECEIVED:POST:{post}");
    assert_eq!(notices(&w.pool, &staff).await.len(), 1);

    // #1333 (MOD-3): the same reason within 24 hours is closed on arrival with the earlier decision
    let same = file(&w, member(w.carl), &new("POST", &id, "SPAM")).await.unwrap();
    assert_eq!(status_of(&w.pool, same).await, "DISMISSED");
    assert_eq!(notices(&w.pool, &format!("REPORT_DISMISSED:{same}")).await.len(), 1);
    assert_eq!(notices(&w.pool, &staff).await.len(), 1, "nobody asked again");

    // #1811: a different reason opens a new round, which the moderators hear of
    let other = file(&w, member(w.dan), &new("POST", &id, "HARASSMENT")).await.unwrap();
    assert_eq!(status_of(&w.pool, other).await, "OPEN");
    assert_eq!(
        notices(&w.pool, &format!("REPORT_DISMISSED:{other}")).await.len(),
        0,
        "the reporter isn't told it's done"
    );
    let told = notices(&w.pool, &staff).await;
    assert_eq!(told.len(), 2, "the moderators are asked to look");
    assert_eq!(told[1]["draft"]["type"], "REPORT_RECEIVED");
}

#[tokio::test]
async fn a_report_nobody_acts_on_for_2_hours_goes_before_the_admins_once() {
    let Some(w) = world("rwait").await else { return };
    let post = post(&w, w.ana, "Old", "news").await;
    let report = file(&w, member(w.bob), &new("POST", &post.to_string(), "SPAM")).await.unwrap();
    let now = OffsetDateTime::now_utc();
    // not yet
    reports::escalation::escalate_due(&w.pool, now).await.unwrap();
    let key = format!("REPORT_WAITING:POST:{post}");
    assert_eq!(notices(&w.pool, &key).await, Vec::<Value>::new(), "not yet");

    sqlx::query("UPDATE report.reports SET created_at = now() - interval '3 hours' WHERE id = $1")
        .bind(report)
        .execute(&w.pool)
        .await
        .unwrap();
    reports::escalation::escalate_due(&w.pool, now).await.unwrap();
    reports::escalation::escalate_due(&w.pool, now).await.unwrap();
    let told = notices(&w.pool, &key).await;
    assert_eq!(told.len(), 1, "once per thing");
    let club = club_name(&w).await;
    assert_eq!(told[0]["draft"]["type"], "REPORT_WAITING");
    assert_eq!(told[0]["draft"]["title"], format!("A report in {club} is waiting"));
    assert_eq!(
        told[0]["draft"]["body"],
        format!("Spam · post by {}. No one in {club} has acted on it for 2 hours.", name(&w.pool, w.ana).await)
    );
    assert_eq!(told[0]["draft"]["link"], format!("/admin/reports?report={report}"));
    assert!(recipients(&told[0]).contains(&w.admin) && !recipients(&told[0]).contains(&w.ana));
}

#[tokio::test]
async fn a_club_with_nobody_to_handle_reports_sends_them_to_the_admins_at_once() {
    let Some(w) = world("rnone").await else { return };
    // the owner is the reported author, so nobody else in the club can handle it
    let post = post(&w, w.owner, "Mine", "post").await;
    file(&w, member(w.bob), &new("POST", &post.to_string(), "HARASSMENT")).await.unwrap();
    let told = notices(&w.pool, &format!("REPORT_RECEIVED:POST:{post}")).await;
    assert_eq!(told.len(), 1);
    let club = club_name(&w).await;
    assert_eq!(told[0]["draft"]["title"], format!("New report in {club} for admins"));
    assert_eq!(
        told[0]["draft"]["body"],
        format!(
            "Harassment · post by {}. {club} has nobody who can handle reports right now.",
            name(&w.pool, w.owner).await
        )
    );
    assert!(recipients(&told[0]).contains(&w.admin) && !recipients(&told[0]).contains(&w.owner));
    let escalated: bool = sqlx::query_scalar(
        "SELECT bool_and(escalated_at IS NOT NULL) FROM report.reports WHERE target_type = 'POST' AND target_id = $1",
    )
    .bind(post.to_string())
    .fetch_one(&w.pool)
    .await
    .unwrap();
    assert!(escalated, "the 2 h escalation has nothing left to do");
}

/// The outbox's notice requests under this exact key, handed to notify as the worker does: into the inbox.
async fn deliver(pool: &PgPool, key: &str) {
    let rows: Vec<(String, Value)> = sqlx::query_as(
        "SELECT kind, payload FROM outbox.messages
          WHERE kind IN ('notify.requested', 'notify.rewrite', 'notify.rewrite-quietly')
           AND payload->'draft'->>'dedupKey' = $1 ORDER BY id",
    )
    .bind(key)
    .fetch_all(pool)
    .await
    .unwrap();
    assert!(!rows.is_empty(), "something to deliver under {key}");
    for (kind, payload) in rows {
        let request: notify::Request = serde_json::from_value(payload).unwrap();
        let now = OffsetDateTime::now_utc();
        if kind == "notify.rewrite-quietly" {
            notify::dispatch::handle_rewrite_quietly(pool, &request, now).await.unwrap();
        } else if kind == "notify.rewrite" {
            notify::dispatch::handle_rewrite(pool, &request, now).await.unwrap();
        } else {
            notify::dispatch::handle(pool, &request, now).await.unwrap();
        }
    }
}

/// (unread, body) of someone's notice under this exact key.
async fn inbox(pool: &PgPool, who: Uuid, key: &str) -> Option<(bool, Option<String>)> {
    sqlx::query_as(
        "SELECT read_at IS NULL, body FROM notification.notifications WHERE recipient_id = $1 AND dedup_key = $2",
    )
    .bind(who)
    .bind(key)
    .fetch_optional(pool)
    .await
    .unwrap()
}

/// Moves a report's filing (`created`) or its decision back by some hours.
async fn backdate(w: &World, report: Uuid, created: bool, hours: i32) {
    let sql = if created {
        "UPDATE report.reports SET created_at = now() - make_interval(hours => $2) WHERE id = $1"
    } else {
        "UPDATE report.reports SET decided_at = now() - make_interval(hours => $2) WHERE id = $1"
    };
    sqlx::query(sql).bind(report).bind(hours).execute(&w.pool).await.unwrap();
}

/// Review MUST 1 and SHOULD 3: once a thing's reports are decided, its next report is a new round, told afresh (the
/// 2 h escalation reaches the admins unread again); and a request about the settled round that comes late (an outbox
/// retry) never makes its notice unread again.
#[tokio::test]
async fn a_new_round_on_a_settled_thing_is_told_afresh_and_a_late_request_never_reopens_the_old_one() {
    let Some(w) = world("rround").await else { return };
    let post = post(&w, w.ana, "Again", "and again").await;
    let id = post.to_string();
    let first = file(&w, member(w.bob), &new("POST", &id, "SPAM")).await.unwrap();
    let received = format!("REPORT_RECEIVED:POST:{id}:{first}");
    deliver(&w.pool, &received).await;
    assert_eq!(inbox(&w.pool, w.owner, &received).await.map(|n| n.0), Some(true), "the moderator's, unread");
    backdate(&w, first, true, 3).await;
    reports::escalation::escalate_due(&w.pool, OffsetDateTime::now_utc()).await.unwrap();
    let waiting = format!("REPORT_WAITING:POST:{id}:{first}");
    deliver(&w.pool, &waiting).await;
    assert_eq!(inbox(&w.pool, w.admin, &waiting).await.map(|n| n.0), Some(true), "the admins', unread");

    decide(&w, member(w.owner), first, "DISMISSED").await.unwrap();
    let line = format!("{} already dismissed this.", name(&w.pool, w.owner).await);
    assert_eq!(inbox(&w.pool, w.admin, &waiting).await, Some((false, Some(line.clone()))), "settled: read");
    // the filing's request, delivered again late (a retry), leaves the settled notice as it is
    deliver(&w.pool, &received).await;
    assert_eq!(inbox(&w.pool, w.owner, &received).await, Some((false, Some(line))), "never unread again");

    // more than a day later it's reported again, and nobody acts on it for 2 hours
    backdate(&w, first, false, 30).await;
    let second = file(&w, member(w.carl), &new("POST", &id, "HARASSMENT")).await.unwrap();
    let status: String = sqlx::query_scalar("SELECT status FROM report.reports WHERE id = $1")
        .bind(second)
        .fetch_one(&w.pool)
        .await
        .unwrap();
    assert_eq!(status, "OPEN", "past the 24 h rule");
    deliver(&w.pool, &format!("REPORT_RECEIVED:POST:{id}:{second}")).await;
    assert_eq!(
        inbox(&w.pool, w.owner, &format!("REPORT_RECEIVED:POST:{id}:{second}")).await.map(|n| n.0),
        Some(true),
        "the moderator hears of the new round"
    );
    backdate(&w, second, true, 3).await;
    reports::escalation::escalate_due(&w.pool, OffsetDateTime::now_utc()).await.unwrap();
    let again = format!("REPORT_WAITING:POST:{id}:{second}");
    deliver(&w.pool, &again).await;
    assert_eq!(inbox(&w.pool, w.admin, &again).await.map(|n| n.0), Some(true), "the admins, unread, afresh");
}

/// Review (LOW 6 follow-up): removing a picture closes that picture's reports only. A report about the person's earlier
/// picture stays open, and so does the admins' notice: it isn't settled while something is still waiting.
#[tokio::test]
async fn removing_a_picture_settles_its_notice_only_when_no_report_about_the_person_stays_open() {
    let Some(w) = world("rpic2").await else { return };
    let admin = Actor { user: w.admin, admin: true };
    let ana = w.ana.to_string();
    sqlx::query("UPDATE identity.users SET ft_avatar_url = 'https://42.invalid/b.jpg', avatar_url = 'https://42.invalid/b.jpg' WHERE id = $1")
        .bind(w.ana)
        .execute(&w.pool)
        .await
        .unwrap();
    let earlier = file(&w, member(w.carl), &new("PROFILE_PICTURE", &ana, "OTHER")).await.unwrap();
    // it was about the picture before this one
    sqlx::query(
        "UPDATE report.reports SET picture_ref = 'earlier', picture_url = 'https://42.invalid/a.jpg' WHERE id = $1",
    )
    .bind(earlier)
    .execute(&w.pool)
    .await
    .unwrap();
    let current = file(&w, member(w.bob), &new("PROFILE_PICTURE", &ana, "INAPPROPRIATE")).await.unwrap();
    let key = format!("REPORT_RECEIVED:PROFILE_PICTURE:{ana}:{earlier}");
    deliver(&w.pool, &key).await;
    assert_eq!(inbox(&w.pool, w.admin, &key).await.map(|n| n.0), Some(true));

    let mut tx = w.pool.begin().await.unwrap();
    reports::remove_picture(&mut tx, admin, current, Some("nudity"), "https://club.invalid", OffsetDateTime::now_utc())
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let statuses: Vec<String> = sqlx::query_scalar("SELECT status FROM report.reports WHERE id = ANY($1) ORDER BY id")
        .bind([earlier, current])
        .fetch_all(&w.pool)
        .await
        .unwrap();
    assert_eq!(statuses, ["OPEN", "ACTIONED"], "only the removed picture's report");
    assert_eq!(inbox(&w.pool, w.admin, &key).await.map(|n| n.0), Some(true), "still waiting: unread");
    let settled: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM notification.settled_keys WHERE dedup_key = $1)")
            .bind(&key)
            .fetch_one(&w.pool)
            .await
            .unwrap();
    assert!(!settled, "not settled");
}

/// #1755: a round is named by its oldest open report by filing time, not by id: a Java-era report (a random v4 id,
/// here past every v7) keeps its round when a Rust report is filed after it, so what was said under it (Send to admins)
/// is settled when the thing is decided.
#[tokio::test]
async fn a_java_era_report_keeps_its_round_when_a_rust_one_follows() {
    let Some(w) = world("rv4").await else { return };
    let post = post(&w, w.ana, "Old", "from java").await;
    let id = post.to_string();
    let filed = file(&w, member(w.bob), &new("POST", &id, "SPAM")).await.unwrap();
    let java = Uuid::parse_str("ffffffff-ffff-4fff-bfff-ffffffffffff").unwrap();
    sqlx::query("UPDATE report.reports SET id = $2, created_at = now() - interval '1 day' WHERE id = $1")
        .bind(filed)
        .bind(java)
        .execute(&w.pool)
        .await
        .unwrap();
    let mut tx = w.pool.begin().await.unwrap();
    reports::send_to_admins(&mut tx, member(w.owner), java, OffsetDateTime::now_utc()).await.unwrap();
    tx.commit().await.unwrap();
    let sent = format!("REPORT_SENT_TO_ADMINS:POST:{id}:{java}");
    assert_eq!(notices(&w.pool, &sent).await.len(), 1);

    let rust = file(&w, member(w.carl), &new("POST", &id, "HARASSMENT")).await.unwrap();
    assert!(rust < java, "a v7 id sorts before this v4 one");
    // #1730: sent to admins already, so the admins' notice is said again quietly, in the Java report's round
    let kinds: Vec<String> =
        sqlx::query_scalar("SELECT kind FROM outbox.messages WHERE payload->'draft'->>'dedupKey' = $1 ORDER BY id")
            .bind(&sent)
            .fetch_all(&w.pool)
            .await
            .unwrap();
    assert_eq!(kinds, ["notify.requested", "notify.rewrite-quietly"], "the same round, said again quietly");
    let body = format!("2 reports · Spam (1), Harassment (1) · post by {}", name(&w.pool, w.ana).await);
    let same = notices(&w.pool, &sent).await;
    assert_eq!(same.last().map(|n| n["draft"]["body"].clone()), Some(Value::String(body)));
    for kind in ["REPORT_RECEIVED", "REPORT_SENT_TO_ADMINS"] {
        assert!(notices(&w.pool, &format!("{kind}:POST:{id}:{rust}")).await.is_empty(), "no new round");
    }

    decide(&w, Actor { user: w.admin, admin: true }, rust, "DISMISSED").await.unwrap();
    let settled: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM notification.settled_keys WHERE dedup_key = $1)")
            .bind(&sent)
            .fetch_one(&w.pool)
            .await
            .unwrap();
    assert!(settled, "deciding settles what was said under the Java report's round");
}

/// #1730: a new report on a thing a moderator already sent to the admins says the new count in the admins' notice,
/// in place and unread again (quietly: no new push or email); the club's moderators hear nothing more.
#[tokio::test]
async fn a_new_report_on_a_thing_sent_to_admins_updates_their_notice_in_place() {
    let Some(w) = world("rsent2").await else { return };
    let post = post(&w, w.ana, "Again", "sent on").await;
    let id = post.to_string();
    let first = file(&w, member(w.bob), &new("POST", &id, "SPAM")).await.unwrap();
    let mut tx = w.pool.begin().await.unwrap();
    reports::send_to_admins(&mut tx, member(w.owner), first, OffsetDateTime::now_utc()).await.unwrap();
    tx.commit().await.unwrap();
    let key = format!("REPORT_SENT_TO_ADMINS:POST:{id}:{first}");
    deliver(&w.pool, &key).await;
    sqlx::query("UPDATE notification.notifications SET read_at = now() WHERE recipient_id = $1 AND dedup_key = $2")
        .bind(w.admin)
        .bind(&key)
        .execute(&w.pool)
        .await
        .unwrap();

    file(&w, member(w.carl), &new("POST", &id, "HARASSMENT")).await.unwrap();
    let kinds: Vec<String> =
        sqlx::query_scalar("SELECT kind FROM outbox.messages WHERE payload->'draft'->>'dedupKey' = $1 ORDER BY id")
            .bind(&key)
            .fetch_all(&w.pool)
            .await
            .unwrap();
    assert_eq!(kinds, ["notify.requested", "notify.rewrite-quietly"], "said again quietly");
    deliver(&w.pool, &key).await;
    let body = format!("2 reports · Spam (1), Harassment (1) · post by {}", name(&w.pool, w.ana).await);
    assert_eq!(inbox(&w.pool, w.admin, &key).await, Some((true, Some(body))), "unread again, with the count");
    let title: String =
        sqlx::query_scalar("SELECT title FROM notification.notifications WHERE recipient_id = $1 AND dedup_key = $2")
            .bind(w.admin)
            .bind(&key)
            .fetch_one(&w.pool)
            .await
            .unwrap();
    assert_eq!(title, format!("Report from {} needs an admin", club_name(&w).await));
    let received = format!("REPORT_RECEIVED:POST:{id}:{first}");
    assert_eq!(notices(&w.pool, &received).await.len(), 1, "the club's moderators hear nothing more");
}

/// #1731: the round moves when a picture removal closes its oldest report (a report about another picture stays):
/// the old round's notice is settled, never left unread with a dead link, and the open report is said under its own.
#[tokio::test]
async fn a_picture_removal_that_moves_the_round_settles_the_old_one() {
    let Some(w) = world("rpic3").await else { return };
    let admin = Actor { user: w.admin, admin: true };
    let ana = w.ana.to_string();
    sqlx::query("UPDATE identity.users SET ft_avatar_url = 'https://42.invalid/b.jpg', avatar_url = 'https://42.invalid/b.jpg' WHERE id = $1")
        .bind(w.ana)
        .execute(&w.pool)
        .await
        .unwrap();
    let first = file(&w, member(w.bob), &new("PROFILE_PICTURE", &ana, "INAPPROPRIATE")).await.unwrap();
    let other = file(&w, member(w.carl), &new("PROFILE_PICTURE", &ana, "OTHER")).await.unwrap();
    // Carl's was about a picture she had in between (she then switched back to this one)
    sqlx::query(
        "UPDATE report.reports SET picture_ref = 'between', picture_url = 'https://42.invalid/q.jpg' WHERE id = $1",
    )
    .bind(other)
    .execute(&w.pool)
    .await
    .unwrap();
    let old = format!("REPORT_RECEIVED:PROFILE_PICTURE:{ana}:{first}");
    deliver(&w.pool, &old).await;
    assert_eq!(inbox(&w.pool, w.admin, &old).await.map(|n| n.0), Some(true));

    let mut tx = w.pool.begin().await.unwrap();
    reports::remove_picture(&mut tx, admin, first, Some("nudity"), "https://club.invalid", OffsetDateTime::now_utc())
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let settled: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM notification.settled_keys WHERE dedup_key = $1)")
            .bind(&old)
            .fetch_one(&w.pool)
            .await
            .unwrap();
    assert!(settled, "the old round is settled");
    let new_round = notices(&w.pool, &format!("REPORT_RECEIVED:PROFILE_PICTURE:{ana}:{other}")).await;
    assert_eq!(new_round.len(), 1, "Carl's report, said under its own round");
    assert!(recipients(&new_round[0]).contains(&w.admin));
}

/// #1773 (moderation-system.md:118): deleting a reported thing is no way out of its report. Its author's delete leaves
/// the report open and the 2 h escalation still puts it before the admins; so does a club moderator's delete, which
/// nothing closes. (A Community thing a moderator hid has its reports decided with it: moderation.rs.)
#[tokio::test]
async fn a_thing_deleted_after_its_report_still_goes_before_the_admins() {
    let Some(w) = world("rdel").await else { return };
    let mine = post(&w, w.ana, "Mine", "deleted by its author").await;
    let theirs = post(&w, w.ana, "Theirs", "deleted by the owner").await;
    let reported = [
        (mine, w.ana, file(&w, member(w.bob), &new("POST", &mine.to_string(), "SPAM")).await.unwrap()),
        (theirs, w.owner, file(&w, member(w.carl), &new("POST", &theirs.to_string(), "SPAM")).await.unwrap()),
    ];
    for (post, by, report) in reported {
        sqlx::query("UPDATE forum.posts SET status = 'DELETED', deleted_by = $2, deleted_at = now() WHERE id = $1")
            .bind(post)
            .bind(by)
            .execute(&w.pool)
            .await
            .unwrap();
        backdate(&w, report, true, 3).await;
    }
    reports::escalation::escalate_due(&w.pool, OffsetDateTime::now_utc()).await.unwrap();
    for (post, _, report) in reported {
        let told = notices(&w.pool, &format!("REPORT_WAITING:POST:{post}")).await;
        assert_eq!(told.len(), 1, "{post}: before the admins");
        assert!(recipients(&told[0]).contains(&w.admin));
        let status: String = sqlx::query_scalar("SELECT status FROM report.reports WHERE id = $1")
            .bind(report)
            .fetch_one(&w.pool)
            .await
            .unwrap();
        assert_eq!(status, "OPEN", "{post}: still open");
    }
}
