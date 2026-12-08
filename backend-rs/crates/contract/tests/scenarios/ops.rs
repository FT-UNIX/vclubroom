//! The changelog, the public status page and link icons (ops and social), moving in E61-S05.

use contract::{Client, cast, run};
use serde_json::json;

/// The harness stack serves `fixtures/changelog.json` as the release notes deploy.sh writes (git-cliff's context):
/// only what users would notice goes out, in a fixed order of sections, and never an author.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_changelog_is_public_and_built_from_the_release_notes() {
    run(async {
        let log = Client::anonymous().get("/api/public/changelog").await;
        log.status(200).matches_schema("/api/public/changelog");
        let change = |scope: Option<&str>, description: &str, breaking: bool| json!({ "scope": scope, "description": description, "breaking": breaking });
        let expected = json!({
            "current": "v9.9.1",
            "releases": [
                { "version": null, "date": null, "sections": [
                    { "title": "Features", "changes": [change(Some("E9-S9"), "an unreleased feature", false)] },
                ]},
                { "version": "v9.9.1", "date": "2026-11-30T09:15:00Z", "sections": [
                    { "title": "Features", "changes": [
                        change(Some("E1-S1"), "say hello", true),
                        change(None, "say goodbye", false),
                    ]},
                    { "title": "Fixes", "changes": [change(Some("E1-S2"), "fix the thing", false)] },
                    { "title": "Performance", "changes": [change(None, "a faster feed", false)] },
                    { "title": "Documentation", "changes": [change(None, "docs: a guide", false)] },
                ]},
                { "version": "v9.8.0", "date": "2026-11-02T18:00:00Z", "sections": [
                    { "title": "Features", "changes": [change(None, "the first", false)] },
                ]},
            ],
        });
        assert_eq!(log.body, expected);
        assert!(!String::from_utf8_lossy(&log.bytes).contains("harness.invalid"), "no author goes out");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_status_page_is_public() {
    run(async {
        Client::anonymous().get("/api/public/status").await.status(200).matches_schema("/api/public/status");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_link_icon_nobody_can_fetch_is_a_private_404() {
    run(async {
        let b = &cast().await.ana.browser;
        // .invalid never resolves (RFC 2606), so nothing leaves the stack.
        let icon = b.get(&format!("/api/link-icons/{}.invalid", *contract::RUN)).await;
        icon.status(404);
        let cache = icon.header("cache-control").unwrap_or("");
        assert!(cache.contains("no-store") || cache.contains("private"), "never cached for everyone: {cache:?}");
        Client::anonymous().get("/api/link-icons/example.invalid").await.status_and_code_if_any(401, "UNAUTHENTICATED");
        b.get("/api/link-icons/example.invalid?size=big").await.status_and_code_if_any(400, "INVALID_PARAMETER");
    });
}
