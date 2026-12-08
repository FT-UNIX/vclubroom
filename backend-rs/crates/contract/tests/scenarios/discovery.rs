//! The public directory and landing page (Java's `PublicDirectoryController`) and a club's timeline (Java's
//! `TimelineController`), moving in E61-S07. Both are read models filled by the clubs' events a moment after the
//! change, so the scenarios wait for them. Public answers may be up to 10 s old (nginx's micro-cache), so a scenario
//! asks a new URL for what it expects to have changed.

use std::time::Duration;

use contract::{Answer, Client, Person, RUN, person, run};
use serde_json::Value;
use tokio::sync::OnceCell;

use crate::goals::club;

struct People {
    dora: Person,
    dex: Person,
}

static PEOPLE: OnceCell<People> = OnceCell::const_new();

async fn people() -> &'static People {
    PEOPLE.get_or_init(|| async { People { dora: person("dora").await, dex: person("dex").await } }).await
}

/// Asks `path` (with a counter, so the micro-cache never answers) until `done` accepts the answer, for 20 s.
async fn eventually(who: &Client, path: &str, done: impl Fn(&Answer) -> bool) -> Answer {
    let join = if path.contains('?') { '&' } else { '?' };
    for attempt in 0..100 {
        let answer = who.get(&format!("{path}{join}attempt={attempt}")).await;
        if done(&answer) {
            return answer;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    panic!("{path}: never as expected");
}

fn names(page: &Value) -> Vec<&str> {
    page["items"].as_array().into_iter().flatten().filter_map(|c| c["name"].as_str()).collect()
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_directory_lists_a_club_once_it_is_approved() {
    run(async {
        let p = people().await;
        let anyone = Client::anonymous();
        let categories = anyone.get("/api/public/categories").await;
        categories.status(200).matches_schema("/api/public/categories");
        assert_eq!(categories.body.as_array().map(Vec::len), Some(9), "{}", categories.body);
        assert_eq!(categories.body[0], "Tech");

        let id = club(&p.dora, &[&p.dex]).await;
        let mine = p.dora.browser.get(&format!("/api/clubs/{id}")).await;
        let (slug, name) = (mine.body["slug"].as_str().expect("a slug"), mine.body["name"].as_str().expect("a name"));

        // The card: both members counted, the club open.
        let profile_path = format!("/api/public/clubs/{slug}");
        let profile = eventually(&anyone, &profile_path, |a| {
            a.status.as_u16() == 200 && a.body["memberCount"] == 2 && a.body["joinPolicy"] == "OPEN"
        })
        .await;
        profile.matches_schema("/api/public/clubs/{slug}");
        assert_eq!((profile.body["clubId"].as_str(), profile.body["name"].as_str()), (Some(id.as_str()), Some(name)));
        assert_eq!((profile.body["status"].as_str(), profile.body["currentEra"].as_i64()), (Some("ACTIVE"), Some(1)));
        assert!(profile.body["foundedAt"].is_string(), "{}", profile.body);
        anyone.get("/api/public/clubs/no-such-club-anywhere").await.problem(404, "CLUB_NOT_FOUND");

        // The directory: found by its name, this run's clubs only.
        let search = format!("/api/public/clubs?q={}&status=ALL&sort=name&size=50", *RUN);
        let found = eventually(&anyone, &search, |a| names(&a.body).contains(&name)).await;
        found.status(200).matches_schema("/api/public/clubs");
        assert_eq!((found.body["page"].as_i64(), found.body["size"].as_i64()), (Some(0), Some(50)));
        let sorted = names(&found.body);
        assert!(sorted.windows(2).all(|w| w[0] <= w[1]), "by name: {sorted:?}");
        let small = anyone.get(&format!("/api/public/clubs?q={}&size=1&page=0&sort=nonsense", *RUN)).await;
        small.status(200);
        assert_eq!(small.body["items"].as_array().map(Vec::len), Some(1), "an unknown sort is the default");
        assert!(small.body["totalElements"].as_i64() >= Some(1));
        let elsewhere = anyone.get(&format!("/api/public/clubs?q={}&category=Tech", *RUN)).await;
        assert!(!names(&elsewhere.body).contains(&name), "the clubs are in Culture");
        anyone.get("/api/public/clubs?status=SOMETIMES").await.status_and_code_if_any(400, "INVALID_PARAMETER");
        anyone.get("/api/public/clubs?page=first").await.status_and_code_if_any(400, "INVALID_PARAMETER");

        let landing = anyone.get("/api/public/landing").await;
        landing.status(200).matches_schema("/api/public/landing");
        let categories: Vec<&str> =
            landing.body["categories"].as_array().into_iter().flatten().filter_map(|c| c["name"].as_str()).collect();
        assert_eq!(categories.len(), 9, "every category, in order: {categories:?}");
        assert!(landing.body["stats"]["activeClubs"].as_i64() >= Some(1));
        assert!(landing.body["mostActive"].as_array().is_some_and(|l| l.len() <= 6));
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_club_s_timeline_starts_with_its_request_founding_and_owner() {
    run(async {
        let p = people().await;
        let id = club(&p.dex, &[&p.dora]).await;
        let path = format!("/api/clubs/{id}/timeline");
        let all =
            eventually(&p.dora.browser, &path, |a| a.body["items"].as_array().is_some_and(|l| l.len() >= 3)).await;
        all.status(200).matches_schema("/api/clubs/{clubId}/timeline");
        let kinds: Vec<&str> =
            all.body["items"].as_array().into_iter().flatten().filter_map(|e| e["type"].as_str()).collect();
        assert_eq!(kinds, ["OWNER_ADDED", "FOUNDED", "CREATION_REQUESTED"], "newest first: {}", all.body);
        let owner = &all.body["items"][0];
        assert_eq!((owner["era"].as_i64(), owner["subject"]["id"].as_str()), (Some(1), Some(p.dex.id.as_str())));
        assert_eq!(owner["data"]["reason"], "FOUNDER");
        assert_eq!(all.body["items"][2]["era"], 0, "requested before the first era");
        assert_eq!(all.body["nextCursor"], Value::Null);

        // A page at a time.
        let first = p.dora.browser.get(&format!("{path}?limit=2")).await;
        assert_eq!(first.body["items"].as_array().map(Vec::len), Some(2));
        let cursor = first.body["nextCursor"].as_str().expect("a next page");
        let second = p.dora.browser.get(&format!("{path}?limit=2&cursor={cursor}")).await;
        assert_eq!(
            (second.body["items"][0]["type"].as_str(), &second.body["nextCursor"]),
            (Some("CREATION_REQUESTED"), &Value::Null)
        );
        p.dora.browser.get(&format!("{path}?cursor=not-a-cursor")).await.problem(400, "INVALID_CURSOR");
        p.dora
            .browser
            .get("/api/clubs/00000000-0000-0000-0000-000000000000/timeline")
            .await
            .problem(404, "CLUB_NOT_FOUND");
        Client::anonymous().get(&path).await.status(401);
    });
}
