//! The admin console's audit log, operators' report and Needs you (Java's `AuditController`, `OpsController` and
//! `NeedsYouController`), moving in #598 F1. Admins only; everything else about them is read from shared tables,
//! so each scenario checks what its own actions add.

use contract::{Client, cast, person, run};
use serde_json::json;

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_audit_log_lists_what_admins_did_newest_first_with_its_filters() {
    run(async {
        let c = cast().await;
        let au = person("au").await;
        let me = c.admin.get("/api/me").await;
        let admin = me.body["id"].as_str().expect("the admin's id").to_owned();
        c.admin.put(&format!("/api/admin/community/moderators/{}", au.username), json!({})).await.status(200);
        c.admin.delete(&format!("/api/admin/community/moderators/{}", au.id)).await.status(204);

        let about = c.admin.get(&format!("/api/admin/audit?actor={admin}&target={}", au.id)).await;
        about.status(200).matches_schema("/api/admin/audit");
        let actions: Vec<&str> =
            about.body["items"].as_array().expect("items").iter().filter_map(|e| e["action"].as_str()).collect();
        // Creating them was audited too, before these.
        assert_eq!(actions[..2], ["COMMUNITY_MODERATOR_DISMISSED", "COMMUNITY_MODERATOR_APPOINTED"], "newest first");
        let appointed = &about.body["items"][1];
        assert_eq!(
            (&appointed["actorId"], &appointed["targetType"], &appointed["targetId"], &appointed["targetLabel"]),
            (&json!(admin), &json!("USER"), &json!(au.id), &json!(au.username)),
        );
        assert_eq!((&appointed["details"], &appointed["actorLabel"]), (&json!({}), &json!(null)));
        assert_eq!(about.body["nextBefore"], json!(null), "not a full page");

        let one = c.admin.get(&format!("/api/admin/audit?target={}&action=COMMUNITY_MODERATOR_APPOINTED", au.id)).await;
        assert_eq!(one.body["items"].as_array().map(Vec::len), Some(1));
        let at = appointed["at"].as_str().expect("when").to_owned();
        let before = c
            .admin
            .get(&format!("/api/admin/audit?target={}&action=COMMUNITY_MODERATOR_APPOINTED&before={at}", au.id))
            .await;
        assert_eq!(before.body["items"].as_array().map(Vec::len), Some(0), "before is exclusive");
        let from = c.admin.get(&format!("/api/admin/audit?target={}&from={at}&to=", au.id)).await;
        assert_eq!(from.body["items"].as_array().map(Vec::len), Some(2), "from is inclusive, an empty to no filter");

        let actors = c.admin.get("/api/admin/audit/actors").await;
        actors.status(200).matches_schema("/api/admin/audit/actors");
        assert!(actors.body.as_array().expect("ids").contains(&json!(admin)));
        let codes = c.admin.get("/api/admin/audit/actions").await;
        codes.status(200).matches_schema("/api/admin/audit/actions");
        let codes: Vec<&str> = codes.body.as_array().expect("codes").iter().filter_map(|a| a.as_str()).collect();
        assert!(codes.contains(&"COMMUNITY_MODERATOR_DISMISSED"), "{codes:?}");

        c.admin.get("/api/admin/audit?actor=not-an-id").await.status_and_code_if_any(400, "INVALID_PARAMETER");
        c.admin.get("/api/admin/audit?from=yesterday").await.status_and_code_if_any(400, "INVALID_PARAMETER");
        for path in ["/api/admin/audit", "/api/admin/audit/actors", "/api/admin/audit/actions"] {
            au.browser.get(path).await.status_and_code_if_any(403, "FORBIDDEN");
            Client::anonymous().get(path).await.status_and_code_if_any(401, "SESSION_ENDED");
        }
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_operators_report_is_for_admins() {
    run(async {
        let c = cast().await;
        let report = c.admin.get("/api/admin/ops").await;
        report.status(200).matches_schema("/api/admin/ops");
        let body = &report.body;
        assert!(body["outbox"].is_array() && body["measuredAt"].is_string(), "{body}");
        assert!(body["refusedApiRequests"].as_i64().is_some_and(|n| n >= 0), "{body}");
        for count in ["waiting", "retrying", "failed", "sentLastDay"] {
            assert!(body["emails"][count].as_i64().is_some_and(|n| n >= 0), "emails.{count}: {body}");
        }
        assert!(body["tickets"]["lastRead"].is_string(), "the tracker cursor always exists: {body}");
        assert!(body["tickets"]["trackerUrl"].is_string(), "empty when not configured: {body}");
        c.ana.browser.get("/api/admin/ops").await.status_and_code_if_any(403, "FORBIDDEN");
        Client::anonymous().get("/api/admin/ops").await.status_and_code_if_any(401, "SESSION_ENDED");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn needs_you_counts_each_kind_for_admins() {
    run(async {
        let c = cast().await;
        let counts = c.admin.get("/api/admin/needs-you").await;
        counts.status(200).matches_schema("/api/admin/needs-you");
        let kinds = [
            "reports",
            "reviews",
            "clubApprovals",
            "revivals",
            "noOwner",
            "offers",
            "lockedOut",
            "helpWaiting",
            "deletionsDue",
        ];
        for kind in kinds {
            assert!(counts.body[kind].as_i64().is_some_and(|n| n >= 0), "{kind}: {}", counts.body);
        }
        for not_yet in ["reviews", "offers", "deletionsDue"] {
            assert_eq!(counts.body[not_yet], 0, "{not_yet} waits for its feature");
        }
        c.ana.browser.get("/api/admin/needs-you").await.status_and_code_if_any(403, "FORBIDDEN");
        Client::anonymous().get("/api/admin/needs-you").await.status_and_code_if_any(401, "SESSION_ENDED");
    });
}
