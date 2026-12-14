//! What leaving a club removes (E81-S15, #985): my upcoming answers to its events and the goals I have something in,
//! counted before I go. Only in Rust (the calendar and goals moved), so not in the Java-only run.

use std::time::Duration;

use contract::{Mode, SETTINGS, person, run};
use reqwest::Method;
use serde_json::{Value, json};

use crate::calendar::at;
use crate::goals::club;

async fn counts(who: &contract::Client, club: &str) -> (Value, Value) {
    let rsvps = who.get(&format!("/api/clubs/{club}/my-upcoming-rsvps")).await;
    rsvps.status(200);
    let goals = who.get(&format!("/api/clubs/{club}/my-goal-progress")).await;
    goals.status(200);
    (rsvps.body, goals.body)
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn leaving_says_how_many_answers_and_goals_go() {
    if SETTINGS.mode == Mode::Java {
        return;
    }
    run(async {
        let (owner, member) = (person("lea").await, person("leo").await);
        let club = club(&owner, &[&member]).await;
        let (none_rsvps, none_goals) = counts(&member.browser, &club).await;
        assert_eq!(
            (none_rsvps, none_goals),
            (json!({"count": 0, "first": [], "hostedCount": 0, "hosted": []}), json!({"count": 0, "first": []}))
        );

        // Two events I answered, one I declined, one cancelled; a goal I joined and one I didn't.
        let spaces = owner.browser.get(&format!("/api/clubs/{club}/spaces")).await;
        let space = spaces.body[0]["id"].as_str().expect("a space").to_owned();
        let mut events = Vec::new();
        for (title, hours) in [("Later", 72), ("Sooner", 48), ("Declined", 24), ("Called off", 30)] {
            let made = owner
                .browser
                .post(
                    &format!("/api/clubs/{club}/events"),
                    json!({"spaceId": space, "title": title, "startsAt": at(hours), "endsAt": at(hours + 1)}),
                )
                .await;
            made.status(201);
            events.push(made.body["id"].as_str().expect("an event").to_owned());
        }
        let answers = ["GOING", "INTERESTED", "NOT_GOING", "GOING"];
        for (event, answer) in events.iter().zip(answers) {
            let rsvp = member.browser.put(&format!("/api/events/{event}/rsvp"), json!({"status": answer})).await;
            rsvp.status(200);
        }
        owner.browser.post(&format!("/api/events/{}/cancel", events[3]), json!({})).await.status(200);
        let goal = |title: &str| json!({"title": title, "kind": "MILESTONES", "progress": "PERSONAL", "items": [{"title": "One"}]});
        let joined = owner.browser.post(&format!("/api/clubs/{club}/goals"), goal("Run 5k")).await;
        joined.status(201);
        owner.browser.post(&format!("/api/clubs/{club}/goals"), goal("Not mine")).await.status(201);
        let joined = joined.body["id"].as_str().expect("a goal").to_owned();
        member.browser.send(Method::PUT, &format!("/api/goals/{joined}/join"), None).await.status(200);

        let (rsvps, goals) = counts(&member.browser, &club).await;
        assert_eq!(rsvps["count"], 2, "{rsvps}");
        let titles: Vec<&str> =
            rsvps["first"].as_array().into_iter().flatten().filter_map(|r| r["title"].as_str()).collect();
        assert_eq!(titles, ["Sooner", "Later"], "soonest first");
        assert_eq!(
            (rsvps["first"][0]["status"].clone(), rsvps["first"][1]["status"].clone()),
            (json!("INTERESTED"), json!("GOING"))
        );
        assert_eq!(goals, json!({"count": 1, "first": [{"goalId": joined, "title": "Run 5k"}]}));
        let (owners_rsvps, _) = counts(&owner.browser, &club).await;
        assert_eq!(owners_rsvps["count"], 0, "someone else's answers aren't mine");

        // Once I've left, they're gone (a moment later: the event reaches both areas).
        member.browser.delete(&format!("/api/clubs/{club}/members/me")).await.status(204);
        let mut after = (Value::Null, Value::Null);
        for _ in 0..50 {
            after = counts(&member.browser, &club).await;
            if after.0["count"] == 0 && after.1["count"] == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        assert_eq!((after.0["count"].clone(), after.1["count"].clone()), (json!(0), json!(0)), "{after:?}");
    });
}
