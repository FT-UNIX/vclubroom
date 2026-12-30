//! #1732 (SW-1): a login made before the 1.5.0 cut-over, once the cut-over has passed, says on GET /api/me when it
//! ends: the cut-over + 7 days, the switch week's re-login banner. Java says it (routed), and so does Rust once it
//! serves /api/me (rust-login), with the same value. Only `scripts/contract-harness.sh carried` sets the stack up for
//! it (`HARNESS_CARRIED_COOKIE`, `HARNESS_CARRIED_ENDS_AT`); any other run skips it.

use contract::{Client, run};

#[test]
#[ignore = "needs a running stack past its cut-over (scripts/contract-harness.sh carried)"]
fn a_login_from_before_the_cut_over_says_when_it_ends() {
    let (Ok(cookies), Ok(ends)) = (std::env::var("HARNESS_CARRIED_COOKIE"), std::env::var("HARNESS_CARRIED_ENDS_AT"))
    else {
        return;
    };
    run(async {
        let carried = Client::with_cookies(&cookies);
        let me = carried.get("/api/me").await;
        me.status(200).matches_schema("/api/me");
        assert_eq!(me.body["sessionEndsAt"], ends.as_str(), "the cut-over + 7 days, written as Java writes it");
        // and only a carried login says so: one made now ends on its own clock, which /api/me never tells
        let fresh = contract::person("fresh").await;
        assert_eq!(fresh.browser.get("/api/me").await.status(200).body["sessionEndsAt"], serde_json::Value::Null);
    });
}
