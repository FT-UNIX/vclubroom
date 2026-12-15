//! The HTTP edge every route shares: who may call, CSRF, tokens and their scopes, rate-limit headers, errors.

use contract::{Client, cast, run};
use reqwest::Method;
use serde_json::json;

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn signed_out_callers_get_401() {
    run(async {
        // W3, #1221: both backends' 401 says SESSION_ENDED.
        Client::anonymous().get("/api/me/status").await.status_and_code_if_any(401, "SESSION_ENDED");
        Client::anonymous().get("/api/me").await.status_and_code_if_any(401, "SESSION_ENDED");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_change_needs_the_csrf_token() {
    run(async {
        let ana = &cast().await.ana;
        // W4: Java answers Spring's /error JSON; Rust says CSRF_FAILED.
        let without = ana
            .browser
            .send_with(Method::PUT, "/api/me/status", Some(json!({"mode": "AUTO"})), &[("X-XSRF-TOKEN", "wrong")])
            .await;
        without.status_and_code_if_any(403, "CSRF_FAILED");
        ana.browser.put("/api/me/status", json!({"mode": "AUTO"})).await.status(200);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_token_works_within_its_scopes() {
    run(async {
        let rui = &cast().await.rui;
        let reader = Client::token(&rui.token(&["profile:read"]).await);
        let me = reader.get("/api/me").await;
        me.status(200).matches_schema("/api/me");
        assert_eq!(me.body["id"], rui.id.as_str());
        for header in ["RateLimit-Limit", "RateLimit-Remaining", "RateLimit-Reset"] {
            assert!(me.header(header).is_some(), "a token request says where it stands: {header}");
        }

        let other = Client::token(&rui.token(&["clubs:read"]).await);
        let refused = other.get("/api/me").await;
        refused.problem(403, "INSUFFICIENT_SCOPE");
        assert_eq!(refused.body["scope"], "profile:read");
        assert_eq!(
            refused.header("WWW-Authenticate"),
            Some("Bearer error=\"insufficient_scope\", scope=\"profile:read\"")
        );

        // Presence and status are never for tokens (Java's NOT_FOR_TOKENS).
        reader.get("/api/me/status").await.problem(403, "TOKEN_NOT_ALLOWED");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn an_unknown_token_is_refused() {
    run(async {
        let nobody = Client::token("vcr_pat_harnessnotatoken");
        let refused = nobody.get("/api/me").await;
        refused.problem(401, "TOKEN_INVALID");
        assert_eq!(refused.header("WWW-Authenticate"), Some("Bearer error=\"invalid_token\""));
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn errors_are_problems_with_a_code() {
    run(async {
        let ana = &cast().await.ana;
        let bad = ana.browser.put("/api/me/status", json!({"mode": "LOUD"})).await;
        bad.problem(400, "STATUS_MODE_INVALID");
        assert_eq!(bad.body["detail"], "Choose online, busy or invisible.");
        assert_eq!(bad.header("content-type"), Some("application/problem+json"));
        // W2: Spring's own 404 has no code; Rust's says NOT_FOUND.
        ana.browser
            .get(&format!("/api/harness-nothing-{}", *contract::RUN))
            .await
            .status_and_code_if_any(404, "NOT_FOUND");
    });
}

/// #1717 (SU-2), #1718 (S1468-1, EP-8, W-1): a detail is a plain sentence, then the values a caller must send; a missing
/// thing "isn't available". Both backends, so it's the same whichever answers.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn details_are_plain_words() {
    run(async {
        let ana = &cast().await.ana;
        let visibility = ana.browser.put("/api/me/follow-privacy", json!({"visibility": "FRIENDS"})).await;
        visibility.problem(400, "FOLLOW_VISIBILITY_INVALID");
        assert_eq!(visibility.body["detail"], "Choose who can see who you follow: EVERYONE, FOLLOWED or ONLY_ME.");
        let style = ana.browser.put("/api/me/look", json!({"linkStyle": "HUGE"})).await;
        style.problem(400, "PROFILE_LINK_STYLE_INVALID");
        assert_eq!(style.body["detail"], "Choose how the profile shows its links: ICON_AND_LABEL, ICONS or LABELS.");
        let ticket = ana.browser.get("/api/support/tickets/987654321").await;
        ticket.problem(404, "TICKET_NOT_FOUND");
        assert_eq!(ticket.body["detail"], "This request isn't available.");
        // a plain lookup by id: following someone who isn't there
        let nobody = ana.browser.put(&format!("/api/users/{}/follow", uuid::Uuid::nil()), json!({})).await;
        nobody.problem(404, "USER_NOT_FOUND");
        assert_eq!(nobody.body["detail"], "We couldn't find that person.");
        // a part of a profile (PF-1) keeps the profile's own words
        let profile = ana.browser.get(&format!("/api/users/{}/followers", uuid::Uuid::nil())).await;
        profile.problem(404, "USER_NOT_FOUND");
        assert_eq!(profile.body["detail"], "This profile isn't available.");
    });
}
