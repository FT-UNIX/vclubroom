//! The community rules and the community's moderators (Java's `CommunityRulesController` and the appointments of
//! `ModerationController`), moving in E61-S06. The rules are one sequence for the whole stack: each scenario
//! publishes on top of whatever is newest. The public rules are micro-cached for 10 s, so the newest version is read
//! from the console.

use contract::{RUN, cast, person, run};
use serde_json::{Value, json};

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn admins_publish_the_community_rules_on_top_of_the_newest() {
    run(async {
        let c = cast().await;
        let public = c.rui.browser.get("/api/public/community-rules").await;
        public.status(200).matches_schema("/api/public/community-rules");

        let versions = c.admin.get("/api/admin/community-rules/versions").await;
        versions.status(200).matches_schema("/api/admin/community-rules/versions");
        let newest = versions.body[0]["version"].as_i64().expect("a version");
        let opened = c.admin.get(&format!("/api/admin/community-rules/versions/{newest}")).await;
        opened.status(200).matches_schema("/api/admin/community-rules/versions/{version}");
        let body = opened.body["body"].as_str().expect("its text").to_owned();

        let invalid = c.admin.put("/api/admin/community-rules", json!({"body": "x"})).await;
        invalid.problem(400, "VALIDATION_FAILED");
        assert_eq!(invalid.body["errors"], json!([{"field": "baseVersion", "message": "must not be null"}]));
        let put = |v: Value| async move { c.admin.put("/api/admin/community-rules", v).await };
        put(json!({"baseVersion": newest, "body": format!(" {body}\n")})).await.problem(400, "RULES_UNCHANGED");
        put(json!({"baseVersion": newest - 1, "body": "Be kind."})).await.problem(409, "RULES_CHANGED");
        put(json!({"baseVersion": newest, "body": "Be kind.", "tellEveryone": true}))
            .await
            .problem(400, "RULES_NOTE_REQUIRED");
        put(json!({"baseVersion": newest, "body": "  "})).await.problem(400, "RULES_EMPTY");
        c.admin.get("/api/admin/community-rules/versions/999999").await.problem(404, "RULES_VERSION_NOT_FOUND");
        c.rui
            .browser
            .put("/api/admin/community-rules", json!({"baseVersion": newest, "body": "Mine."}))
            .await
            .status(403);

        let text = format!("{body}\n\nHarness run {}.", *RUN);
        let published = put(json!({"baseVersion": newest, "body": text, "note": "  A line more. "})).await;
        published.status(200).matches_schema("/api/admin/community-rules");
        assert_eq!(published.body["version"].as_i64(), Some(newest + 1));
        assert_eq!(
            (published.body["body"].as_str(), published.body["note"].as_str()),
            (Some(text.as_str()), Some("A line more."))
        );
        let listed = c.admin.get("/api/admin/community-rules/versions").await;
        assert_eq!(listed.body[0]["version"].as_i64(), Some(newest + 1));
        let me = c.admin.get("/api/me").await;
        assert_eq!(listed.body[0]["publishedBy"]["id"], me.body["id"]);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn admins_appoint_community_moderators_by_login_and_dismiss_them() {
    run(async {
        let c = cast().await;
        let mo = person("mo").await;
        let mine = mo.browser.get("/api/community/moderation").await;
        mine.status(200).matches_schema("/api/community/moderation");
        assert_eq!(mine.body["moderator"], false);
        assert_eq!(c.admin.get("/api/community/moderation").await.body["moderator"], true, "admins always moderate");

        c.admin
            .put("/api/admin/community/moderators/nobody-at-all-here", json!({}))
            .await
            .problem(404, "USER_NOT_FOUND");
        mo.browser.get("/api/admin/community/moderators").await.status(403);
        let appointed =
            c.admin.put(&format!("/api/admin/community/moderators/{}", mo.username.to_uppercase()), json!({})).await;
        appointed.status(200).matches_schema("/api/admin/community/moderators/{login}");
        assert_eq!(appointed.body["person"]["id"], mo.id.as_str());
        assert_eq!(mo.browser.get("/api/community/moderation").await.body["moderator"], true);
        let all = c.admin.get("/api/admin/community/moderators").await;
        all.status(200).matches_schema("/api/admin/community/moderators");
        assert!(all.body.as_array().into_iter().flatten().any(|m| m["person"]["id"] == mo.id.as_str()));

        c.admin.delete(&format!("/api/admin/community/moderators/{}", mo.id)).await.status(204);
        assert_eq!(mo.browser.get("/api/community/moderation").await.body["moderator"], false);
    });
}
