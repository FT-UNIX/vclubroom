//! Goals (Java's `GoalController`, `GoalCalendarController`, `GoalBadgeController`), moving in E61-S06. Each scenario
//! founds its own club: the owner manages its goals, the members join. Goals have their own three people, taking
//! turns as the owner: managing goals takes many changes, and the shared people's rate limits are for every area.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use contract::{Answer, Client, Mode, Person, RUN, SETTINGS, cast, person, run};
use reqwest::Method;
use serde_json::{Value, json};
use tokio::sync::OnceCell;

static CLUBS: AtomicUsize = AtomicUsize::new(0);

/// Goals' people: Gil, Gus and Gwen.
struct People {
    gil: Person,
    gus: Person,
    gwen: Person,
}

static PEOPLE: OnceCell<People> = OnceCell::const_new();

async fn people() -> &'static People {
    PEOPLE
        .get_or_init(|| async {
            People { gil: person("gil").await, gus: person("gus").await, gwen: person("gwen").await }
        })
        .await
}

/// An open, active club founded by `owner` (so owned and managed by them), joined by `members`. Its id.
pub(crate) async fn club(owner: &Person, members: &[&Person]) -> String {
    let admin = &cast().await.admin;
    let n = CLUBS.fetch_add(1, Ordering::Relaxed);
    let name = format!("Goals {} {n}", *RUN);
    // Open from the request (#1350): General follows the join setting at approval, so it's readable by anyone.
    let created = owner
        .browser
        .post("/api/clubs", json!({"name": name, "category": "Culture", "tags": [], "joinPolicy": "OPEN"}))
        .await;
    created.status(201);
    let id = created.body["id"].as_str().expect("the club's id").to_owned();
    admin.post(&format!("/api/admin/clubs/{id}/approve"), json!({})).await.status(200);
    // The owner's role is given a moment after the approval: managing the club needs it, so wait for it here.
    let mut opened = false;
    for _ in 0..50 {
        let open =
            owner.browser.send(Method::PATCH, &format!("/api/clubs/{id}"), Some(json!({"joinPolicy": "OPEN"}))).await;
        if open.status.is_success() {
            opened = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    assert!(opened, "the founder couldn't open their club");
    assert!(!spaces(&owner.browser, &id).await.is_empty(), "the club's default space never came");
    for m in members {
        m.browser.post(&format!("/api/clubs/{id}/join"), json!({})).await.status(201);
    }
    id
}

/// The club's spaces as `who` reads them, once there is one (#1889): Java makes the default space in a listener
/// after the approval commits, so it can come a moment after the approval's answer, as the owner's role does. Empty
/// when none came within 10 s.
pub(crate) async fn spaces(who: &Client, club: &str) -> Vec<Value> {
    let path = format!("/api/clubs/{club}/spaces");
    for _ in 0..50 {
        let answer = who.get(&path).await;
        answer.status(200);
        let list = answer.body.as_array().cloned().unwrap_or_default();
        if !list.is_empty() {
            return list;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    Vec::new()
}

/// The date `days` from today (UTC), as `yyyy-MM-dd`. Never used within a day of a boundary that matters.
fn date_in(days: i64) -> String {
    let today =
        i64::try_from(SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs()) / 86_400).unwrap_or(0);
    // Howard Hinnant's civil_from_days.
    let z = today + days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// A milestones goal with these due dates (None: undated), created by the club's owner.
async fn goal(owner: &Client, club: &str, progress: &str, due: &[Option<&str>]) -> Value {
    let items: Vec<Value> =
        due.iter().enumerate().map(|(i, d)| json!({"title": format!("Part {}", i + 1), "dueOn": d})).collect();
    let created = owner
        .post(
            &format!("/api/clubs/{club}/goals"),
            json!({"title": "Read Dune", "kind": "MILESTONES", "progress": progress, "items": items}),
        )
        .await;
    created.status(201).matches_schema("/api/clubs/{clubId}/goals");
    created.body.clone()
}

fn id(v: &Value) -> String {
    v["id"].as_str().expect("an id").to_owned()
}

async fn put(who: &Client, path: &str) -> Answer {
    who.send(Method::PUT, path, None).await
}

async fn delete(who: &Client, path: &str) -> Answer {
    who.delete(path).await
}

async fn patch(who: &Client, path: &str, body: Value) -> Answer {
    who.send(Method::PATCH, path, Some(body)).await
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn personal_goals_count_joiners_and_show_only_finishers() {
    run(async {
        let p = people().await;
        let (owner, member, other) = (&p.gil, &p.gus, &p.gwen);
        let club = club(owner, &[member]).await;
        member
            .browser
            .post(&format!("/api/clubs/{club}/goals"), json!({"title": "x", "items": [{"title": "i"}]}))
            .await
            .problem(403, "PERMISSION_DENIED");
        other.browser.get(&format!("/api/clubs/{club}/goals")).await.problem(403, "GOALS_MEMBERS_ONLY");

        let g = goal(&owner.browser, &club, "PERSONAL", &[None, None]).await;
        let first = id(&g["items"][0]);
        let ticked = put(&member.browser, &format!("/api/goal-items/{first}/done")).await;
        ticked.status(200).matches_schema("/api/goal-items/{itemId}/done");
        assert_eq!((ticked.body["joined"].as_bool(), ticked.body["myDone"].as_i64()), (Some(true), Some(1)));
        let joined = put(&owner.browser, &format!("/api/goals/{}/join", id(&g))).await;
        assert_eq!(joined.status(200).body["joiners"], 2);
        let seen = owner.browser.get(&format!("/api/goals/{}", id(&g))).await;
        seen.status(200).matches_schema("/api/goals/{goalId}");
        let item = &seen.body["items"][0];
        assert_eq!((item["doneCount"].as_i64(), item["doneByMe"].as_bool()), (Some(1), Some(false)));
        assert_eq!(item["finishers"][0]["id"], member.id.as_str());
        assert_eq!(seen.body["canManage"], true);
        let left = delete(&member.browser, &format!("/api/goals/{}/join", id(&g))).await;
        left.status(200);
        assert_eq!((left.body["joiners"].as_i64(), left.body["items"][0]["doneCount"].as_i64()), (Some(1), Some(0)));

        let listed = member.browser.get(&format!("/api/clubs/{club}/goals")).await;
        listed.status(200).matches_schema("/api/clubs/{clubId}/goals");
        assert_eq!(listed.body[0]["id"], g["id"]);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn shared_goals_are_ticked_by_joiners_or_managers() {
    run(async {
        let p = people().await;
        let (owner, member) = (&p.gus, &p.gwen);
        let club = club(owner, &[member]).await;
        let g = goal(&owner.browser, &club, "SHARED", &[None, None]).await;
        let (first, second) = (id(&g["items"][0]), id(&g["items"][1]));
        put(&member.browser, &format!("/api/goal-items/{first}/done")).await.problem(403, "GOAL_JOIN_FIRST");
        put(&member.browser, &format!("/api/goals/{}/join", id(&g))).await.status(200);
        let ticked = put(&member.browser, &format!("/api/goal-items/{first}/done")).await;
        ticked.status(200).matches_schema("/api/goal-items/{itemId}/done");
        assert_eq!(ticked.body["items"][0]["tickedBy"]["id"], member.id.as_str());
        assert!(ticked.body["items"][0]["tickedAt"].is_string());
        let managed = put(&owner.browser, &format!("/api/goal-items/{second}/done")).await;
        assert_eq!(managed.status(200).body["myDone"], 2, "a manager ticks without joining");
        let unticked = delete(&owner.browser, &format!("/api/goal-items/{second}/done")).await;
        assert_eq!(unticked.status(200).body["items"][1]["tickedBy"], Value::Null);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn goals_are_checked_featured_ended_and_deleted() {
    run(async {
        let p = people().await;
        let (owner, member) = (&p.gwen, &p.gil);
        let club = club(owner, &[member]).await;
        let b = &owner.browser;
        let create = |body: Value| {
            let path = format!("/api/clubs/{club}/goals");
            async move { b.post(&path, body).await }
        };
        create(json!({"title": " "})).await.problem(400, "GOAL_TITLE");
        create(json!({"title": "t", "kind": "SPRINT"})).await.problem(400, "GOAL_KIND_INVALID");
        create(json!({"title": "t", "kind": "CHALLENGE", "cadence": "HOURLY"}))
            .await
            .problem(400, "GOAL_CADENCE_INVALID");
        create(json!({"title": "t", "progress": "TEAM", "items": [{"title": "i"}]}))
            .await
            .problem(400, "GOAL_PROGRESS_INVALID");
        create(json!({"title": "t", "items": []})).await.problem(400, "GOAL_ITEMS");
        create(json!({"title": "t", "items": [{"title": " "}]})).await.problem(400, "GOAL_ITEM_TITLE");
        create(json!({"title": "t", "description": "x".repeat(1001), "items": [{"title": "i"}]}))
            .await
            .problem(400, "GOAL_DESCRIPTION");

        let a = goal(b, &club, "PERSONAL", &[None]).await;
        let second = goal(b, &club, "PERSONAL", &[None]).await;
        patch(b, &format!("/api/goals/{}", id(&a)), json!({"featured": true})).await.status(200);
        let featured =
            patch(b, &format!("/api/goals/{}", id(&second)), json!({"featured": true, "title": "Read more"})).await;
        featured.status(200).matches_schema("/api/goals/{goalId}");
        assert_eq!(featured.body["title"], "Read more");
        let listed = member.browser.get(&format!("/api/clubs/{club}/goals")).await;
        assert_eq!(listed.body[0]["id"], second["id"]);
        assert_eq!(
            (listed.body[0]["featured"].as_bool(), listed.body[1]["featured"].as_bool()),
            (Some(true), Some(false))
        );
        patch(&member.browser, &format!("/api/goals/{}", id(&a)), json!({"title": "mine"}))
            .await
            .problem(403, "PERMISSION_DENIED");
        patch(b, &format!("/api/goals/{}", id(&a)), json!({"leaderboard": true}))
            .await
            .problem(400, "GOAL_LEADERBOARD_CHALLENGES_ONLY");

        let past = goal(b, &club, "PERSONAL", &[Some("2020-01-01")]).await;
        let late = put(&member.browser, &format!("/api/goal-items/{}/done", id(&past["items"][0]))).await;
        if SETTINGS.mode == Mode::Routed {
            // #1097 (CG-5): a goal ends only by End goal; a due date is a target, so a late finisher still ticks it.
            // Java ended a goal once its last due date passed.
            assert_eq!(past["ended"], false);
            late.status(200);
        } else {
            assert_eq!(past["ended"], true);
            late.problem(422, "GOAL_ENDED");
        }
        let archived = patch(b, &format!("/api/goals/{}", id(&second)), json!({"archived": true})).await;
        archived.status(200);
        assert_eq!(
            (
                archived.body["ended"].as_bool(),
                archived.body["featured"].as_bool(),
                archived.body["archived"].as_bool()
            ),
            (Some(true), Some(false), Some(true))
        );
        let only_archived = member.browser.get(&format!("/api/clubs/{club}/goals?archived=true")).await;
        assert_eq!(only_archived.status(200).body.as_array().map(Vec::len), Some(1));

        delete(&member.browser, &format!("/api/goals/{}", id(&a))).await.problem(403, "PERMISSION_DENIED");
        delete(b, &format!("/api/goals/{}", id(&a))).await.status(204);
        b.get(&format!("/api/goals/{}", id(&a))).await.problem(404, "GOAL_NOT_FOUND");
        put(b, "/api/goal-items/00000000-0000-0000-0000-000000000001/done").await.problem(404, "GOAL_ITEM_NOT_FOUND");
        b.get("/api/goals/not-an-id").await.status_and_code_if_any(400, "INVALID_PARAMETER");
        Client::anonymous()
            .get(&format!("/api/goals/{}", id(&second)))
            .await
            .status_and_code_if_any(401, "SESSION_ENDED");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn challenges_have_check_ins_and_opt_in_leaderboards() {
    run(async {
        let p = people().await;
        let (owner, member, other) = (&p.gil, &p.gus, &p.gwen);
        let club = club(owner, &[member, other]).await;
        let created = owner
            .browser
            .post(&format!("/api/clubs/{club}/goals"), json!({"title": "Code", "kind": "CHALLENGE"}))
            .await;
        created.status(201);
        let g = id(&created.body);
        assert_eq!(
            (created.body["cadence"].as_str(), created.body["challenge"]["recent"].as_array().map(Vec::len)),
            (Some("DAILY"), Some(14))
        );
        let checked = put(&member.browser, &format!("/api/goals/{g}/checkin")).await;
        checked.status(200).matches_schema("/api/goals/{goalId}/checkin");
        let ch = &checked.body["challenge"];
        assert_eq!(
            (ch["checkedIn"].as_bool(), ch["currentStreak"].as_i64(), ch["checkedInCount"].as_i64()),
            (Some(true), Some(1), Some(1))
        );
        assert_eq!(ch["recent"][13]["mark"], "DONE");
        let undone = delete(&member.browser, &format!("/api/goals/{g}/checkin")).await;
        assert_eq!(undone.status(200).body["challenge"]["currentStreak"], 0);

        member.browser.get(&format!("/api/goals/{g}/leaderboard")).await.problem(422, "GOAL_LEADERBOARD_OFF");
        patch(&member.browser, &format!("/api/goals/{g}"), json!({"leaderboard": true}))
            .await
            .problem(403, "PERMISSION_DENIED");
        patch(&owner.browser, &format!("/api/goals/{g}"), json!({"leaderboard": true})).await.status(200);
        put(&member.browser, &format!("/api/goals/{g}/checkin")).await.status(200);
        put(&other.browser, &format!("/api/goals/{g}/join")).await.status(200);
        let board = other.browser.get(&format!("/api/goals/{g}/leaderboard")).await;
        board.status(200).matches_schema("/api/goals/{goalId}/leaderboard");
        assert_eq!(board.body["top"][0]["person"]["id"], member.id.as_str());
        if SETTINGS.mode == Mode::Routed {
            // #1097: my own row shows even at 0 (unranked, and not among those who haven't checked in); Java left it
            // out for someone not on the board
            let me = &board.body["me"];
            assert_eq!((me["me"].as_bool(), me["rank"].clone()), (Some(true), Value::Null), "{}", board.body);
            assert_eq!(me["person"]["id"], other.id.as_str());
            assert_eq!(board.body["notCheckedIn"], 0, "{}", board.body);
        } else {
            assert_eq!(board.body["me"], Value::Null, "they're in the top");
        }
        let hidden = put(&other.browser, &format!("/api/goals/{g}/leaderboard/hidden")).await;
        hidden.status(200).matches_schema("/api/goals/{goalId}/leaderboard/hidden");
        assert_eq!(hidden.body["hidden"], true);
        assert_eq!(hidden.body["top"].as_array().map(Vec::len), Some(1));
        assert_eq!(hidden.body["me"]["rank"], Value::Null);
        let shown = delete(&other.browser, &format!("/api/goals/{g}/leaderboard/hidden")).await;
        assert_eq!(shown.status(200).body["hidden"], false);
        put(&owner.browser, &format!("/api/goals/{g}/leaderboard/hidden")).await.problem(422, "GOAL_NOT_JOINED");

        let plain = goal(&owner.browser, &club, "PERSONAL", &[None]).await;
        put(&member.browser, &format!("/api/goals/{}/checkin", id(&plain))).await.problem(422, "GOAL_NOT_A_CHALLENGE");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn calendars_and_today_follow_what_i_joined() {
    run(async {
        let p = people().await;
        let (owner, member, other) = (&p.gus, &p.gwen, &p.gil);
        let club = club(owner, &[member, other]).await;
        let (soon, later) = (date_in(5), date_in(40));
        let g = goal(&owner.browser, &club, "PERSONAL", &[Some(&soon), Some(&later)]).await;
        let challenge = owner
            .browser
            .post(&format!("/api/clubs/{club}/goals"), json!({"title": "Daily", "kind": "CHALLENGE"}))
            .await;
        let challenge = id(&challenge.status(201).body);
        put(&member.browser, &format!("/api/goals/{}/join", id(&g))).await.status(200);
        put(&member.browser, &format!("/api/goals/{challenge}/join")).await.status(200);

        let today = member.browser.get("/api/me/goals/today").await;
        today.status(200).matches_schema("/api/me/goals/today");
        let mine: Vec<&Value> =
            today.body.as_array().unwrap().iter().filter(|e| e["clubId"] == club.as_str()).collect();
        assert_eq!(mine.len(), 2, "{}", today.body);
        assert_eq!(
            (mine[0]["goalId"].as_str(), mine[0]["kind"].as_str()),
            (Some(challenge.as_str()), Some("CHALLENGE"))
        );
        assert_eq!(
            (mine[1]["itemId"].as_str(), mine[1]["dueOn"].as_str()),
            (g["items"][0]["id"].as_str(), Some(soon.as_str()))
        );

        let range = format!("from={}&to={}", date_in(1), date_in(60));
        let theirs = member.browser.get(&format!("/api/me/goal-deadlines?{range}")).await;
        theirs.status(200).matches_schema("/api/me/goal-deadlines");
        let ours = |v: &Value| v.as_array().unwrap().iter().filter(|d| d["clubId"] == club.as_str()).count();
        assert_eq!(ours(&theirs.body), 2);
        assert_eq!(
            ours(&other.browser.get(&format!("/api/me/goal-deadlines?{range}")).await.body),
            0,
            "they didn't join"
        );
        let club_days = other.browser.get(&format!("/api/clubs/{club}/goal-deadlines?{range}")).await;
        club_days.status(200).matches_schema("/api/clubs/{clubId}/goal-deadlines");
        assert_eq!(club_days.body.as_array().map(Vec::len), Some(2));
        assert!(club_days.body[0]["clubSlug"].is_string());
        member
            .browser
            .get("/api/me/goal-deadlines?from=2026-01-01")
            .await
            .status_and_code_if_any(400, "INVALID_PARAMETER");
        member
            .browser
            .get(&format!("/api/me/goal-deadlines?from=soon&to={later}"))
            .await
            .status_and_code_if_any(400, "INVALID_PARAMETER");
    });
}

/// Rust's events reach Java's listeners: finishing a goal posts the announcement in the club's chat.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn finishing_announces_in_chat_and_earns_badges() {
    run(async {
        let p = people().await;
        let (owner, member, sharer) = (&p.gwen, &p.gil, &p.gus);
        let club = club(owner, &[member, sharer]).await;
        let g = goal(&owner.browser, &club, "PERSONAL", &[Some(&date_in(10))]).await;
        let item = format!("/api/goal-items/{}/done", id(&g["items"][0]));
        if SETTINGS.mode == Mode::Routed {
            // #1097 (CG-6): Rust announces a finish only by its person's choice, made before (the switch, which joins
            // a goal that isn't a challenge) or after (Share). Java announced every finish.
            let on = put(&member.browser, &format!("/api/goals/{}/announce-finishes", id(&g))).await;
            on.status(200);
            assert_eq!(on.body["announceMyFinishes"], true, "{}", on.body);
        }
        put(&member.browser, &item).await.status(200);

        let spaces = member.browser.get(&format!("/api/clubs/{club}/spaces")).await;
        let chat = spaces
            .body
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|s| s["channels"].as_array().into_iter().flatten())
            .find(|ch| ch["type"] == "CHAT")
            .and_then(|ch| ch["id"].as_str())
            .expect("the club's chat channel")
            .to_owned();
        let announced = |who: &'static Person| {
            let chat = chat.clone();
            async move {
                for _ in 0..50 {
                    let messages = who.browser.get(&format!("/api/channels/{chat}/messages")).await;
                    let found = messages.body["items"].as_array().is_some_and(|m| {
                        m.iter().any(|m| m["systemKind"] == "GOAL_FINISHED" && m["author"]["id"] == who.id.as_str())
                    });
                    if found {
                        return true;
                    }
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
                false
            }
        };
        assert!(announced(member).await, "the chat announcement of the finished goal");
        if SETTINGS.mode == Mode::Routed {
            put(&sharer.browser, &item).await.status(200);
            let posted = sharer.browser.post(&format!("/api/goals/{}/finish/share", id(&g)), json!({})).await;
            posted.status(204);
            assert!(announced(sharer).await, "a finish shared after the fact");
        }

        let theirs = owner.browser.get(&format!("/api/users/{}/badges", member.id)).await;
        theirs.status(200).matches_schema("/api/users/{userId}/badges");
        assert_eq!(theirs.body["shown"], Value::Null, "only told to themselves");
        let kinds = |v: &Value| -> Vec<String> {
            v["badges"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|b| b["clubId"] == club.as_str())
                .map(|b| b["kind"].as_str().unwrap().to_owned())
                .collect()
        };
        let mut earned = kinds(&theirs.body);
        earned.sort();
        assert_eq!(earned, ["EARLY_BIRD", "FIRST_FINISH"]);
        let hidden = put_json(&member.browser, "/api/me/badges/settings", json!({"shown": false})).await;
        hidden.status(200).matches_schema("/api/me/badges/settings");
        assert_eq!(hidden.body["shown"], false);
        let while_hidden = kinds(&owner.browser.get(&format!("/api/users/{}/badges", member.id)).await.body);
        assert_eq!(while_hidden, Vec::<String>::new());
        put_json(&member.browser, "/api/me/badges/settings", json!({"shown": true})).await.status(200);

        // #1092: a club's badges don't name it, or its goal, to someone outside it (open or not, as the profile's list).
        let stranger = person("gbx").await;
        let outside = stranger.browser.get(&format!("/api/users/{}/badges", member.id)).await;
        outside.status(200).matches_schema("/api/users/{userId}/badges");
        let badges = outside.body["badges"].as_array().cloned().unwrap_or_default();
        assert!(badges.iter().all(|b| b["clubId"] != club.as_str()), "{}", outside.body);
        assert!(
            badges
                .iter()
                .filter(|b| b["clubId"].is_null() && b["clubName"].is_null() && b["goalTitle"].is_null())
                .count()
                >= 2
        );
        let inside = owner.browser.get(&format!("/api/users/{}/badges", member.id)).await;
        assert_eq!(kinds(&inside.body).len(), 2, "a member still sees it named");

        let clubs_only = Client::token(&member.token(&["clubs:read"]).await);
        clubs_only
            .get(&format!("/api/users/{}/badges", owner.id))
            .await
            .status_and_code_if_any(403, "INSUFFICIENT_SCOPE");
        clubs_only.get("/api/me/goals/today").await.status(200);
    });
}

async fn put_json(who: &Client, path: &str, body: Value) -> Answer {
    who.put(path, body).await
}

/// Java's events reach Rust: someone who leaves the club leaves its goals.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn someone_who_leaves_the_club_leaves_its_goals() {
    run(async {
        let p = people().await;
        let (owner, other) = (&p.gil, &p.gus);
        let club = club(owner, &[other]).await;
        let g = goal(&owner.browser, &club, "PERSONAL", &[None]).await;
        put(&other.browser, &format!("/api/goals/{}/join", id(&g))).await.status(200);
        delete(&other.browser, &format!("/api/clubs/{club}/members/me")).await.status(204);
        other.browser.get(&format!("/api/goals/{}", id(&g))).await.problem(403, "GOALS_MEMBERS_ONLY");
        let mut joiners = None;
        for _ in 0..50 {
            joiners = owner.browser.get(&format!("/api/goals/{}", id(&g))).await.body["joiners"].as_i64();
            if joiners == Some(0) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        assert_eq!(joiners, Some(0), "their join goes, a moment later");
    });
}
