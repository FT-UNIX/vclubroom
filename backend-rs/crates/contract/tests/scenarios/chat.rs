//! Club chat (E61-S09b): the same answers, whichever backend serves them. A club's Lounge (its default space's chat).

use contract::{person, run};
use serde_json::json;
use uuid::Uuid;

use crate::goals::club;

async fn lounge(who: &contract::Client, club: &str) -> String {
    let spaces = who.get(&format!("/api/clubs/{club}/spaces")).await;
    spaces.status(200);
    spaces
        .body
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|s| s["channels"].as_array().into_iter().flatten())
        .find(|c| c["type"] == "CHAT")
        .and_then(|c| c["id"].as_str())
        .expect("a chat channel")
        .to_owned()
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn chat_sends_pages_edits_reacts_and_counts_unread_the_same() {
    run(async {
        let (owner, member) = (person("cho").await, person("chm").await);
        let club = club(&owner, &[&member]).await;
        let room = lounge(&owner.browser, &club).await;
        let url = format!("/api/channels/{room}/messages");

        member.browser.post(&url, json!({"body": "hi"})).await.problem(400, "VALIDATION_FAILED");
        let nonce = Uuid::new_v4();
        let sent = member.browser.post(&url, json!({"body": " hello ", "clientNonce": nonce})).await;
        sent.status(201).matches_schema("/api/channels/{channelId}/messages");
        assert_eq!(sent.body["body"], "hello");
        let again = member.browser.post(&url, json!({"body": "other", "clientNonce": nonce})).await;
        assert_eq!(
            (again.status.as_u16(), again.body["id"].clone()),
            (201, sent.body["id"].clone()),
            "a retry finds the first send"
        );
        member
            .browser
            .post(&url, json!({"body": "  ", "clientNonce": Uuid::new_v4()}))
            .await
            .problem(400, "EMPTY_MESSAGE");

        let page = owner.browser.get(&format!("{url}?limit=1")).await;
        page.status(200).matches_schema("/api/channels/{channelId}/messages");
        assert_eq!(page.body["items"].as_array().map(Vec::len), Some(1));

        let id = sent.body["id"].as_i64().expect("an id");
        owner
            .browser
            .send(reqwest::Method::PATCH, &format!("/api/messages/{id}"), Some(json!({"body": "x"})))
            .await
            .problem(422, "CANNOT_EDIT");
        let edited = member
            .browser
            .send(reqwest::Method::PATCH, &format!("/api/messages/{id}"), Some(json!({"body": "changed"})))
            .await;
        edited.status(200);
        assert!(edited.body["editedAt"].is_string());
        let reacted = owner.browser.put(&format!("/api/messages/{id}/reactions/%F0%9F%8E%89"), json!({})).await;
        reacted.status(200);
        assert_eq!(
            (reacted.body["reactionCounts"]["🎉"].clone(), reacted.body["myReactions"].clone()),
            (json!(1), json!(["🎉"]))
        );
        owner
            .browser
            .put(&format!("/api/messages/{id}/reactions/notanemoji"), json!({}))
            .await
            .problem(400, "REACTION_INVALID");

        let unread = owner.browser.get(&format!("/api/clubs/{club}/chat-unread")).await;
        unread.status(200).matches_schema("/api/clubs/{clubId}/chat-unread");
        let mine = unread
            .body
            .as_array()
            .and_then(|u| u.iter().find(|c| c["channelId"] == room.as_str()).cloned())
            .expect("the lounge");
        assert_eq!(mine["unread"], 1);
        owner.browser.put(&format!("{url}/read"), json!({})).await.status(204);
        let after = owner.browser.get(&format!("/api/clubs/{club}/chat-unread")).await;
        assert!(after.body.as_array().is_some_and(|u| u.iter().all(|c| c["unread"] == 0)));

        let gone = member.browser.delete(&format!("/api/messages/{id}")).await;
        gone.status(200);
        assert_eq!((gone.body["deleted"].clone(), gone.body["body"].clone()), (json!(true), json!(null)));
        member.browser.post(&format!("/api/channels/{room}/typing"), json!({})).await.status(204);
    });
}
