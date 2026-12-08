//! The changelog, the public status page and link icons (ops and social), moving in E61-S05.

use contract::{Client, cast, run};

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_changelog_is_public() {
    run(async {
        let log = Client::anonymous().get("/api/public/changelog").await;
        log.status(200).matches_schema("/api/public/changelog");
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
    });
}
