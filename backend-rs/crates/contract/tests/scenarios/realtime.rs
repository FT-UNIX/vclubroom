//! The realtime gateway (`/ws`, Java's `WebSocketConfig` today, the Rust gateway after E61-S10). A subscription's
//! `RECEIPT` means it's registered (#766): a client that resyncs over HTTP once it arrives misses nothing in between.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use contract::stomp::Stomp;
use contract::{Person, person, run};
use reqwest::Method;
use serde_json::json;
use tokio::sync::OnceCell;

use crate::goals::club;

static RAE: OnceCell<Person> = OnceCell::const_new();

async fn rae() -> &'static Person {
    RAE.get_or_init(|| person("rae")).await
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_push_right_after_the_receipt_arrives() {
    run(async {
        let rae = rae().await;
        let club = club(rae, &[]).await;
        let spaces = rae.browser.get(&format!("/api/clubs/{club}/spaces")).await;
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

        // Chat wants the client's own id for a message, a UUID (its echo tells the tab which bubble it was).
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).expect("after 1970").as_nanos();
        let nonce = format!("00000000-0000-4000-8000-{:012x}", nanos % (1 << 48));

        let mut stomp = Stomp::connect(&rae.browser).await;
        stomp.subscribe("/user/queue/notifications").await.expect("a RECEIPT for my own queue");
        stomp.subscribe(&format!("/topic/channels/{chat}/messages")).await.expect("a RECEIPT for the club's chat");
        // At once: no waiting, no probing. The RECEIPT is the promise.
        let sent = rae
            .browser
            .post(&format!("/api/channels/{chat}/messages"), json!({"body": "right after", "clientNonce": nonce}))
            .await;
        sent.status(201);
        let frames = stomp
            .messages_until(Duration::from_secs(10), |f| f.iter().any(|m| m.json()["type"] == "message.created"))
            .await;
        let pushed = frames.iter().find(|m| m.json()["type"] == "message.created").expect("the push of the message");
        assert_eq!(pushed.json()["payload"]["body"], "right after", "{:?}", pushed.body);
    });
}

/// #1688: the channel's topic carries what's the same for every reader: messages without reactionCounts and
/// myReactions, and a reaction as ids only, which each reader refetches as they may see it.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_chat_topic_carries_nothing_that_differs_by_reader() {
    run(async {
        let rae = rae().await;
        let club = club(rae, &[]).await;
        let spaces = rae.browser.get(&format!("/api/clubs/{club}/spaces")).await;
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
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).expect("after 1970").as_nanos();
        let nonce = format!("00000000-0000-4000-8000-{:012x}", (nanos + 1) % (1 << 48));

        let mut stomp = Stomp::connect(&rae.browser).await;
        stomp.subscribe(&format!("/topic/channels/{chat}/messages")).await.expect("a RECEIPT for the club's chat");
        let sent = rae
            .browser
            .post(&format!("/api/channels/{chat}/messages"), json!({"body": "react to me", "clientNonce": nonce}))
            .await;
        sent.status(201);
        let id = sent.body["id"].as_i64().expect("an id");
        let reacted = rae.browser.send(Method::PUT, &format!("/api/messages/{id}/reactions/🎉"), None).await;
        reacted.status(200);
        assert_eq!(reacted.body["myReactions"], json!(["🎉"]), "the answer is mine");

        let frames = stomp
            .messages_until(Duration::from_secs(10), |f| f.iter().any(|m| m.json()["type"] == "message.reactions"))
            .await;
        let created = frames.iter().find(|m| m.json()["type"] == "message.created").expect("the push of the message");
        let created = created.json()["payload"].clone();
        assert_eq!(created["body"], "react to me");
        assert!(created.get("reactionCounts").is_none() && created.get("myReactions").is_none(), "{created}");
        let reaction = frames.iter().find(|m| m.json()["type"] == "message.reactions").expect("the reaction's push");
        let reaction = reaction.json()["payload"].clone();
        assert_eq!(
            (&reaction["id"], &reaction["channelId"], &reaction["body"]),
            (&json!(id), &json!(chat), &json!("react to me"))
        );
        assert!(reaction.get("reactionCounts").is_none() && reaction.get("myReactions").is_none(), "{reaction}");

        // the refetch, as the reader sees it
        let fetched = rae.browser.get(&format!("/api/messages/{id}")).await;
        fetched.status(200).matches_schema("/api/messages/{messageId}");
        assert_eq!(
            (fetched.body["reactionCounts"]["🎉"].clone(), fetched.body["myReactions"].clone()),
            (json!(1), json!(["🎉"]))
        );
        rae.browser.get("/api/messages/9223372036854775807").await.problem(404, "MESSAGE_NOT_FOUND");
    });
}

/// #1881: a browser offers STOMP's subprotocols and drops a socket whose 101 names none of them, so `/ws` answers the
/// best one it speaks: `v12.stomp`, as Spring does.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_handshake_answers_the_stomp_subprotocol_a_browser_offers() {
    run(async {
        let stomp = Stomp::connect(&rae().await.browser).await;
        assert_eq!(stomp.subprotocol.as_deref(), Some("v12.stomp"));
    });
}

/// #1886: the app's stompjs asks for heart-beats both ways every 10 s and closes a socket it hasn't heard from in
/// 20 s. This client beats every 5 s, faster than the server, so a client beat taken for the server's own write would
/// hold the server's heart-beats off every time; it still hears them, and the socket outlives the 30 s it used to die
/// at. What's asserted is what keeps stompjs from closing, not a count: each broker starts on its own clock (Java's
/// first beat comes at ~16 s, then every 10 s; the gateway's every 10 s), so the first beat within 20 s, none more than
/// 12 s apart, and the last within 12 s of the end (still beating), over 45 s.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_client_that_beats_hears_the_servers_heart_beats_and_stays_open() {
    run(async {
        const WINDOW: Duration = Duration::from_secs(45);
        const GAP: Duration = Duration::from_secs(12);
        let mut stomp = Stomp::connect_beating(&rae().await.browser, "10000,10000").await;
        let (heard, open) = stomp.keep_alive(WINDOW, Duration::from_secs(5)).await;
        assert!(open, "the socket closed; the server's heart-beats came at {heard:?}");
        assert!(heard.len() >= 2, "the server's heart-beats came at {heard:?}");
        assert!(heard[0] <= Duration::from_secs(20), "the first heart-beat came late: {heard:?}");
        let widest = heard.windows(2).map(|w| w[1].saturating_sub(w[0])).max().unwrap_or_default();
        assert!(widest <= GAP, "{widest:?} between two heart-beats: {heard:?}");
        let last = heard.last().copied().unwrap_or_default();
        assert!(WINDOW.saturating_sub(last) <= GAP, "the heart-beats stopped at {last:?}: {heard:?}");
    });
}
