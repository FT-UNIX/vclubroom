//! Events between the backends and realtime pushes from both (E61-S03): an administrator raises the probe in Rust;
//! Java's listener pushes it to `/topic/probe` and answers through the outbox; Rust pushes the answer. Rust-only
//! routes, so the scenario runs with the real routing only.

use std::time::Duration;

use contract::stomp::{Frame, Stomp};
use contract::{Mode, RUN, SETTINGS, cast, run};
use serde_json::json;

fn envelope_from(frames: &[Frame], kind: &str, nonce: &str) -> Option<serde_json::Value> {
    frames.iter().map(Frame::json).find(|e| e["type"] == kind && e["payload"]["nonce"] == nonce)
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn an_event_raised_in_rust_reaches_java_and_its_answer_reaches_rust_and_both_reach_the_browser() {
    if SETTINGS.mode == Mode::Java {
        return;
    }
    run(async {
        let c = cast().await;
        let mut stomp = Stomp::connect(&c.admin).await;
        stomp.subscribe("/topic/probe").await.expect("an administrator may watch the probe");
        let nonce = format!("h{}-{}", *RUN, std::process::id());
        let raised = c.admin.post("/api/v2-probe/events", json!({ "nonce": nonce })).await;
        assert_eq!(raised.status(202).body["nonce"], nonce.as_str());

        let frames = stomp
            .messages_until(Duration::from_secs(30), |f| {
                envelope_from(f, "probe.ping", &nonce).is_some() && envelope_from(f, "probe.pong", &nonce).is_some()
            })
            .await;
        let java = envelope_from(&frames, "probe.ping", &nonce).expect("Java's push of the ping (Rust → Java)");
        let rust = envelope_from(&frames, "probe.pong", &nonce).expect("Rust's push of the pong (Java → Rust)");
        assert_eq!(java["payload"]["from"], "java");
        assert_eq!(rust["payload"]["from"], "rust");
        for envelope in [&java, &rust] {
            assert!(envelope["sentAt"].as_str().is_some_and(|t| t.ends_with('Z')), "{envelope}");
        }
        assert!(rust["id"].is_string(), "an outbox push carries its row's id, for clients to drop repeats: {rust}");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_probe_is_for_administrators_only() {
    if SETTINGS.mode == Mode::Java {
        return;
    }
    run(async {
        let c = cast().await;
        c.ana.browser.post("/api/v2-probe/events", json!({ "nonce": "x" })).await.problem(403, "FORBIDDEN");
        c.admin.post("/api/v2-probe/events", json!({ "nonce": "" })).await.problem(400, "PROBE_NONCE_INVALID");
        let mut stomp = Stomp::connect(&c.ana.browser).await;
        let refused = stomp.subscribe("/topic/probe").await.expect_err("a member may not watch the probe");
        assert_eq!(refused.command, "ERROR", "{refused:?}");
    });
}
