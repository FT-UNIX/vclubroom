//! Friends, follows, blocks, looks, activity sharing and the feed (#1320): the same answers, whichever backend serves
//! them. Every person is new to the run.

use contract::{person, run};
use reqwest::Method;
use serde_json::json;

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn friends_follows_and_blocks_answer_the_same() {
    run(async {
        let (ana, rui, eva) = (person("ppana").await, person("pprui").await, person("ppeva").await);

        ana.browser.post("/api/me/friend-requests", json!({})).await.problem(400, "USER_REQUIRED");
        ana.browser
            .post("/api/me/friend-requests", json!({"userId": ana.id}))
            .await
            .problem(400, "CANNOT_FRIEND_YOURSELF");
        let asked = ana.browser.post("/api/me/friend-requests", json!({"userId": rui.id})).await;
        asked.status(200).matches_schema("/api/me/friend-requests");
        assert_eq!(asked.body["status"], "REQUESTED");
        let request = asked.body["requestId"].as_str().expect("an id").to_owned();
        let waiting = rui.browser.get("/api/me/friend-requests").await;
        waiting.status(200).matches_schema("/api/me/friend-requests");
        assert_eq!(waiting.body["received"][0]["id"], request.as_str());
        let theirs = rui.browser.get(&format!("/api/users/{}/friendship", ana.id)).await;
        theirs.status(200);
        assert_eq!(
            (theirs.body["status"].clone(), theirs.body["requestId"].clone()),
            (json!("RECEIVED"), json!(request))
        );
        rui.browser.post(&format!("/api/me/friend-requests/{request}/accept"), json!({})).await.status(204);
        rui.browser
            .post(&format!("/api/me/friend-requests/{request}/accept"), json!({}))
            .await
            .problem(404, "FRIEND_REQUEST_NOT_FOUND");
        let friends = ana.browser.get("/api/me/friends").await;
        friends.status(200).matches_schema("/api/me/friends");
        assert_eq!(friends.body[0]["person"]["id"], rui.id.as_str());

        let followed = eva.browser.put(&format!("/api/users/{}/follow", ana.id), json!({})).await;
        followed.status(200).matches_schema("/api/users/{userId}/follow");
        assert_eq!(
            (followed.body["followers"].clone(), followed.body["followedByMe"].clone()),
            (json!(1), json!(true))
        );
        eva.browser
            .put(&format!("/api/users/{}/follow", eva.id), json!({}))
            .await
            .problem(400, "CANNOT_FOLLOW_YOURSELF");
        let list = rui.browser.get(&format!("/api/users/{}/followers", ana.id)).await;
        list.status(200).matches_schema("/api/users/{userId}/followers");
        assert_eq!(list.body["total"], 1);
        ana.browser.put("/api/me/follow-privacy", json!({"visibility": "ONLY_ME"})).await.status(200);
        ana.browser
            .put("/api/me/follow-privacy", json!({"visibility": "FRIENDS"}))
            .await
            .problem(400, "FOLLOW_VISIBILITY_INVALID");
        rui.browser.get(&format!("/api/users/{}/followers", ana.id)).await.problem(403, "FOLLOW_LISTS_PRIVATE");
        let hidden = rui.browser.get(&format!("/api/users/{}/follow", ana.id)).await;
        assert!(hidden.body["followers"].is_null() && hidden.body["listsVisible"] == false);
        ana.browser.delete(&format!("/api/me/followers/{}", eva.id)).await.status(204);

        let look =
            ana.browser.put("/api/me/look", json!({"accent": "teal", "links": [{"url": "github.com/ana"}]})).await;
        look.status(200).matches_schema("/api/me/look");
        assert_eq!(look.body["links"][0]["url"], "https://github.com/ana");
        ana.browser.put("/api/me/look", json!({"accent": "red"})).await.problem(400, "PROFILE_ACCENT_INVALID");
        let seen = rui.browser.get(&format!("/api/users/{}/look", ana.id)).await;
        assert_eq!(seen.body["accent"], "teal");

        let sharing = ana.browser.put("/api/me/activity-sharing", json!({"shareWithFriends": false})).await;
        sharing.status(200);
        assert_eq!(
            (sharing.body["shareWithFriends"].clone(), sharing.body["shareClosedClubJoins"].clone()),
            (json!(false), json!(false))
        );
        ana.browser.get("/api/me/feed").await.status(200).matches_schema("/api/me/feed");

        // Ana blocks Rui: their friendship ends; to Rui her profile's parts answer the one 404 (#1630)
        ana.browser.send(Method::PUT, &format!("/api/me/blocks/{}", rui.id), None).await.status(204);
        let blocked = ana.browser.get("/api/me/blocks").await;
        blocked.status(200).matches_schema("/api/me/blocks");
        assert_eq!(blocked.body[0]["person"]["id"], rui.id.as_str());
        assert_eq!(ana.browser.get("/api/me/friends").await.body, json!([]));
        rui.browser.get(&format!("/api/users/{}/look", ana.id)).await.problem(404, "USER_NOT_FOUND");
        rui.browser.get(&format!("/api/users/{}/follow", ana.id)).await.problem(404, "USER_NOT_FOUND");
        let none = rui.browser.get(&format!("/api/users/{}/friendship", ana.id)).await;
        assert_eq!(none.body["status"], "NONE");
        ana.browser
            .send(Method::PUT, &format!("/api/me/blocks/{}", ana.id), None)
            .await
            .problem(400, "CANNOT_BLOCK_YOURSELF");
        ana.browser.delete(&format!("/api/me/blocks/{}", rui.id)).await.status(204);
    });
}
