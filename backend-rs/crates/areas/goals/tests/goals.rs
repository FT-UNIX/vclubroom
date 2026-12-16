//! Goals against a real database (Java's `GoalIntegrationTests`, behaviour for behaviour). Skipped without
//! `TEST_DATABASE_URL`.

use clubs::Actor;
use goals::http::{GoalChange, NewGoal, NewItem};
use goals::{Error, Refusal, badges, calendar, events, goals as g};
use platform::db::PgPool;
use serde_json::Value;
use sqlx::Postgres;
use sqlx::pool::PoolConnection;
use time::macros::{date, datetime};
use time::{Date, OffsetDateTime};
use uuid::Uuid;

/// A Thursday; its club day is the 10th.
const NOW: OffsetDateTime = datetime!(2026-12-10 12:00 UTC);

struct World {
    pool: PgPool,
    club: Uuid,
    owner: Actor,
    ana: Actor,
    rui: Actor,
}

impl World {
    async fn conn(&self) -> PoolConnection<Postgres> {
        self.pool.acquire().await.unwrap()
    }

    async fn goal(&self, progress: &str, due: &[Option<Date>]) -> goals::http::GoalView {
        let items =
            due.iter().enumerate().map(|(i, d)| Some(NewItem { title: Some(format!("Part {}", i + 1)), due_on: *d }));
        let new = NewGoal {
            title: Some("Read Dune".into()),
            kind: Some("MILESTONES".into()),
            progress: Some(progress.into()),
            items: Some(items.collect()),
            ..NewGoal::default()
        };
        g::create(&mut *self.conn().await, self.owner, self.club, new, NOW).await.unwrap()
    }

    /// A published post in a new space of `club` (read by `read`: `CLUB_MEMBERS`, `PUBLIC`, `GROUPS`).
    async fn post(&self, club: Uuid, read: &str, era: i32) -> Uuid {
        let space = clubs::testing::space(&self.pool, club, read, &[]).await;
        let (channel, post) = (Uuid::now_v7(), Uuid::now_v7());
        sqlx::query(
            "INSERT INTO space.channels (id, space_id, type, name, slug, created_at)
             VALUES ($1, $2, 'FORUM', 'Board', $3, now())",
        )
        .bind(channel)
        .bind(space)
        .bind(format!("board-{}", channel.simple()))
        .execute(&self.pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO forum.posts (id, channel_id, space_id, club_id, author_id, era, title, body, status, created_at,
                                      last_activity_at)
             VALUES ($1, $2, $3, $4, $5, $6, 'Thread', 'b', 'PUBLISHED', now(), now())",
        )
        .bind(post)
        .bind(channel)
        .bind(space)
        .bind(club)
        .bind(self.owner.user)
        .bind(era)
        .execute(&self.pool)
        .await
        .unwrap();
        post
    }

    /// The milestone marks recorded on this goal's items.
    async fn marks(&self, goal: Uuid) -> i64 {
        sqlx::query_scalar(
            "SELECT count(*) FROM goals.milestone_marks m JOIN goals.items i ON i.id = m.item_id WHERE i.goal_id = $1",
        )
        .bind(goal)
        .fetch_one(&self.pool)
        .await
        .unwrap()
    }

    /// Whom the newest row of this kind is for.
    async fn target(&self, kind: &str) -> String {
        sqlx::query_scalar("SELECT target FROM outbox.messages WHERE kind = $1 ORDER BY id DESC LIMIT 1")
            .bind(kind)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    async fn events(&self, kind: &str) -> Vec<Value> {
        sqlx::query_scalar::<_, Value>("SELECT payload FROM outbox.messages WHERE kind = $1 ORDER BY id")
            .bind(kind)
            .fetch_all(&self.pool)
            .await
            .unwrap()
    }
}

async fn world() -> Option<World> {
    let pool = platform::testing::database().await?;
    let person = |h: &'static str| {
        let pool = pool.clone();
        async move { Actor { user: identity::test_person(&pool, h, None).await, admin: false } }
    };
    let (owner, ana, rui) = (person("owner").await, person("ana").await, person("rui").await);
    let club = clubs::testing::club(&pool, owner.user, &[ana.user, rui.user]).await;
    Some(World { pool, club, owner, ana, rui })
}

/// #1768: Manage goals is missing; the club named.
fn denied<T: std::fmt::Debug>(r: Result<T, Error>) -> String {
    match r {
        Err(Error::PermissionDenied(club)) => club,
        other => panic!("expected PERMISSION_DENIED, got {other:?}"),
    }
}

