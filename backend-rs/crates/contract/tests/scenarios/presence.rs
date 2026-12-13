//! Presence and status (social's `PresenceController`), moving in E61-S05.

use contract::{Cast, Client, cast, person, run};

/// U-153 A (#1110): presence shows only to friends and people in a shared club, so the cast shares one (made once).
async fn together(c: &Cast) {
    static CLUB: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();
    let others = [&c.rui, &c.eva];
    CLUB.get_or_init(|| crate::goals::club(&c.ana, &others)).await;
}
use serde_json::json;

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn heartbeats_make_people_online_or_away_and_silence_offline() {
    run(async {
        let c = cast().await;
        together(c).await;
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

        // A stranger (no friendship, no shared club) sees Ana offline, with nothing more.
        let stranger = person("prs").await;
        let theirs = stranger.browser.get(&format!("/api/presence?userIds={}", c.ana.id)).await;
        assert_eq!((theirs.body[0]["state"].as_str(), theirs.body[0]["text"].is_null()), (Some("OFFLINE"), true));

        // "Show my status" off: Ana looks offline to Eva too, until it's back on.
        let shown = c.ana.browser.get("/api/me/show-status").await;
        assert_eq!(shown.status(200).body, json!({"show": true}));
        c.ana.browser.put("/api/me/show-status", json!({"show": false})).await.status(200);
        let off = c.eva.browser.get(&path).await;
        assert_eq!(off.body[0]["state"], "OFFLINE", "{}", off.body);
        let back = c.ana.browser.put("/api/me/show-status", json!({"show": true})).await;
        assert_eq!(back.status(200).body, json!({"show": true}));
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_custom_status_shows_and_busy_ends_by_itself() {
    run(async {
        let c = cast().await;
        together(c).await;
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
        // #1190 (FC-10): others see when Busy ends, to say "Busy until …".
        assert_eq!(seen.body[0]["busyUntil"], set.body["busyUntil"], "{}", seen.body);

        let hour = c.rui.browser.put("/api/me/status", json!({"mode": "BUSY", "duration": "UNTIL_TURNED_OFF"})).await;
        assert!(hour.status(200).body["busyUntil"].is_null(), "{}", hour.body);
        let seen = c.ana.browser.get(&format!("/api/presence?userIds={}", c.rui.id)).await;
        assert!(seen.body[0]["busyUntil"].is_null(), "until turned off: no end: {}", seen.body);
        c.rui.browser.put("/api/me/status", json!({"mode": "AUTO"})).await.status(200);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn invisible_people_look_offline_without_their_status() {
    run(async {
        let c = cast().await;
        together(c).await;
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
        // Spring's own 400s have no code (W2); Rust adds INVALID_PARAMETER.
        b.get("/api/presence").await.status_and_code_if_any(400, "INVALID_PARAMETER");
        b.get("/api/presence?userIds=7").await.status_and_code_if_any(400, "INVALID_PARAMETER");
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

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn nothing_shows_across_a_block_either_way() {
    run(async {
        let c = cast().await;
        together(c).await;
        for p in [&c.ana, &c.eva] {
            p.browser.put("/api/me/status", json!({"mode": "AUTO", "text": "around"})).await.status(200);
            p.browser.put("/api/me/presence", json!({"active": true})).await.status(204);
        }
        let seen_by = |viewer: &'static contract::Person, other: &'static contract::Person| async move {
            let seen = viewer.browser.get(&format!("/api/presence?userIds={}", other.id)).await;
            seen.status(200);
            (seen.body[0]["state"].as_str().unwrap_or("?").to_owned(), seen.body[0]["text"].clone())
        };
        assert_eq!(seen_by(&c.ana, &c.eva).await.0, "ONLINE");
        c.eva.browser.send(reqwest::Method::PUT, &format!("/api/me/blocks/{}", c.ana.id), None).await.status(204);
        let blocked = async {
            assert_eq!(seen_by(&c.ana, &c.eva).await, ("OFFLINE".to_owned(), serde_json::Value::Null), "the blocked");
            assert_eq!(seen_by(&c.eva, &c.ana).await, ("OFFLINE".to_owned(), serde_json::Value::Null), "the blocker");
            let active = c.ana.browser.get("/api/presence/active").await;
            assert!(!active.status(200).body.to_string().contains(&c.eva.id), "{}", active.body);
        };
        blocked.await;
        c.eva.browser.send(reqwest::Method::DELETE, &format!("/api/me/blocks/{}", c.ana.id), None).await.status(204);
        assert_eq!(seen_by(&c.ana, &c.eva).await.0, "ONLINE");
        for p in [&c.ana, &c.eva] {
            p.browser.put("/api/me/status", json!({"mode": "AUTO"})).await.status(200);
        }
    });
}

/// A 1×1 PNG: what a cropped profile picture upload looks like to the API.
pub(crate) const PNG: [u8; 70] = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49,
    0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xd0, 0xca, 0xbf, 0xf2, 0x1f, 0x00, 0x04, 0xa1, 0x02, 0x6d, 0x28, 0x41, 0x58,
    0xfa, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

/// "Around now" lists people with their summary, as the People view shows them: an uploaded picture's link must
/// work wherever the list comes from.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn people_around_now_come_with_their_names_and_pictures() {
    run(async {
        let c = cast().await;
        together(c).await;
        let rui = &c.rui;
        let picture = upload_picture(&rui.browser).await;
        rui.browser.put("/api/me/status", json!({"mode": "AUTO"})).await.status(200);
        rui.browser.put("/api/me/presence", json!({"active": true})).await.status(204);

        let active = c.ana.browser.get("/api/presence/active").await;
        active.status(200).matches_schema("/api/presence/active");
        let entry = active
            .body
            .as_array()
            .and_then(|a| a.iter().find(|p| p["person"]["id"] == rui.id.as_str()))
            .unwrap_or_else(|| panic!("Rui is around: {}", active.body))
            .clone();
        assert_eq!(entry["person"]["login"], rui.username.as_str(), "{entry}");
        assert!(entry["person"]["displayName"].as_str().is_some_and(|n| n.starts_with("Harness rui")), "{entry}");
        assert_eq!(entry["person"]["avatarUrl"], picture.as_str(), "{entry}");
        assert_eq!(entry["presence"]["state"], "ONLINE", "{entry}");
        let ids: Vec<&str> =
            active.body.as_array().into_iter().flatten().filter_map(|p| p["person"]["id"].as_str()).collect();
        assert!(!ids.contains(&c.ana.id.as_str()), "I'm not listed to myself");

        let fetched = reqwest::get(&picture).await.expect("the picture's link");
        assert_eq!(fetched.status(), 200, "{picture}");
        assert_eq!(fetched.bytes().await.expect("its bytes").as_ref(), PNG.as_slice());
    });
}

/// Uploads [`PNG`] for that purpose, the way the app does (a slot, the file straight to storage, then complete), and
/// returns its media id.
pub(crate) async fn upload(browser: &Client, purpose: &str) -> String {
    let slot = browser
        .post(
            "/api/media/uploads",
            json!({"contentType": "image/png", "fileName": "me.png", "purpose": purpose, "sizeBytes": PNG.len()}),
        )
        .await;
    slot.status(201);
    let url = slot.body["uploadUrl"].as_str().expect("an upload link");
    let mut put = contract::plain_client().put(url).body(PNG.to_vec());
    for (name, values) in slot.body["headers"].as_object().into_iter().flatten() {
        for value in values.as_array().into_iter().flatten().filter_map(|v| v.as_str()) {
            put = put.header(name, value);
        }
    }
    let stored = put.send().await.expect("the upload");
    assert!(stored.status().is_success(), "storage took the upload: {}", stored.status());
    let media = slot.body["mediaId"].as_str().expect("its id").to_owned();
    browser.post(&format!("/api/media/{media}/complete"), json!({})).await.status(200);
    media
}

/// Uploads [`PNG`] as this person's picture and returns its link.
async fn upload_picture(browser: &Client) -> String {
    let media = upload(browser, "PROFILE_PICTURE").await;
    let mine = browser.post("/api/me/picture/upload", json!({"mediaId": media})).await;
    mine.status(200);
    assert_eq!(mine.body["source"], "UPLOAD", "{}", mine.body);
    mine.body["url"].as_str().expect("the picture's link").to_owned()
}
