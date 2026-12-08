//! The Rust backend's own smoke routes (E61-S01, S02). Java doesn't have them, so they run only with the real
//! routing.

use contract::{Client, Mode, SETTINGS, cast, run};

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_rust_backend_answers_and_knows_who_is_calling() {
    if SETTINGS.mode == Mode::Java {
        return;
    }
    run(async {
        let probe = Client::anonymous().get("/api/v2-probe").await;
        assert_eq!(probe.status(200).body["service"], "backend-rs");

        let c = cast().await;
        let session = c.ana.browser.get("/api/v2-probe/caller").await;
        assert_eq!(session.status(200).body["kind"], "session");
        assert_eq!(session.body["userId"], c.ana.id.as_str());

        let token = Client::token(&c.ana.token(&["profile:read"]).await).get("/api/v2-probe/caller").await;
        assert_eq!(token.status(200).body["kind"], "token");
        Client::anonymous().get("/api/v2-probe/caller").await.problem(401, "UNAUTHENTICATED");
    });
}
