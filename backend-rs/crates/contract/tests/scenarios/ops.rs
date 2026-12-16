//! The changelog, the public status page and link icons (ops and social), moving in E61-S05.

use contract::{Client, Mode, SETTINGS, cast, run};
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
            "sessionsEndAt": null, // #1610: when this release ends sessions started before it; none set here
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

/// Both backends: the entries from before E61-S14, with Java's ids. With the real routing (Rust, E61-S14): the status
/// page's rows first, in display order and groups, each with when it was checked; the running stack's own rows
/// working; nothing internal (versions, process names) in the public answer.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_status_page_is_public() {
    run(async {
        let status = Client::anonymous().get("/api/public/status").await;
        status.status(200).matches_schema("/api/public/status");
        let services = status.body["services"].as_array().expect("services");
        let ids: Vec<&str> = services.iter().filter_map(|s| s["id"].as_str()).collect();
        for old in ["app", "database", "sessions", "storage", "email", "tickets"] {
            assert!(ids.contains(&old), "{old} stays for whoever reads it: {ids:?}");
        }
        if SETTINGS.mode == Mode::Java {
            return;
        }
        let rows: Vec<(&str, &str)> =
            services.iter().filter_map(|s| Some((s["id"].as_str()?, s["group"].as_str()?))).collect();
        assert_eq!(
            rows,
            [
                ("signing-in", "clubroom"),
                ("clubs", "clubroom"),
                ("live-updates", "clubroom"),
                ("pictures", "clubroom"),
                ("notifications", "outside"),
                ("public-pages", "outside"),
                ("tickets", "outside"),
            ]
        );
        for row in &services[..4] {
            assert_eq!(row["status"], "OPERATIONAL", "the stack is running: {row}");
            assert!(row["checkedAt"].is_string(), "{row}");
        }
        // The summary in the design lead's words (status-page.md SP-2), for clients without the rule. The core rows
        // are working, so a DOWN can only be part of Clubroom.
        let expected = match status.body["status"].as_str() {
            Some("OPERATIONAL") => "Everything is working.",
            Some("UPDATING") => "We're updating Clubroom. Some things may pause for a minute.",
            Some("DEGRADED") => "Some things are slow or not working. Everything else works.",
            Some("DOWN") => "Some things aren't working. Everything else works.",
            other => panic!("not a status: {other:?}"),
        };
        assert_eq!(status.body["summary"], expected, "{}", status.body);
        let text = String::from_utf8_lossy(&status.bytes);
        for internal in ["\"java\"", "worker", "instance", "version"] {
            assert!(!text.contains(internal), "the public answer says {internal}: {text}");
        }
    });
}

/// Rust only (E61-S14): administrators see every process behind each row, with its version and memory; nobody else.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_health_view_shows_each_process_to_administrators_only() {
    if SETTINGS.mode == Mode::Java {
        return;
    }
    run(async {
        let c = cast().await;
        c.ana.browser.get("/api/admin/platform/health").await.status_and_code_if_any(403, "FORBIDDEN");
        Client::anonymous().get("/api/admin/platform/health").await.status_and_code_if_any(401, "SESSION_ENDED");
        let health = c.admin.get("/api/admin/platform/health").await;
        health.status(200);
        let services = health.body["services"].as_array().expect("services");
        let clubs = services.iter().find(|s| s["id"] == "clubs").expect("the clubs row");
        let roles: Vec<&str> = clubs["instances"]
            .as_array()
            .expect("instances")
            .iter()
            .flat_map(|i| i["roles"].as_array().into_iter().flatten().filter_map(|r| r.as_str()))
            .collect();
        assert!(roles.contains(&"java") && roles.contains(&"api"), "Java and the api role serve it: {roles:?}");
        let api = clubs["instances"].as_array().unwrap().iter().find(|i| i["roles"][0] == "api").unwrap();
        assert_eq!(api["status"], "OPERATIONAL");
        assert!(api["memory"]["used"].as_u64().is_some_and(|m| m > 0), "the container's memory: {api}");
        assert_eq!(services.last().unwrap()["id"], "database");
        assert!(services.last().unwrap()["signals"]["connections"].as_i64().is_some_and(|c| c > 0));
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
        Client::anonymous().get("/api/link-icons/example.invalid").await.status_and_code_if_any(401, "SESSION_ENDED");
        b.get("/api/link-icons/example.invalid?size=big").await.status_and_code_if_any(400, "INVALID_PARAMETER");
    });
}

/// #1766 (U-328 B): the API's documentation, which /developers/api reads and offers as JSON and YAML, never lists an
/// admin endpoint. Rust publishes the saved description; Java's harness profile may list them (only its production
/// profile leaves them out), so the Java pass checks only that both answer.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_api_documentation_is_public_without_the_admin_endpoints() {
    run(async {
        let docs = Client::anonymous().get("/v3/api-docs").await;
        docs.status(200);
        let yaml = Client::anonymous().get("/v3/api-docs.yaml").await;
        yaml.status(200);
        let paths = docs.body["paths"].as_object().expect("paths");
        assert!(paths.contains_key("/api/public/changelog"), "the API is there");
        if SETTINGS.mode == Mode::Routed {
            let admin: Vec<&String> = paths.keys().filter(|p| p.starts_with("/api/admin")).collect();
            assert!(admin.is_empty(), "never an admin endpoint: {admin:?}");
            assert_eq!(docs.body["info"]["title"], "Clubroom App API");
            assert_eq!(docs.header("content-type"), Some("application/json"));
            let text = String::from_utf8_lossy(&yaml.bytes);
            assert!(
                text.contains("\"/api/public/changelog\":") && !text.contains("\"/api/admin/"),
                "the same, as YAML"
            );
        }
    });
}
