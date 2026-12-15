//! Reports (Java's `ReportController`), moving in #598 F3. Each scenario founds its own club: its owner moderates;
//! the admins see people and, across clubs, club content.

use contract::{cast, person, run};
use serde_json::json;

use crate::goals::club;

fn has_error(body: &serde_json::Value, field: &str, message: &str) -> bool {
    body["errors"].as_array().into_iter().flatten().any(|e| e["field"] == field && e["message"] == message)
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn club_content_goes_to_its_moderators_who_decide_or_send_it_on() {
    run(async {
        let c = cast().await;
        let (owner, writer, reporter, outsider) =
            (person("rpo").await, person("rpw").await, person("rpr").await, person("rpx").await);
        let club = club(&owner, &[&writer, &reporter]).await;
        let spaces = owner.browser.get(&format!("/api/clubs/{club}/spaces")).await;
        let forum = spaces.body[0]["channels"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|ch| ch["type"] == "FORUM")
            .and_then(|ch| ch["id"].as_str())
            .expect("the forum")
            .to_owned();
        let post =
            writer.browser.post(&format!("/api/channels/{forum}/posts"), json!({"body": "Buy  my\nstuff"})).await;
        post.status(201);
        let post = post.body["id"].as_str().expect("the post").to_owned();

        // Java's checks, in Java's words and order. Filing takes from a bucket of 5 a person (reports: burst 5), so
        // the writer sends the first two refusals and the reporter stays under it.
        let file = |v| reporter.browser.post("/api/reports", v);
        let by_writer = |v| writer.browser.post("/api/reports", v);
        let long = by_writer(json!({"targetType": "POST", "targetId": "x".repeat(41), "reason": "SPAM"})).await;
        long.problem(400, "VALIDATION_FAILED");
        assert!(has_error(&long.body, "targetId", "size must be between 0 and 40"), "{}", long.body);
        by_writer(json!({"targetType": "PAGE", "targetId": post, "reason": "SPAM"}))
            .await
            .problem(400, "REPORT_TARGET_INVALID");
        file(json!({"targetType": "POST", "targetId": post})).await.problem(400, "REPORT_REASON_INVALID");
        file(json!({"targetType": "POST", "targetId": "nope", "reason": "SPAM"}))
            .await
            .problem(404, "REPORT_TARGET_NOT_FOUND");
        writer
            .browser
            .post("/api/reports", json!({"targetType": "POST", "targetId": post, "reason": "SPAM"}))
            .await
            .problem(400, "CANNOT_REPORT_YOURSELF");
        let filed = file(json!({"targetType": "POST", "targetId": post, "reason": "SPAM", "details": " ads "})).await;
        filed.status(201).matches_schema("/api/reports");
        let report = filed.body["id"].as_str().expect("its id").to_owned();
        file(json!({"targetType": "POST", "targetId": post, "reason": "OTHER"})).await.problem(409, "ALREADY_REPORTED");

        outsider.browser.get(&format!("/api/clubs/{club}/reports")).await.problem(403, "PERMISSION_DENIED");
        let queue = owner.browser.get(&format!("/api/clubs/{club}/reports")).await;
        queue.status(200).matches_schema("/api/clubs/{clubId}/reports");
        let row = queue.body.as_array().into_iter().flatten().find(|r| r["id"] == report.as_str()).expect("queued");
        assert_eq!((row["excerpt"].as_str(), row["details"].as_str()), (Some("Buy my stuff"), Some("ads")));
        assert_eq!(row["targetAuthor"]["id"], writer.id.as_str());
        assert_eq!(row["snapshot"]["text"], "Buy  my\nstuff");
        assert!(row.get("reporterId").is_none(), "the reporter is never shown");

        let on = |action: &str| format!("/api/reports/{report}/{action}");
        reporter.browser.post(&on("dismiss"), json!({})).await.problem(403, "PERMISSION_DENIED");
        owner.browser.post(&on("send-to-admins"), json!({})).await.status(204);
        owner.browser.post(&on("send-to-admins"), json!({})).await.problem(409, "REPORT_ALREADY_SENT");
        let all = c.admin.get("/api/admin/reports/club-content?size=100").await;
        all.status(200).matches_schema("/api/admin/reports/club-content");
        let item = all.body["items"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|i| i["reportIds"].as_array().is_some_and(|ids| ids.iter().any(|id| id == report.as_str())))
            .expect("in the admins' queue across clubs");
        assert_eq!((item["reporters"].as_i64(), item["report"]["sentToAdmins"].as_bool()), (Some(1), Some(true)));
        // Spring's own 400s have no code (W2); Rust adds INVALID_PARAMETER.
        c.admin.get("/api/admin/reports/club-content?page=x").await.status_and_code_if_any(400, "INVALID_PARAMETER");

        owner.browser.post(&on("handled"), json!({})).await.status(204);
        owner.browser.post(&on("dismiss"), json!({})).await.problem(409, "REPORT_ALREADY_HANDLED");
        c.admin.post("/api/reports/not-a-uuid/dismiss", json!({})).await.status(400);
        c.admin
            .post("/api/reports/00000000-0000-0000-0000-000000000000/dismiss", json!({}))
            .await
            .problem(404, "REPORT_NOT_FOUND");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn people_go_to_the_admins_and_the_community_to_its_moderators() {
    run(async {
        let c = cast().await;
        let (reporter, subject) = (person("rpa").await, person("rpb").await);
        let filed = reporter
            .browser
            .post("/api/reports", json!({"targetType": "USER", "targetId": subject.id, "reason": "HARASSMENT"}))
            .await;
        filed.status(201);
        let report = filed.body["id"].as_str().expect("its id").to_owned();

        reporter.browser.get("/api/admin/reports").await.status(403);
        reporter.browser.get("/api/community/reports").await.problem(403, "NOT_A_COMMUNITY_MODERATOR");
        c.admin.get("/api/community/reports").await.status(200).matches_schema("/api/community/reports");
        let queue = c.admin.get("/api/admin/reports").await;
        queue.status(200).matches_schema("/api/admin/reports");
        let row = queue.body.as_array().into_iter().flatten().find(|r| r["id"] == report.as_str()).expect("queued");
        assert_eq!(row["link"], format!("/u/{}", subject.username));
        assert_eq!((row["clubId"].is_null(), row["snapshot"].is_null()), (true, true));

        let remove = format!("/api/admin/reports/{report}/remove-picture");
        c.admin.post(&remove, json!({"reason": " "})).await.problem(400, "REASON_REQUIRED");
        let long = c.admin.post(&remove, json!({"reason": "x".repeat(301)})).await;
        long.problem(400, "VALIDATION_FAILED");
        assert!(has_error(&long.body, "reason", "size must be between 0 and 300"), "{}", long.body);
        c.admin.post(&remove, json!({"reason": "rude"})).await.problem(400, "REPORT_NOT_A_PICTURE");

        c.admin.post(&format!("/api/reports/{report}/dismiss"), json!({})).await.status(204);
        let after = c.admin.get("/api/admin/reports").await;
        assert!(after.body.as_array().into_iter().flatten().all(|r| r["id"] != report.as_str()), "decided: gone");
    });
}
