//! Notifications and email (notification's controllers and `EmailDispatchJob`), moving in E61-S08. A Java listener
//! decides what to say and to whom; the Rust worker tells people (blocks, Busy, preferences, the rows, the live push);
//! the mail role sends the emails, to Mailpit here. Both modes run the same backends behind the routes, so the
//! inbox reads the same either way.

use std::time::Duration;

use contract::{Mode, Person, SETTINGS, person, run};
use serde_json::{Value, json};

/// The inbox's items of one type, waiting up to 20 seconds for the worker to tell them.
async fn arrived(who: &Person, kind: &str) -> Vec<Value> {
    for _ in 0..40 {
        let inbox = who.browser.get("/api/notifications?limit=50").await;
        inbox.status(200);
        let items: Vec<Value> = inbox.body["items"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|i| i["type"] == kind)
            .collect();
        if !items.is_empty() {
            return items;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Vec::new()
}

/// Mailpit's messages to this address, waiting up to 30 seconds for the first: (subject, from, text).
/// The emails to `address` (subject, from, text), waiting up to 30 s until one whose subject starts with `subject`
/// is among them: someone may get other mail first (a race the java run lost, #407), so the first email isn't enough.
/// Every email to `address`, once one whose subject `wanted` accepts has arrived (or after 30 s, what came).
async fn emails_to(address: &str, wanted: impl Fn(&str) -> bool) -> Vec<(String, String, String)> {
    let Some(mailpit) = SETTINGS.mailpit.clone() else { return Vec::new() };
    let http = reqwest::Client::new();
    let mut last = Vec::new();
    for _ in 0..60 {
        let search = mailpit.join(&format!("api/v1/search?query=to:{address}")).expect("a Mailpit URL");
        let found: Value = http.get(search).send().await.expect("Mailpit answers").json().await.expect("JSON");
        let messages = found["messages"].as_array().cloned().unwrap_or_default();
        if !messages.is_empty() {
            let mut out = Vec::new();
            for m in messages {
                let id = m["ID"].as_str().expect("a message id");
                let full: Value = http
                    .get(mailpit.join(&format!("api/v1/message/{id}")).expect("a Mailpit URL"))
                    .send()
                    .await
                    .expect("Mailpit answers")
                    .json()
                    .await
                    .expect("JSON");
                let from = format!(
                    "{} <{}>",
                    full["From"]["Name"].as_str().unwrap_or(""),
                    full["From"]["Address"].as_str().unwrap_or("")
                );
                out.push((
                    full["Subject"].as_str().unwrap_or("").to_owned(),
                    from,
                    // Mail's line endings are CRLF.
                    full["Text"].as_str().unwrap_or("").replace("\r\n", "\n"),
                ));
            }
            if out.iter().any(|(s, ..)| wanted(s)) {
                return out;
            }
            last = out;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    last
}

fn email_of(p: &Person) -> String {
    format!("{}@harness.invalid", p.username)
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_friend_request_reaches_the_inbox_and_reads_away() {
    run(async {
        let (sender, recipient) = (person("nfa").await, person("nfb").await);
        sender.browser.post("/api/me/friend-requests", json!({"userId": recipient.id})).await.status(200);
        let items = arrived(&recipient, "FRIEND_REQUEST_RECEIVED").await;
        assert_eq!(items.len(), 1, "told once");
        let item = &items[0];
        assert_eq!(item["read"], false);
        assert!(item["title"].as_str().unwrap_or("").ends_with("sent you a friend request"), "{item}");
        let inbox = recipient.browser.get("/api/notifications").await;
        inbox.status(200).matches_schema("/api/notifications");

        let count = recipient.browser.get("/api/notifications/unread-count").await;
        count.status(200).matches_schema("/api/notifications/unread-count");
        assert!(count.body["count"].as_i64().unwrap_or(0) >= 1);
        let id = item["id"].as_str().expect("an id");
        recipient.browser.post(&format!("/api/notifications/{id}/read"), json!({})).await.status(204);
        // Someone else's id changes nothing, and says nothing either.
        sender.browser.post(&format!("/api/notifications/{id}/read"), json!({})).await.status(204);
        let unread = recipient.browser.get("/api/notifications?unreadOnly=true").await;
        unread.status(200);
        assert!(unread.body["items"].as_array().is_some_and(|i| i.iter().all(|n| n["id"] != id)));
        recipient.browser.post("/api/notifications/read-all", json!({})).await.status(204);
        assert_eq!(recipient.browser.get("/api/notifications/unread-count").await.body["count"], 0);
        recipient.browser.get("/api/notifications?cursor=not-a-cursor").await.problem(400, "INVALID_CURSOR");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn preferences_change_by_type_and_by_area_and_security_alerts_are_not_offered() {
    run(async {
        let me = person("npr").await;
        let form = me.browser.get("/api/me/notification-preferences").await;
        form.status(200).matches_schema("/api/me/notification-preferences");
        let types: Vec<&str> =
            form.body.as_array().expect("a list").iter().filter_map(|p| p["type"].as_str()).collect();
        assert!(types.contains(&"NEW_POST") && !types.contains(&"SIGN_IN_METHOD_CHANGED"), "{types:?}");

        let saved = me
            .browser
            .put("/api/me/notification-preferences", json!([{"type": "NEW_POST", "inApp": false, "email": true}]))
            .await;
        saved.status(200).matches_schema("/api/me/notification-preferences");
        let new_post = saved.body.as_array().expect("a list").iter().find(|p| p["type"] == "NEW_POST").cloned();
        assert_eq!(
            new_post.as_ref().map(|p| (p["inApp"].clone(), p["email"].clone())),
            Some((json!(false), json!(true)))
        );

        let events = me.browser.put("/api/me/notification-preferences/groups/EVENTS", json!({"email": false})).await;
        events.status(200);
        assert!(
            events
                .body
                .as_array()
                .expect("a list")
                .iter()
                .filter(|p| p["group"] == "EVENTS")
                .all(|p| p["email"] == false),
            "{}",
            events.body
        );
        me.browser.put("/api/me/notification-preferences/groups/events", json!({})).await.status(400);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn emails_go_out_as_club_news_or_about_a_request() {
    run(async {
        if SETTINGS.mailpit.is_none() {
            return;
        }
        // Support: an email-only receipt for my own request, from Clubroom as every email, its subject the bare title
        // (HR-8, #598 F2).
        let reporter = person("nsu").await;
        reporter
            .browser
            .post(
                "/api/support/tickets",
                json!({"type": "QUESTION", "title": "Harness question", "description": "Does email work?"}),
            )
            .await
            .status(201);
        let receipt = |s: &str| s.starts_with("[Clubroom] We got your request T-"); // AO-5
        let mails = emails_to(&email_of(&reporter), receipt).await;
        let support = mails
            .iter()
            .find(|(subject, ..)| receipt(subject))
            .unwrap_or_else(|| panic!("a support email; got {mails:?}"));
        assert!(!support.1.contains("support@"), "from Clubroom's address: {support:?}");
        assert!(
            support.2.starts_with(
                "We got your request \"Harness question\". We'll tell you here and in Clubroom when the team answers.\n"
            ),
            "{support:?}"
        );
        assert!(
            support.2.contains("\n--\nReplies to this email aren't read. Answer on the request page: "),
            "{support:?}"
        );

        // Club news: a friend request, once its email is switched on.
        let (sender, recipient) = (person("nma").await, person("nmb").await);
        recipient
            .browser
            .put(
                "/api/me/notification-preferences",
                json!([{"type": "FRIEND_REQUEST_RECEIVED", "inApp": true, "email": true}]),
            )
            .await
            .status(200);
        sender.browser.post("/api/me/friend-requests", json!({"userId": recipient.id})).await.status(200);
        // Not just any "[Clubroom] " email: the account's own setup (its first password, #1267) sends a security one.
        let friend_request = |s: &str| s.starts_with("[Clubroom] ") && s.ends_with("sent you a friend request");
        let mails = emails_to(&email_of(&recipient), friend_request).await;
        let news = mails.iter().find(|(subject, ..)| friend_request(subject)).unwrap_or_else(|| panic!("{mails:?}"));
        assert!(
            news.2.contains("Choose which emails you get: ") && news.2.contains("/settings/notifications"),
            "{news:?}"
        );
    });
}

/// Push (E46-S01, only in Rust, so not in the Java-only run): the key route, a device's life, and push in the
/// preferences. The device is removed at once and nobody is notified meanwhile, so nothing is posted to a real push
/// service.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn push_devices_and_choices() {
    if SETTINGS.mode == Mode::Java {
        return;
    }
    run(async {
        let me = person("npu").await;
        let key = contract::Client::anonymous().get("/api/public/push/key").await;
        let configured = key.status.as_u16() == 200;
        if configured {
            let public = key.body["publicKey"].as_str().expect("a key");
            assert_eq!(public.len(), 87, "a P-256 point, base64url: {public}");
        } else {
            key.problem(404, "PUSH_UNAVAILABLE");
        }

        let form = me.browser.get("/api/me/notification-preferences").await;
        form.status(200);
        let rows = form.body.as_array().expect("a list");
        let comment = rows.iter().find(|p| p["type"] == "NEW_COMMENT").expect("NEW_COMMENT");
        assert_eq!((comment["push"].clone(), comment["pushable"].clone()), (json!(true), json!(true)));
        let saved = me
            .browser
            .put(
                "/api/me/notification-preferences",
                json!([{"type": "NEW_COMMENT", "inApp": true, "email": false, "push": false}]),
            )
            .await;
        saved.status(200);
        let comment = saved.body.as_array().expect("a list").iter().find(|p| p["type"] == "NEW_COMMENT").cloned();
        assert_eq!(comment.map(|c| c["push"].clone()), Some(json!(false)));

        let settings = me.browser.put("/api/me/notification-settings", json!({"showMessageText": false})).await;
        settings.status(200);
        assert_eq!(me.browser.get("/api/me/notification-settings").await.body["showMessageText"], json!(false));

        let keys = json!({
            "p256dh": "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
            "auth": "BTBZMqHH6r4Tts7J_aSIgg", // gitleaks:allow (RFC 8291 appendix A test vector)
        });
        let elsewhere = json!({"endpoint": "https://example.com/push/1", "keys": keys});
        let device = json!({"endpoint": "https://fcm.googleapis.com/fcm/send/contract-npu", "keys": keys});
        if !configured {
            me.browser.post("/api/me/push-subscriptions", device).await.problem(409, "PUSH_UNAVAILABLE");
            return;
        }
        me.browser.post("/api/me/push-subscriptions", elsewhere).await.problem(400, "PUSH_ENDPOINT_NOT_ALLOWED");
        let added = me.browser.post("/api/me/push-subscriptions", device).await;
        added.status(201);
        assert_eq!(added.body["thisDevice"], json!(true));
        let id = added.body["id"].as_str().expect("an id").to_owned();
        let mine = me.browser.get("/api/me/push-subscriptions").await;
        assert_eq!(mine.body.as_array().map(Vec::len), Some(1));
        me.browser.delete(&format!("/api/me/push-subscriptions/{id}")).await.status(204);
        me.browser
            .delete(&format!("/api/me/push-subscriptions/{id}"))
            .await
            .problem(404, "PUSH_SUBSCRIPTION_NOT_FOUND");
        assert_eq!(me.browser.get("/api/me/push-subscriptions").await.body, json!([]));
    });
}
