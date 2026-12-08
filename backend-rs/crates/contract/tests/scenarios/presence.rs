//! Presence and status (social's `PresenceController`), moving in E61-S05.

use contract::{Client, cast, run};
use serde_json::json;

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn heartbeats_make_people_online_or_away_and_silence_offline() {
    run(async {
        let c = cast().await;
        c.ana.browser.put("/api/me/status", json!({"mode": "AUTO"})).await.status(200);
        c.rui.browser.put("/api/me/status", json!({"mode": "AUTO"})).await.status(200);
        c.ana.browser.put("/api/me/presence", json!({"active": true})).await.status(204);
        c.rui.browser.put("/api/me/presence", json!({"active": false})).await.status(204);
        let path = format!("/api/presence?userIds={},{},{}", c.ana.id, c.rui.id, c.eva.id);
        let seen = c.eva.browser.get(&path).await;
        seen.status(200).matches_schema("/api/presence");
        let state = |i: usize| seen.body[i]["state"].as_str().unwrap_or("?").to_owned();
        // Eva hasn't sent a heartbeat in this run, but a rerun on the same stack might have one within 150 s: only
        // Ana's and Rui's states are this run's own.
        assert_eq!((state(0), state(1)), ("ONLINE".to_owned(), "AWAY".to_owned()), "{}", seen.body);
        assert_eq!(seen.body[0]["userId"], c.ana.id.as_str());
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_custom_status_shows_and_busy_ends_by_itself() {
    run(async {
        let c = cast().await;
        let set = c.rui.browser.put("/api/me/status", json!({"mode": "BUSY", "text": "Exams", "emoji": "📚"})).await;
        set.status(200).matches_schema("/api/me/status");
        assert_eq!((set.body["mode"].as_str(), set.body["text"].as_str()), (Some("BUSY"), Some("Exams")));
        assert!(set.body["busyUntil"].is_string(), "Busy defaults to the next 4 a.m.: {}", set.body);

        let mine = c.rui.browser.get("/api/me/status").await;
        mine.status(200).matches_schema("/api/me/status");
        assert_eq!(mine.body["emoji"], "📚");

        c.rui.browser.put("/api/me/presence", json!({"active": true})).await.status(204);
        let seen = c.ana.browser.get(&format!("/api/presence?userIds={}", c.rui.id)).await;
        assert_eq!((seen.body[0]["state"].as_str(), seen.body[0]["text"].as_str()), (Some("BUSY"), Some("Exams")));

        let hour = c.rui.browser.put("/api/me/status", json!({"mode": "BUSY", "duration": "UNTIL_TURNED_OFF"})).await;
        assert!(hour.status(200).body["busyUntil"].is_null(), "{}", hour.body);
        c.rui.browser.put("/api/me/status", json!({"mode": "AUTO"})).await.status(200);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn invisible_people_look_offline_without_their_status() {
    run(async {
        let c = cast().await;
        c.eva.browser.put("/api/me/status", json!({"mode": "INVISIBLE", "text": "secret"})).await.status(200);
        c.eva.browser.put("/api/me/presence", json!({"active": true})).await.status(204);
        let seen = c.ana.browser.get(&format!("/api/presence?userIds={}", c.eva.id)).await;
        seen.status(200).matches_schema("/api/presence");
        assert_eq!(seen.body[0]["state"], "OFFLINE");
        assert!(seen.body[0]["text"].is_null(), "{}", seen.body);
        let active = c.ana.browser.get("/api/presence/active").await;
        active.status(200).matches_schema("/api/presence/active");
        let ids: Vec<&str> = active
            .body
            .as_array()
            .map(|a| a.iter().filter_map(|p| p["person"]["id"].as_str()).collect())
            .unwrap_or_default();
        assert!(!ids.contains(&c.eva.id.as_str()), "the invisible aren't listed as active");
        c.eva.browser.put("/api/me/status", json!({"mode": "AUTO"})).await.status(200);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn statuses_are_checked() {
    run(async {
        let b = &cast().await.ana.browser;
        b.put("/api/me/status", json!({"mode": "LOUD"})).await.problem(400, "STATUS_MODE_INVALID");
        b.put("/api/me/status", json!({"mode": "AUTO", "emoji": "ab"})).await.problem(400, "STATUS_EMOJI_INVALID");
        b.put("/api/me/status", json!({"mode": "AUTO", "text": "x".repeat(81)}))
            .await
            .problem(400, "STATUS_TEXT_TOO_LONG");
        b.put("/api/me/status", json!({"mode": "BUSY", "duration": "FOREVER"}))
            .await
            .problem(400, "BUSY_DURATION_INVALID");
        let fine = b.put("/api/me/status", json!({"mode": "AUTO", "text": "x".repeat(80)})).await;
        fine.status(200);
        b.put("/api/me/status", json!({})).await.status(200).matches_schema("/api/me/status");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_typing_indicator_setting_round_trips() {
    run(async {
        let b = &cast().await.ana.browser;
        let off = b.put("/api/me/typing", json!({"show": false})).await;
        assert_eq!(off.status(200).body, json!({"show": false}));
        assert_eq!(b.get("/api/me/typing").await.status(200).body, json!({"show": false}));
        assert_eq!(b.put("/api/me/typing", json!({"show": true})).await.status(200).body, json!({"show": true}));
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn presence_needs_a_session() {
    run(async {
        let nobody = Client::anonymous();
        nobody.get("/api/presence/active").await.status_and_code_if_any(401, "UNAUTHENTICATED");
        nobody.get("/api/me/typing").await.status_and_code_if_any(401, "UNAUTHENTICATED");
    });
}
