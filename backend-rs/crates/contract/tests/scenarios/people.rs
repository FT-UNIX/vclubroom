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

        // Ana blocks Rui: their friendship ends; her profile stays as anyone sees it, and nothing says blocked (U-152 A)
        ana.browser.send(Method::PUT, &format!("/api/me/blocks/{}", rui.id), None).await.status(204);
        let blocked = ana.browser.get("/api/me/blocks").await;
        blocked.status(200).matches_schema("/api/me/blocks");
        assert_eq!(blocked.body[0]["person"]["id"], rui.id.as_str());
        assert_eq!(ana.browser.get("/api/me/friends").await.body, json!([]));
        rui.browser
            .get(&format!("/api/users/{}/look", ana.id))
            .await
            .status(200)
            .matches_schema("/api/users/{userId}/look");
        rui.browser.get(&format!("/api/users/{}/follow", ana.id)).await.status(200);
        let nobody = uuid::Uuid::new_v4();
        rui.browser.get(&format!("/api/users/{nobody}/follow")).await.problem(404, "USER_NOT_FOUND"); // missing: the 404
        let none = rui.browser.get(&format!("/api/users/{}/friendship", ana.id)).await;
        assert_eq!(none.body["status"], "NONE");
        ana.browser
            .send(Method::PUT, &format!("/api/me/blocks/{}", ana.id), None)
            .await
            .problem(400, "CANNOT_BLOCK_YOURSELF");
        ana.browser.delete(&format!("/api/me/blocks/{}", rui.id)).await.status(204);
    });
}

/// #1246: the feed shows what is, on either backend: a join that ended leaves it, and a post's excerpt is its first
/// 139 characters and "…" (PT-12), never half an emoji.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_feed_drops_an_ended_join_and_cuts_on_characters() {
    run(async {
        let (owner, joiner) = (person("fdown").await, person("fdjoin").await);
        let asked = owner.browser.post("/api/me/friend-requests", json!({"userId": joiner.id})).await;
        let request = asked.body["requestId"].as_str().expect("an id").to_owned();
        joiner.browser.post(&format!("/api/me/friend-requests/{request}/accept"), json!({})).await.status(204);
        let club = crate::goals::club(&owner, &[&joiner]).await;
        let joined_in_feed = |page: &serde_json::Value| {
            page["items"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|i| i["kind"] == "JOINED_CLUB" && i["clubId"] == club.as_str())
        };
        let mut seen = false;
        for _ in 0..50 {
            // the join's row is written as the join commits, or by its handler a moment later
            if joined_in_feed(&owner.browser.get("/api/me/feed").await.body) {
                seen = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        assert!(seen, "a friend's join shows");
        joiner.browser.delete(&format!("/api/clubs/{club}/members/me")).await.status(204);
        assert!(!joined_in_feed(&owner.browser.get("/api/me/feed").await.body), "an ended join doesn't");

        let spaces = owner.browser.get(&format!("/api/clubs/{club}/spaces")).await;
        let forum = spaces
            .body
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|s| s["channels"].as_array().into_iter().flatten())
            .find(|c| c["type"] == "FORUM")
            .and_then(|c| c["id"].as_str())
            .expect("the club's forum")
            .to_owned();
        let body = "🤖".repeat(141);
        let post =
            owner.browser.post(&format!("/api/channels/{forum}/posts"), json!({"title": "Robots", "body": body})).await;
        post.status(201);
        let id = post.body["id"].as_str().expect("the post's id").to_owned();
        joiner.browser.post(&format!("/api/clubs/{club}/join"), json!({})).await.status(201);
        let mut excerpt = None;
        for _ in 0..50 {
            let page = joiner.browser.get("/api/me/feed").await;
            excerpt = page.body["items"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|i| i["kind"] == "POSTED" && i["targetId"] == id.as_str())
                .and_then(|i| i["excerpt"].as_str().map(str::to_owned));
            if excerpt.is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        assert_eq!(excerpt, Some(format!("{}…", "🤖".repeat(139))));
    });
}
