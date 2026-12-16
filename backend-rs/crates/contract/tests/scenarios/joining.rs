//! My join requests still waiting (#1369): GET /api/me/join-requests, the same on both backends while Java serves it.
//! Invite links (#598 F4): made, listed, opened, used and revoked, and the logged-out page and the bots' head.

use contract::{Client, RUN, cast, person, run};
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

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn an_invite_link_lets_someone_in_until_it_is_revoked() {
    run(async {
        let admin = &cast().await.admin;
        let (owner, guest, late) = (person("ilo").await, person("ilg").await, person("ill").await);
        let name = format!("Linked {}", *RUN);
        let created = owner
            .browser
            .post("/api/clubs", json!({"name": name, "category": "Culture", "tags": [], "joinPolicy": "APPROVAL"}))
            .await;
        created.status(201);
        let club = created.body["id"].as_str().expect("the club's id").to_owned();
        admin.post(&format!("/api/admin/clubs/{club}/approve"), json!({})).await.status(200);
        let links = format!("/api/clubs/{club}/invite-links");

        owner.browser.post(&links, json!({"expiresInHours": 48})).await.problem(400, "INVITE_LINK_EXPIRY_INVALID");
        guest.browser.post(&links, json!({"expiresInHours": 24})).await.problem(403, "PERMISSION_DENIED");
        let made = owner.browser.post(&links, json!({"expiresInHours": 24, "maxUses": 5})).await;
        made.status(201).matches_schema("/api/clubs/{clubId}/invite-links");
        let path = made.body["path"].as_str().expect("the link's path").to_owned();
        let token = path.strip_prefix("/invite/").expect("an invite path").to_owned();
        let id = made.body["details"]["id"].as_str().expect("the link's id").to_owned();
        let listed = owner.browser.get(&links).await;
        listed.status(200).matches_schema("/api/clubs/{clubId}/invite-links");
        assert_eq!(listed.body[0]["id"], json!(id), "{}", listed.body);

        // logged out: the page and the bots' head, never the inviter
        let public = Client::anonymous().get(&format!("/api/public/invites/{token}")).await;
        public.status(200).matches_schema("/api/public/invites/{token}");
        assert_eq!(
            (public.body["state"].as_str(), public.body["club"]["name"].as_str()),
            (Some("ACTIVE"), Some(name.as_str()))
        );
        let head = Client::anonymous().get(&format!("/api/public/invites/{token}/preview.html")).await;
        head.status(200);
        assert!(head.header("content-type").is_some_and(|t| t.starts_with("text/html")), "{:?}", head.headers);
        let html = String::from_utf8_lossy(&head.bytes);
        assert!(html.contains(&format!("<title>{name} on Clubroom</title>")), "{html}");

        // signed in: the page, then in at once
        let seen = guest.browser.get(&format!("/api/invite-links/{token}")).await;
        seen.status(200).matches_schema("/api/invite-links/{token}");
        assert_eq!((seen.body["state"].as_str(), seen.body["alreadyMember"].as_bool()), (Some("ACTIVE"), Some(false)));
        let joined = guest.browser.post(&format!("/api/invite-links/{token}/join"), json!({})).await;
        joined.status(200).matches_schema("/api/invite-links/{token}/join");
        assert!(joined.body["membershipId"].is_string(), "{}", joined.body);
        assert!(joined.body["landingPath"].as_str().is_some_and(|p| p.starts_with("/c/")), "{}", joined.body);

        // revoked: still listed, and nobody else gets in
        owner.browser.delete(&format!("{links}/{id}")).await.status(204);
        let after = owner.browser.get(&links).await;
        assert_eq!(after.body[0]["state"], json!("REVOKED"), "{}", after.body);
        late.browser
            .post(&format!("/api/invite-links/{token}/join"), json!({}))
            .await
            .problem(422, "INVITE_LINK_REVOKED");
        assert_eq!(
            // a new address: nginx keeps the public answer 10 s (the micro-cache), so the one above may still be served
            Client::anonymous().get(&format!("/api/public/invites/{token}?after=revoke")).await.body["state"],
            json!("UNAVAILABLE")
        );
        late.browser.get("/api/invite-links/no-such-link").await.problem(404, "INVITE_LINK_NOT_FOUND");
    });
}