fn refused<T: std::fmt::Debug>(r: Result<T, Error>) -> Refusal {
    match r {
        Err(Error::Refused(why)) => why,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn personal_goals_count_joiners_and_show_only_finishers() {
    let Some(w) = world().await else { return };
    let new = NewGoal { title: Some("x".into()), items: Some(vec![Some(NewItem::default())]), ..NewGoal::default() };
    let mut c = w.conn().await;
    denied(g::create(&mut c, w.ana, w.club, new, NOW).await);
    let outsider = Actor { user: identity::test_person(&w.pool, "out", None).await, admin: false };
    assert_eq!(refused(g::of_club(&mut c, outsider, w.club, false, NOW).await), Refusal::MembersOnly);

    let goal = w.goal("PERSONAL", &[None, None]).await;
    let first = goal.items[0].id;
    let ticked = g::tick(&mut c, w.ana, first, true, NOW).await.unwrap();
    assert!(ticked.joined, "ticking joins");
    assert_eq!(ticked.my_done, 1);
    assert_eq!(g::join(&mut c, w.rui, goal.id, true, NOW).await.unwrap().joiners, 2);
    let seen = g::get(&mut c, w.rui, goal.id, NOW).await.unwrap();
    assert_eq!(seen.items[0].done_count, 1);
    assert_eq!(seen.items[0].finishers.iter().map(|p| p.id).collect::<Vec<_>>(), [w.ana.user]);
    assert!(!seen.items[0].done_by_me && !seen.can_manage);
    let left = g::join(&mut c, w.ana, goal.id, false, NOW).await.unwrap();
    assert!(!left.joined);
    assert_eq!((left.joiners, left.items[0].done_count), (1, 0), "my ticks go with me");
}

#[tokio::test]
async fn shared_goals_are_ticked_by_joiners_or_managers_with_who_and_when() {
    let Some(w) = world().await else { return };
    let goal = w.goal("SHARED", &[None, None]).await;
    let (first, second) = (goal.items[0].id, goal.items[1].id);
    let mut c = w.conn().await;
    assert_eq!(refused(g::tick(&mut c, w.ana, first, true, NOW).await), Refusal::JoinFirst);
    g::join(&mut c, w.ana, goal.id, true, NOW).await.unwrap();
    let ticked = g::tick(&mut c, w.ana, first, true, NOW).await.unwrap();
    assert!(ticked.items[0].done_by_me);
    assert_eq!(ticked.items[0].ticked_by.as_ref().map(|p| p.id), Some(w.ana.user));
    assert_eq!(ticked.items[0].ticked_at, Some(NOW));
    assert_eq!(g::tick(&mut c, w.owner, second, true, NOW).await.unwrap().my_done, 2, "a manager, not joined");
}

#[tokio::test]
async fn one_featured_goal_per_club_and_ended_goals_are_read_only() {
    let Some(w) = world().await else { return };
    let a = w.goal("PERSONAL", &[None]).await;
    let b = w.goal("PERSONAL", &[None]).await;
    let mut c = w.conn().await;
    let feature = GoalChange { featured: Some(true), ..GoalChange::default() };
    g::change(&mut c, w.owner, a.id, feature.clone(), NOW).await.unwrap();
    g::change(&mut c, w.owner, b.id, feature, NOW).await.unwrap();
    let listed = g::of_club(&mut c, w.ana, w.club, false, NOW).await.unwrap();
    assert_eq!(listed[0].id, b.id);
    assert!(listed[0].featured && !listed[1].featured, "featuring B un-features A");

    // #1097 (CG-5): due dates are targets, so a late finisher can still tick; only End goal ends a goal.
    let past = w.goal("PERSONAL", &[Some(date!(2026 - 12 - 09))]).await;
    assert!(!past.ended);
    g::tick(&mut c, w.ana, past.items[0].id, true, NOW).await.unwrap();

    let archived =
        g::change(&mut c, w.owner, b.id, GoalChange { archived: Some(true), ..GoalChange::default() }, NOW).await;
    let archived = archived.unwrap();
    assert!(archived.ended && archived.archived && !archived.featured);
    assert_eq!(g::of_club(&mut c, w.ana, w.club, true, NOW).await.unwrap().len(), 1);
    denied(g::delete(&mut c, w.ana, a.id).await);
    g::delete(&mut c, w.owner, a.id).await.unwrap();
    assert_eq!(refused(g::get(&mut c, w.ana, a.id, NOW).await), Refusal::GoalNotFound);
}

#[tokio::test]
async fn goals_are_checked_as_java_checks_them() {
    let Some(w) = world().await else { return };
    let mut c = w.conn().await;
    let mut create = async |new: NewGoal| refused(g::create(&mut c, w.owner, w.club, new, NOW).await);
    let item = || Some(vec![Some(NewItem { title: Some("i".into()), due_on: None })]);
    assert_eq!(create(NewGoal::default()).await, Refusal::Title);
    assert_eq!(
        create(NewGoal { title: Some("t".into()), kind: Some("X".into()), ..NewGoal::default() }).await,
        Refusal::KindInvalid
    );
    let challenge = |cadence: &str| NewGoal {
        title: Some("t".into()),
        kind: Some("CHALLENGE".into()),
        cadence: Some(cadence.into()),
        ..NewGoal::default()
    };
    assert_eq!(create(challenge("HOURLY")).await, Refusal::CadenceInvalid);
    assert_eq!(
        create(NewGoal { title: Some("t".into()), progress: Some("X".into()), ..NewGoal::default() }).await,
        Refusal::ProgressInvalid
    );
    assert_eq!(create(NewGoal { title: Some("t".into()), ..NewGoal::default() }).await, Refusal::Items);
    let long =
        NewGoal { title: Some("t".into()), description: Some("x".repeat(1001)), items: item(), ..NewGoal::default() };
    assert_eq!(create(long).await, Refusal::Description);
    assert_eq!(
        create(NewGoal { title: Some("t".into()), items: Some(vec![None]), ..NewGoal::default() }).await,
        Refusal::ItemTitle
    );
    let unknown = Actor { user: w.owner.user, admin: true };
    let new = NewGoal { title: Some("t".into()), items: item(), ..NewGoal::default() };
    assert_eq!(
        refused(g::create(&mut *w.conn().await, unknown, Uuid::now_v7(), new, NOW).await),
        Refusal::ClubNotFound
    );
}

#[tokio::test]
async fn challenges_have_check_ins_and_streaks() {
    let Some(w) = world().await else { return };
    let new = NewGoal { title: Some("Code 30 min".into()), kind: Some("CHALLENGE".into()), ..NewGoal::default() };
    let mut c = w.conn().await;
    let goal = g::create(&mut c, w.owner, w.club, new, NOW).await.unwrap();
    assert_eq!(goal.cadence.as_deref(), Some("DAILY"));
    assert_eq!(goal.challenge.as_ref().unwrap().recent.len(), 14);
    let checked = g::check_in(&mut c, w.ana, goal.id, true, NOW).await.unwrap();
    let ch = checked.challenge.unwrap();
    assert!(checked.joined && ch.checked_in);
    assert_eq!((ch.current_streak, ch.checked_in_count), (1, 1));
    assert_eq!(ch.recent[13].mark, goals::days::Mark::Done);
    let undone = g::check_in(&mut c, w.ana, goal.id, false, NOW).await.unwrap().challenge.unwrap();
    assert!(!undone.checked_in);
    assert_eq!(undone.current_streak, 0);
    let plain = w.goal("PERSONAL", &[None]).await;
    assert_eq!(refused(g::check_in(&mut c, w.ana, plain.id, true, NOW).await), Refusal::NotAChallenge);
}

#[tokio::test]
async fn today_deadlines_and_reminders_follow_what_i_joined() {
    let Some(w) = world().await else { return };
    let new = NewGoal { title: Some("Daily".into()), kind: Some("CHALLENGE".into()), ..NewGoal::default() };
    let mut c = w.conn().await;
    let challenge = g::create(&mut c, w.owner, w.club, new, NOW).await.unwrap();
    let goal = w.goal("PERSONAL", &[Some(date!(2026 - 12 - 11)), Some(date!(2026 - 12 - 20))]).await;
    g::join(&mut c, w.ana, goal.id, true, NOW).await.unwrap();
    g::join(&mut c, w.ana, challenge.id, true, NOW).await.unwrap();
    let today = calendar::today(&mut c, w.ana.user, NOW).await.unwrap();
    assert_eq!(today.len(), 2);
    assert_eq!((today[0].goal_id, today[0].checked_in), (challenge.id, false), "the challenge first");
    assert_eq!(today[1].item_id, Some(goal.items[0].id));

    let (from, to) = (date!(2026 - 12 - 01), date!(2026 - 12 - 31));
    assert_eq!(calendar::mine(&mut c, w.ana.user, from, to).await.unwrap().len(), 2);
    assert!(calendar::mine(&mut c, w.rui.user, from, to).await.unwrap().is_empty(), "Rui didn't join");
    assert_eq!(calendar::of_club(&mut c, w.rui, w.club, from, to).await.unwrap().len(), 2);

    assert_eq!(calendar::remind(&w.pool, date!(2026 - 12 - 11)).await.unwrap(), 1);
    let reminders = w.events(notify::dispatch::REQUESTED).await;
    assert_eq!(reminders[0]["recipients"], serde_json::json!([w.ana.user]));
    assert_eq!(reminders[0]["draft"]["type"], "GOAL_DUE_SOON");
    // NT-1 (NT-T6): the goal and its club, the item below; never "tomorrow"
    let title = reminders[0]["draft"]["title"].as_str().unwrap();
    assert!(title.starts_with("Read Dune in ") && title.ends_with(": check in today"), "{title}");
    assert_eq!(reminders[0]["draft"]["body"], "Part 1");
    assert_eq!(reminders[0]["draft"]["dedupKey"], format!("GOAL_DUE_SOON:{}", goal.items[0].id));
    assert_eq!(reminders[0]["draft"]["data"]["itemId"], goal.items[0].id.to_string());
    assert!(w.events("goals.item_due_soon").await.is_empty(), "no longer raised for Java");
}

#[tokio::test]
async fn leaderboards_are_opt_in_and_hideable() {
    let Some(w) = world().await else { return };
    let new = NewGoal { title: Some("Daily".into()), kind: Some("CHALLENGE".into()), ..NewGoal::default() };
    let mut c = w.conn().await;
    let goal = g::create(&mut c, w.owner, w.club, new, NOW).await.unwrap();
    assert_eq!(refused(g::leaderboard(&mut c, w.ana, goal.id, NOW).await), Refusal::LeaderboardOff);
    let on = GoalChange { leaderboard: Some(true), ..GoalChange::default() };
    denied(g::change(&mut c, w.ana, goal.id, on.clone(), NOW).await);
    g::change(&mut c, w.owner, goal.id, on.clone(), NOW).await.unwrap();
    g::join(&mut c, w.rui, goal.id, true, NOW).await.unwrap();
    g::check_in(&mut c, w.ana, goal.id, true, NOW).await.unwrap();
    let board = g::leaderboard(&mut c, w.rui, goal.id, NOW).await.unwrap();
    assert_eq!(board.top.iter().map(|e| e.current_streak).collect::<Vec<_>>(), [1], "#1097: nobody at 0 is ranked");
    assert_eq!(board.me.as_ref().map(|m| m.rank), Some(None), "my own line, unranked at 0");
    let hidden = g::hide_from_leaderboard(&mut c, w.rui, goal.id, true, NOW).await.unwrap();
    assert!(hidden.hidden);
    assert_eq!(hidden.top.len(), 1, "hidden people are left out before ranking");
    assert_eq!(hidden.me.as_ref().map(|m| m.rank), Some(None));
    let outsider = Actor { user: identity::test_person(&w.pool, "x", None).await, admin: true };
    assert_eq!(refused(g::hide_from_leaderboard(&mut c, outsider, goal.id, true, NOW).await), Refusal::NotJoined);
    let shared = w.goal("SHARED", &[None]).await;
    assert_eq!(refused(g::change(&mut c, w.owner, shared.id, on, NOW).await), Refusal::LeaderboardChallengesOnly);
}

#[tokio::test]
async fn someone_who_left_the_club_leaves_its_goals() {
    let Some(w) = world().await else { return };
    let goal = w.goal("PERSONAL", &[Some(date!(2026 - 12 - 12))]).await;
    let mut c = w.conn().await;
    g::tick(&mut c, w.ana, goal.items[0].id, true, NOW).await.unwrap();
    clubs::testing::leave(&w.pool, w.club, w.ana.user).await;
    assert_eq!(refused(g::get(&mut c, w.ana, goal.id, NOW).await), Refusal::MembersOnly);
    assert!(calendar::mine(&mut c, w.ana.user, date!(2026 - 12 - 01), date!(2026 - 12 - 31)).await.unwrap().is_empty());
    assert!(calendar::today(&mut c, w.ana.user, NOW).await.unwrap().is_empty());
    let left = events::MemberLeft { club_id: w.club, user_id: w.ana.user };
    events::member_left(&w.pool, left).await.unwrap();
    events::member_left(&w.pool, left).await.unwrap(); // idempotent
    assert_eq!(g::get(&mut c, w.owner, goal.id, NOW).await.unwrap().joiners, 0);
}

#[tokio::test]
async fn a_goals_thread_is_one_of_its_clubs_posts_its_manager_reads() {
    let Some(w) = world().await else { return };
    let goal = w.goal("PERSONAL", &[None]).await;
    let other_club = clubs::testing::club(&w.pool, w.rui.user, &[]).await;
    let (elsewhere, earlier) = (w.post(other_club, "PUBLIC", 1).await, w.post(w.club, "CLUB_MEMBERS", 0).await);
    let deleted = w.post(w.club, "CLUB_MEMBERS", 1).await;
    sqlx::query("UPDATE forum.posts SET status = 'DELETED', deleted_at = now() WHERE id = $1")
        .bind(deleted)
        .execute(&w.pool)
        .await
        .unwrap();
    let name: String =
        sqlx::query_scalar("SELECT name FROM club.clubs WHERE id = $1").bind(w.club).fetch_one(&w.pool).await.unwrap();
    let mut c = w.conn().await;
    let link = |post| GoalChange { thread_post_id: Some(post), ..GoalChange::default() };
    for (post, why) in [
        (elsewhere, "another club's post"),
        (earlier, "an earlier era"),
        (deleted, "deleted"),
        (Uuid::now_v7(), "no post"),
    ] {
        match g::change(&mut c, w.owner, goal.id, link(post), NOW).await {
            Err(e @ Error::ThreadInvalid(_)) => {
                let problem = platform::http::ApiProblem::from(e);
                let text = format!("{problem:?}");
                assert!(text.contains("THREAD_INVALID"), "{why}: {text}");
                assert!(text.contains(&format!("That post isn't in {name}. Pick one of {name}'s posts.")), "{why}");
            }
            other => panic!("{why}: {other:?}"),
        }
    }
    let own = w.post(w.club, "CLUB_MEMBERS", 1).await;
    let linked = g::change(&mut c, w.owner, goal.id, link(own), NOW).await.unwrap();
    assert_eq!(linked.thread_post_id, Some(own));

    // A space only SPACE_ACCESS_ALL reads (GROUPS, no groups): a goal manager without it can't link its post; the
    // owner, who reads every space, can.
    let hidden = w.post(w.club, "GROUPS", 1).await;
    let role = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO membership.club_roles (id, club_id, name, permissions, position, created_at)
         VALUES ($1, $2, 'Goal keeper', '{GOALS_MANAGE}', 5, now())",
    )
    .bind(role)
    .bind(w.club)
    .execute(&w.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO membership.membership_roles (membership_id, role_id)
         SELECT id, $1 FROM membership.memberships WHERE club_id = $2 AND user_id = $3 AND status = 'ACTIVE'",
    )
    .bind(role)
    .bind(w.club)
    .bind(w.ana.user)
    .execute(&w.pool)
    .await
    .unwrap();
    assert!(matches!(g::change(&mut c, w.ana, goal.id, link(hidden), NOW).await, Err(Error::ThreadInvalid(_))));
    let linked = g::change(&mut c, w.owner, goal.id, link(hidden), NOW).await.unwrap();
    assert_eq!(linked.thread_post_id, Some(hidden));
}

#[tokio::test]
async fn finishing_marks_milestones_announces_and_earns_badges() {
    let Some(w) = world().await else { return };
    let goal = w.goal("PERSONAL", &[Some(date!(2026 - 12 - 14)), Some(date!(2026 - 12 - 20))]).await;
    let thread = w.post(w.club, "CLUB_MEMBERS", 1).await;
    let mut c = w.conn().await;
    g::change(&mut c, w.owner, goal.id, GoalChange { thread_post_id: Some(thread), ..GoalChange::default() }, NOW)
        .await
        .unwrap();
    let (first, second) = (goal.items[0].id, goal.items[1].id);
    g::join(&mut c, w.ana, goal.id, true, NOW).await.unwrap();
    g::announce_finishes(&mut c, w.ana, goal.id, true, NOW).await.unwrap(); // #1097: her choice
    g::tick(&mut c, w.ana, first, true, NOW).await.unwrap();
    g::tick(&mut c, w.ana, second, true, NOW).await.unwrap();
    g::tick(&mut c, w.ana, second, false, NOW).await.unwrap();
    g::tick(&mut c, w.ana, second, true, NOW).await.unwrap(); // an undo and redo repeats nothing
    // #1825: each milestone marked once; no marker for Java in the thread any more (#1103 builds it)
    assert_eq!(w.marks(goal.id).await, 2);
    assert_eq!(w.events("goals.milestone_reached").await.len(), 0);
    let finished = w.events(events::FINISHED).await;
    assert_eq!(finished.len(), 1);
    assert_eq!(w.target(events::FINISHED).await, "rust", "the chat line is this backend's");
    assert_eq!(finished[0]["by"], w.ana.user.to_string());
    assert_eq!(finished[0]["at"], "2026-12-10T12:00:00Z");

    let mine = badges::of(&mut c, w.ana.user, w.ana.user).await.unwrap();
    let mut kinds: Vec<&str> = mine.badges.iter().map(|b| b.kind.as_str()).collect();
    kinds.sort_unstable(); // earned at the same instant: Java's order by earned_at leaves them in any order
    assert_eq!(kinds, ["EARLY_BIRD", "FIRST_FINISH"], "the last due date is 10 days ahead");
    assert_eq!(mine.shown, Some(true));
    assert!(mine.badges.iter().all(|b| b.goal_title.as_deref() == Some("Read Dune")));
    assert_eq!(badges::of(&mut c, w.rui.user, w.ana.user).await.unwrap().shown, None);
    // #1092: a member of the club sees it named; anyone else sees "A club badge", even for an open club (the profile's
    // club list rule); an archived club is named to nobody but the person.
    let member = badges::of(&mut c, w.rui.user, w.ana.user).await.unwrap();
    assert!(member.badges.iter().all(|b| b.club_name.is_some() && b.goal_title.as_deref() == Some("Read Dune")));
    let stranger = identity::test_person(&w.pool, "bdg", None).await;
    let outside = badges::of(&mut c, stranger, w.ana.user).await.unwrap();
    assert_eq!(outside.badges.len(), 2, "still counted");
    assert!(outside.badges.iter().all(|b| b.club_id.is_none() && b.club_name.is_none() && b.goal_title.is_none()));
    // #1246 R9V-5: the owner's club is on their profile for everyone, but its goals are for members: named, no goal.
    sqlx::query(
        "INSERT INTO goals.badges (user_id, club_id, kind, earned_at, goal_id) VALUES ($1, $2, 'FINISHER', now(), $3)",
    )
    .bind(w.owner.user)
    .bind(w.club)
    .bind(goal.id)
    .execute(&w.pool)
    .await
    .unwrap();
    let owners = badges::of(&mut c, stranger, w.owner.user).await.unwrap();
    assert!(owners.badges.iter().all(|b| b.club_name.is_some() && b.goal_title.is_none()), "{:?}", owners.badges);
    let to_member = badges::of(&mut c, w.rui.user, w.owner.user).await.unwrap();
    assert!(to_member.badges.iter().all(|b| b.goal_title.as_deref() == Some("Read Dune")));
    sqlx::query("UPDATE club.clubs SET status = 'ARCHIVED' WHERE id = $1").bind(w.club).execute(&w.pool).await.unwrap();
    let archived = badges::of(&mut c, w.rui.user, w.ana.user).await.unwrap();
    assert!(archived.badges.iter().all(|b| b.club_name.is_none()), "not on the profile's club list either");
    assert!(badges::of(&mut c, w.ana.user, w.ana.user).await.unwrap().badges.iter().all(|b| b.club_name.is_some()));
    sqlx::query("UPDATE club.clubs SET status = 'ACTIVE' WHERE id = $1").bind(w.club).execute(&w.pool).await.unwrap();
    badges::show(&mut c, w.ana.user, false).await.unwrap();
    assert_eq!(badges::of(&mut c, w.ana.user, w.ana.user).await.unwrap().badges.len(), 2);
    assert!(badges::of(&mut c, w.rui.user, w.ana.user).await.unwrap().badges.is_empty());
}

#[tokio::test]
async fn shared_goals_announce_once_and_credit_every_ticker() {
    let Some(w) = world().await else { return };
    let goal = w.goal("SHARED", &[None, None]).await;
    let mut c = w.conn().await;
    for who in [w.ana, w.rui] {
        g::join(&mut c, who, goal.id, true, NOW).await.unwrap();
    }
    g::announce_finishes(&mut c, w.rui, goal.id, true, NOW).await.unwrap(); // #1097: the last ticker chose to
    g::tick(&mut c, w.ana, goal.items[0].id, true, NOW).await.unwrap();
    g::tick(&mut c, w.rui, goal.items[1].id, true, NOW).await.unwrap();
    let finished = w.events(events::FINISHED).await;
    assert_eq!(finished.len(), 1);
    assert_eq!(
        (finished[0]["by"].as_str(), finished[0]["shared"].as_bool()),
        (Some(w.rui.user.to_string().as_str()), Some(true))
    );
    assert_eq!(w.marks(goal.id).await, 2, "once per milestone for the club");
    for who in [w.ana, w.rui] {
        assert_eq!(badges::of(&mut c, who.user, who.user).await.unwrap().badges[0].kind, "FIRST_FINISH");
    }
}

/// #1768 review: Manage goals' refusal names the club only when it's active. Someone who has only the id of a pending
/// (or rejected) club never learns its name from it.
#[tokio::test]
async fn a_club_that_isnt_active_is_never_named_in_a_refusal() {
    let Some(w) = world().await else { return };
    let new = || NewGoal { title: Some("x".into()), items: Some(vec![Some(NewItem::default())]), ..NewGoal::default() };
    let name: String =
        sqlx::query_scalar("SELECT name FROM club.clubs WHERE id = $1").bind(w.club).fetch_one(&w.pool).await.unwrap();
    let mut c = w.conn().await;
    assert_eq!(denied(g::create(&mut c, w.ana, w.club, new(), NOW).await), name, "active: named");
    let outsider = Actor { user: identity::test_person(&w.pool, "unnamed", None).await, admin: false };
    for status in ["PENDING_APPROVAL", "REJECTED"] {
        sqlx::query("UPDATE club.clubs SET status = $2 WHERE id = $1")
            .bind(w.club)
            .bind(status)
            .execute(&w.pool)
            .await
            .unwrap();
        assert_eq!(denied(g::create(&mut c, outsider, w.club, new(), NOW).await), "this club", "{status}");
    }
}

/// #1097 (CG-6): a finish reaches the chat only by its member's choice, Share or "Announce my finishes", and only if
/// the managers allow it.
#[tokio::test]
async fn finishes_are_announced_only_by_choice() {
    let Some(w) = world().await else { return };
    let goal = w.goal("PERSONAL", &[None]).await;
    let mut c = w.conn().await;
    let not_yet = refused(g::share_finish(&mut c, w.rui, goal.id, NOW).await);
    assert_eq!(not_yet, Refusal::NotFinished);
    let p = not_yet.problem();
    assert_eq!(
        (p.code.as_str(), p.detail.as_deref()),
        ("GOAL_NOT_FINISHED", Some("You haven't finished this goal yet."))
    );
    g::tick(&mut c, w.rui, goal.items[0].id, true, NOW).await.unwrap();
    assert!(w.events(events::FINISHED).await.is_empty(), "finished, but nobody chose to say so");
    assert!(!g::get(&mut c, w.rui, goal.id, NOW).await.unwrap().announce_my_finishes);
    g::share_finish(&mut c, w.rui, goal.id, NOW).await.unwrap();
    let shared = w.events(events::FINISHED).await;
    assert_eq!((shared.len(), shared[0]["by"].as_str()), (1, Some(w.rui.user.to_string().as_str())));
    let on = g::announce_finishes(&mut c, w.rui, goal.id, true, NOW).await.unwrap();
    assert!(on.announce_my_finishes);
    let off = GoalChange { announce_finish: Some(false), ..GoalChange::default() };
    g::change(&mut c, w.owner, goal.id, off, NOW).await.unwrap();
    let club: String =
        sqlx::query_scalar("SELECT name FROM club.clubs WHERE id = $1").bind(w.club).fetch_one(&w.pool).await.unwrap();
    let off = refused(g::share_finish(&mut c, w.rui, goal.id, NOW).await);
    assert_eq!(off, Refusal::AnnounceOff(club.clone()));
    let p = off.problem();
    let words = format!("{club} doesn't share finishes in chat any more.");
    assert_eq!((p.code.as_str(), p.detail.as_deref()), ("GOAL_ANNOUNCE_OFF", Some(words.as_str())));
    let outsider = Actor { user: identity::test_person(&w.pool, "nf", None).await, admin: false };
    assert_eq!(refused(g::share_finish(&mut c, outsider, goal.id, NOW).await), Refusal::MembersOnly);
}

/// #1097 (R2CG-42, GA-2): ties share a rank; someone blocked either way isn't shown, and ranks stay as others see them.
#[tokio::test]
async fn leaderboard_ranks_ties_and_leaves_out_people_across_a_block() {
    let Some(w) = world().await else { return };
    let new = NewGoal { title: Some("Daily".into()), kind: Some("CHALLENGE".into()), ..NewGoal::default() };
    let mut c = w.conn().await;
    let goal = g::create(&mut c, w.owner, w.club, new, NOW).await.unwrap();
    let on = GoalChange { leaderboard: Some(true), ..GoalChange::default() };
    g::change(&mut c, w.owner, goal.id, on, NOW).await.unwrap();
    for who in [w.ana, w.rui, w.owner] {
        g::check_in(&mut c, who, goal.id, true, NOW).await.unwrap();
    }
    sqlx::query("INSERT INTO goals.checkins (goal_id, user_id, period, at) VALUES ($1, $2, $3, $4)")
        .bind(goal.id)
        .bind(w.ana.user)
        .bind(date!(2026 - 12 - 09))
        .bind(NOW - time::Duration::days(1))
        .execute(&w.pool)
        .await
        .unwrap(); // Ana's streak is 2, the others' 1
    let board = g::leaderboard(&mut c, w.rui, goal.id, NOW).await.unwrap();
    assert_eq!(board.top.iter().map(|e| e.rank).collect::<Vec<_>>(), [Some(1), Some(2), Some(2)], "a tie shares 2");
    assert_eq!(board.not_checked_in, 0);
    sqlx::query("INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now())")
        .bind(w.ana.user)
        .bind(w.rui.user)
        .execute(&w.pool)
        .await
        .unwrap();
    let theirs = g::leaderboard(&mut c, w.rui, goal.id, NOW).await.unwrap();
    assert!(theirs.top.iter().all(|e| e.person.as_ref().is_none_or(|p| p.id != w.ana.user)), "Ana isn't shown to Rui");
    assert_eq!(theirs.top.iter().map(|e| e.rank).collect::<Vec<_>>(), [Some(2), Some(2)], "rank 1 skipped, not reused");
    // #1750: Rui takes his check-in back, so he has no streak: off the board, counted ("1 person hasn't checked in yet")
    g::check_in(&mut c, w.rui, goal.id, false, NOW).await.unwrap();
    let owners = g::leaderboard(&mut c, w.owner, goal.id, NOW).await.unwrap();
    assert_eq!((owners.top.len(), owners.not_checked_in), (2, 1));
    let his = g::leaderboard(&mut c, w.rui, goal.id, NOW).await.unwrap();
    assert_eq!(his.not_checked_in, 0, "his own row says it for him");
}

/// #1750: the switch joins a goal that isn't a challenge before its first tick; Share always says "<name> finished
/// <goal>" (never a shared goal's "ticked the last item"), for anyone credited; an archived club shares nothing.
#[tokio::test]
async fn the_switch_joins_before_the_first_tick_and_share_says_who_finished() {
    let Some(w) = world().await else { return };
    let mut c = w.conn().await;
    let personal = w.goal("PERSONAL", &[None]).await;
    let off = refused(g::announce_finishes(&mut c, w.ana, personal.id, false, NOW).await);
    let p = off.problem();
    assert_eq!((p.code.as_str(), p.detail.as_deref()), ("GOAL_NOT_JOINED", Some("Join this goal first.")));
    let on = g::announce_finishes(&mut c, w.ana, personal.id, true, NOW).await.unwrap();
    assert!(on.joined && on.announce_my_finishes, "joined quietly, with the switch on");
    g::tick(&mut c, w.ana, personal.items[0].id, true, NOW).await.unwrap();
    let said = w.events(events::FINISHED).await;
    assert_eq!(said.len(), 1, "announced by her choice, made before");
    assert_eq!(
        (said[0]["by"].as_str(), &said[0]["shared"]),
        (Some(w.ana.user.to_string().as_str()), &Value::Bool(false))
    );

    let shared = w.goal("SHARED", &[None, None]).await;
    let unjoined = refused(g::announce_finishes(&mut c, w.ana, shared.id, true, NOW).await);
    assert_eq!(unjoined, Refusal::GoalNotJoined, "a shared goal is joined on purpose, never by the switch");
    for who in [w.ana, w.rui] {
        g::join(&mut c, who, shared.id, true, NOW).await.unwrap();
    }
    g::tick(&mut c, w.ana, shared.items[0].id, true, NOW).await.unwrap();
    g::tick(&mut c, w.rui, shared.items[1].id, true, NOW).await.unwrap();
    let of = |all: Vec<Value>| all.into_iter().filter(|e| e["goalId"] == shared.id.to_string()).collect::<Vec<_>>();
    assert!(of(w.events(events::FINISHED).await).is_empty(), "finished together; nobody chose to say so");
    g::share_finish(&mut c, w.ana, shared.id, NOW).await.unwrap(); // credited, though Rui ticked the last item
    let told = of(w.events(events::FINISHED).await);
    assert_eq!(told.len(), 1);
    assert_eq!(
        (told[0]["by"].as_str(), &told[0]["shared"]),
        (Some(w.ana.user.to_string().as_str()), &Value::Bool(false))
    );

    sqlx::query("UPDATE club.clubs SET status = 'ARCHIVED' WHERE id = $1").bind(w.club).execute(&w.pool).await.unwrap();
    assert_eq!(refused(g::share_finish(&mut c, w.rui, shared.id, NOW).await), Refusal::Ended, "an archived club");
}
