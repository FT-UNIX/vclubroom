//! My join requests still waiting (#1369): GET /api/me/join-requests, the same on both backends while Java serves it.

use contract::{RUN, cast, person, run};
use serde_json::json;

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn my_join_requests_list_the_clubs_still_deciding() {
    run(async {
        let admin = &cast().await.admin;
        let (owner, asker) = (person("jro").await, person("jra").await);
        let name = format!("Asking {}", *RUN);
        let created = owner
            .browser
            .post("/api/clubs", json!({"name": name, "category": "Culture", "tags": [], "joinPolicy": "APPROVAL"}))
            .await;
        created.status(201);
        let club = created.body["id"].as_str().expect("the club's id").to_owned();
        admin.post(&format!("/api/admin/clubs/{club}/approve"), json!({})).await.status(200);

        let none = asker.browser.get("/api/me/join-requests").await;
        none.status(200).matches_schema("/api/me/join-requests");
        assert_eq!(none.body, json!([]));

        asker.browser.post(&format!("/api/clubs/{club}/join"), json!({"message": "Hi"})).await.status(202);
        let mine = asker.browser.get("/api/me/join-requests").await;
        mine.status(200).matches_schema("/api/me/join-requests");
        let list = mine.body.as_array().expect("a list");
        assert_eq!(list.len(), 1, "{}", mine.body);
        assert_eq!(list[0]["clubId"], json!(club));
        assert_eq!(list[0]["name"], json!(name));
        assert!(list[0]["requestId"].is_string() && list[0]["requestedAt"].is_string(), "{}", mine.body);

        asker.browser.delete(&format!("/api/clubs/{club}/join-requests/mine")).await.status(204);
        assert_eq!(asker.browser.get("/api/me/join-requests").await.body, json!([]));
    });
}
