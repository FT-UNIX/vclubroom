//! Conversations (E61-S09a): the same answers and the same notices, word for word, whichever backend serves them.
//! Both modes run this; reading clearing the notices (#1378) is Rust's only.

use std::time::Duration;

use contract::{Mode, Person, SETTINGS, person, run};
use serde_json::{Value, json};
use uuid::Uuid;

async fn friends(a: &Person, b: &Person) {
    a.browser.post("/api/me/friend-requests", json!({"userId": b.id})).await.status(200);
    b.browser.post("/api/me/friend-requests", json!({"userId": a.id})).await.status(200); // asking back accepts
}

/// Notifications of one type, waiting up to 20 s for the worker.
async fn told(who: &Person, kind: &str) -> Vec<Value> {
    for _ in 0..40 {
        let inbox = who.browser.get("/api/notifications?limit=50").await;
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

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn direct_and_group_messages_answer_and_notify_the_same() {
    run(async {
        let (ada, bob, cy, stranger) =
            (person("cva").await, person("cvb").await, person("cvc").await, person("cvd").await);
        friends(&ada, &bob).await;
        friends(&ada, &cy).await;

        let why = ada.browser.get(&format!("/api/users/{}/can-message", stranger.id)).await;
        why.status(200).matches_schema("/api/users/{userId}/can-message");
        assert_eq!((why.body["allowed"].clone(), why.body["reason"].clone()), (json!(false), json!("FRIENDS_ONLY")));

        let dm = ada.browser.post("/api/conversations", json!({"userIds": [bob.id]})).await;
        dm.status(200).matches_schema("/api/conversations");
        let dm = dm.body["id"].as_str().expect("a conversation").to_owned();
        let nonce = Uuid::new_v4();
        let sent = ada
            .browser
            .post(&format!("/api/conversations/{dm}/messages"), json!({"body": "hello", "clientNonce": nonce}))
            .await;
        sent.status(201).matches_schema("/api/conversations/{conversationId}/messages");
        let again = ada
            .browser
            .post(&format!("/api/conversations/{dm}/messages"), json!({"body": "x", "clientNonce": nonce}))
            .await;
        assert_eq!(
            (again.status.as_u16(), again.body["id"].clone()),
            (201, sent.body["id"].clone()),
            "a retry finds the first send"
        );

        let notice = told(&bob, "NEW_DIRECT_MESSAGE").await;
        assert_eq!(notice.len(), 1, "one per conversation until read");
        assert!(notice[0]["title"].as_str().unwrap_or("").ends_with(" sent you a message"), "{}", notice[0]);
        assert_eq!(notice[0]["body"], "Open the conversation to read it.");
        assert_eq!(notice[0]["link"], format!("/messages/{dm}"));

        let mine = bob.browser.get(&format!("/api/conversations/{dm}")).await;
        mine.status(200).matches_schema("/api/conversations/{conversationId}");
        assert_eq!(mine.body["unread"], 1);
        bob.browser
            .put(&format!("/api/conversations/{dm}/read"), json!({"lastSeenMessageId": sent.body["id"]}))
            .await
            .status(204);
        assert_eq!(bob.browser.get(&format!("/api/conversations/{dm}")).await.body["unread"], 0);
        if SETTINGS.mode != Mode::Java {
            let id = notice[0]["id"].as_str().expect("an id");
            let unread = bob.browser.get("/api/notifications?unreadOnly=true").await;
            assert!(
                unread.body["items"].as_array().is_some_and(|i| i.iter().all(|n| n["id"] != id)),
                "#1378: read away"
            );
        }

        let group = ada.browser.post("/api/conversations", json!({"userIds": [bob.id, cy.id], "title": "Crew"})).await;
        group.status(200);
        let group = group.body["id"].as_str().expect("a group").to_owned();
        let mention = format!("hi <@{}>", bob.id);
        ada.browser.post(&format!("/api/conversations/{group}/messages"), json!({"body": mention})).await.status(201);
        let mentioned = told(&bob, "DIRECT_MESSAGE_MENTION").await;
        assert!(mentioned[0]["title"].as_str().unwrap_or("").ends_with(" mentioned you in Crew"), "{}", mentioned[0]);
        assert_eq!(mentioned[0]["link"], format!("/messages/{group}"));

        ada.browser.delete(&format!("/api/conversations/{group}/participants/{}", cy.id)).await.status(204);
        let removed = told(&cy, "GROUP_REMOVED").await;
        assert_eq!(
            (removed[0]["title"].clone(), removed[0]["link"].clone()),
            (json!("You were removed from Crew"), json!(format!("/messages/{group}"))) // NT-T8; #1070: the conversation
        );
        let lines = ada.browser.get(&format!("/api/conversations/{group}/messages")).await;
        lines.status(200).matches_schema("/api/conversations/{conversationId}/messages");
        assert!(lines.body.as_array().is_some_and(|l| {
            l.iter().any(|m| m["system"] == true && m["body"].as_str().is_some_and(|b| b.contains(" removed ")))
        }));
    });
}
