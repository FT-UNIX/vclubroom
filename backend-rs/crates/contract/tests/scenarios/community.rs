//! The Community's posts, topics and pins, and a moderator's removal (Java's `CommunityController` and the post half of
//! `ModerationController`), moving in E61-S09c. Every person is new to the run, so their posts are the only ones
//! they're asked about.

use contract::{cast, person, run};
use serde_json::json;

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn people_post_reply_react_repost_and_pin_in_the_community() {
    run(async {
        let ana = person("cmana").await;
        let rui = person("cmrui").await;
        let topics = ana.browser.get("/api/community/topics").await;
        topics.status(200).matches_schema("/api/community/topics");
        let general = topics.body.as_array().into_iter().flatten().find(|t| t["slug"] == "general").expect("General");
        let general = general["id"].as_str().expect("an id").to_owned();

        let posts = |p: &'static str| async move {
            ana.browser.post("/api/community/posts", json!({"topicId": general, "body": p})).await
        };
        ana.browser
            .post("/api/community/posts", json!({"body": "no topic"}))
            .await
            .problem(400, "COMMUNITY_TOPIC_INVALID");
        ana.browser
            .post("/api/community/posts", json!({"topicId": general, "body": " "}))
            .await
            .problem(400, "COMMUNITY_POST_EMPTY");
        let post = posts("Hello, Community").await;
        post.status(201).matches_schema("/api/community/posts");
        let id = post.body["id"].as_str().expect("an id").to_owned();
        assert_eq!((post.body["mine"].as_bool(), post.body["deleted"].as_bool()), (Some(true), Some(false)));

        let reply = rui.browser.post("/api/community/posts", json!({"replyTo": id, "body": "Welcome"})).await;
        reply.status(201);
        assert_eq!(reply.body["rootId"], id.as_str());
        let thread = rui.browser.get(&format!("/api/community/posts/{id}")).await;
        thread.status(200).matches_schema("/api/community/posts/{postId}");
        assert_eq!(
            (thread.body["post"]["replyCount"].as_i64(), thread.body["replies"].as_array().map(Vec::len)),
            (Some(1), Some(1))
        );

        let page = rui.browser.get("/api/community/posts?topic=general").await;
        page.status(200).matches_schema("/api/community/posts");
        assert!(page.body["items"].as_array().into_iter().flatten().any(|p| p["id"] == id.as_str()));
        rui.browser.get("/api/community/posts?before=yesterday").await.status(400);

        let reacted = rui.browser.put(&format!("/api/community/posts/{id}/reactions/🎉"), json!({})).await;
        reacted.status(200).matches_schema("/api/community/posts/{postId}/reactions/{emoji}");
        assert_eq!(reacted.body["reactionCounts"]["🎉"].as_i64(), Some(1));
        rui.browser
            .put(&format!("/api/community/posts/{id}/reactions/hi"), json!({}))
            .await
            .problem(400, "UNKNOWN_REACTION");
        let unreacted = rui.browser.delete(&format!("/api/community/posts/{id}/reactions/🎉")).await;
        assert_eq!(unreacted.body["myReactions"], json!([]));

        let reposted = rui.browser.put(&format!("/api/community/posts/{id}/repost"), json!({})).await;
        reposted.status(200).matches_schema("/api/community/posts/{postId}/repost");
        assert_eq!(
            (reposted.body["repostCount"].as_i64(), reposted.body["repostedByMe"].as_bool()),
            (Some(1), Some(true))
        );
        let back = rui.browser.delete(&format!("/api/community/posts/{id}/repost")).await;
        assert_eq!(back.body["repostCount"].as_i64(), Some(0));

        rui.browser
            .put("/api/me/pinned-community-post", json!({"postId": id}))
            .await
            .problem(400, "COMMUNITY_CANNOT_PIN");
        ana.browser.put("/api/me/pinned-community-post", json!({"postId": id})).await.status(204);
        let pinned = rui.browser.get(&format!("/api/users/{}/pinned-community-post", ana.id)).await;
        pinned.status(200).matches_schema("/api/users/{userId}/pinned-community-post");
        assert_eq!(pinned.body["id"], id.as_str());
        ana.browser.put("/api/me/pinned-community-post", json!({"postId": null})).await.status(204);
        rui.browser.get(&format!("/api/users/{}/pinned-community-post", ana.id)).await.status(204);

        rui.browser.delete(&format!("/api/community/posts/{id}")).await.problem(403, "COMMUNITY_NOT_YOURS");
        ana.browser.delete(&format!("/api/community/posts/{id}")).await.status(204);
        rui.browser.get(&format!("/api/community/posts/{id}")).await.problem(404, "COMMUNITY_POST_NOT_FOUND");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn moderators_remove_posts_which_keep_their_place_as_removed() {
    run(async {
        let c = cast().await;
        let ana = person("cmrana").await;
        let topics = ana.browser.get("/api/community/topics").await;
        let general = topics.body[0]["id"].as_str().expect("a topic").to_owned();
        let post = ana.browser.post("/api/community/posts", json!({"topicId": general, "body": "buy now"})).await;
        let id = post.body["id"].as_str().expect("an id").to_owned();
        let reply = c.rui.browser.post("/api/community/posts", json!({"replyTo": id, "body": "spam"})).await;
        let reply = reply.body["id"].as_str().expect("an id").to_owned();

        ana.browser
            .post(&format!("/api/community/posts/{reply}/remove"), json!({}))
            .await
            .problem(403, "NOT_A_COMMUNITY_MODERATOR");
        let removed = c
            .admin
            .post(&format!("/api/community/posts/{reply}/remove"), json!({"reason": "Spam", "note": "links"}))
            .await;
        removed.status(204);
        c.admin.post(&format!("/api/community/posts/{reply}/remove"), json!({})).await.status(204);
        let thread = ana.browser.get(&format!("/api/community/posts/{id}")).await;
        let shown = &thread.body["replies"][0];
        assert_eq!((shown["deleted"].as_bool(), shown["hidden"].as_bool()), (Some(true), Some(true)));
        assert!(shown["body"].is_null() && shown["author"].is_null());
    });
}
