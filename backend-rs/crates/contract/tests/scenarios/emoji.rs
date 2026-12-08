//! Custom emoji (Java's `EmojiController`), moving in E61-S06. A club's set is managed by its owner and seen by its
//! members; the Community's by admins. Each scenario founds its own club with emoji's own two people.

use contract::{Client, Person, RUN, cast, person, run};
use serde_json::{Value, json};
use tokio::sync::OnceCell;

use crate::goals::club;
use crate::presence::{PNG, upload};

/// Emoji's people: Eli and Ema.
struct People {
    eli: Person,
    ema: Person,
}

static PEOPLE: OnceCell<People> = OnceCell::const_new();

async fn people() -> &'static People {
    PEOPLE.get_or_init(|| async { People { eli: person("eli").await, ema: person("ema").await } }).await
}

/// A name unique to this run, as the Community's set outlives it.
fn unique(name: &str) -> String {
    let run: String = RUN.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_lowercase();
    format!("{name}_{}", &run[run.len().saturating_sub(12)..])
}

async fn add(who: &Client, path: &str, name: &str, media: &str) -> contract::Answer {
    who.post(path, json!({"name": name, "mediaId": media, "animated": false})).await
}

fn names(set: &Value) -> Vec<&str> {
    set["emoji"].as_array().into_iter().flatten().filter_map(|e| e["name"].as_str()).collect()
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn owners_manage_their_club_s_emoji_and_members_see_them() {
    run(async {
        let p = people().await;
        let (owner, member) = (&p.eli, &p.ema);
        let outsider = &cast().await.rui;
        let club = club(owner, &[member]).await;
        let path = format!("/api/clubs/{club}/emoji");

        let image = upload(&owner.browser, "EMOJI").await;
        let added = add(&owner.browser, &path, ":Party_Parrot:", &image).await;
        added.status(201).matches_schema("/api/clubs/{clubId}/emoji");
        assert_eq!(added.body["name"], "party_parrot");
        assert_eq!(added.body["clubId"], club.as_str());
        assert_eq!(added.body["addedBy"]["id"], owner.id.as_str());
        let url = added.body["url"].as_str().expect("the image's link").to_owned();
        let fetched = reqwest::get(&url).await.expect("the image's link");
        assert_eq!(fetched.status(), 200, "{url}");
        assert_eq!(fetched.bytes().await.expect("its bytes").as_ref(), PNG.as_slice());

        let other = upload(&owner.browser, "EMOJI").await;
        add(&owner.browser, &path, "party_parrot", &other).await.problem(422, "EMOJI_NAME_TAKEN");
        add(&owner.browser, &path, "a", &other).await.problem(400, "EMOJI_NAME_INVALID");
        owner.browser.post(&path, json!({"name": "blank"})).await.problem(400, "EMOJI_IMAGE_REQUIRED");
        let theirs = upload(&member.browser, "EMOJI").await;
        add(&member.browser, &path, "mine", &theirs).await.problem(403, "EMOJI_MANAGE_REQUIRED");
        add(&owner.browser, &path, "stolen", &theirs).await.problem(422, "MEDIA_NOT_ATTACHABLE");

        let seen = member.browser.get(&path).await;
        seen.status(200).matches_schema("/api/clubs/{clubId}/emoji");
        assert_eq!(names(&seen.body), ["party_parrot"]);
        assert_eq!((seen.body["canManage"].as_bool(), seen.body["max"].as_i64()), (Some(false), Some(50)));
        assert_eq!(seen.body["emoji"][0]["addedBy"], Value::Null, "managers only");
        let managed = owner.browser.get(&path).await;
        assert_eq!(managed.body["canManage"], true);
        assert_eq!(managed.body["emoji"][0]["addedBy"]["id"], owner.id.as_str());
        assert!(managed.body["emoji"][0]["addedAt"].is_string());
        outsider.browser.get(&path).await.problem(403, "NOT_A_MEMBER");

        let reader = Client::token(&member.token(&["clubs:read"]).await);
        assert_eq!(names(&reader.get(&path).await.status(200).body), ["party_parrot"]);

        let id = added.body["id"].as_str().expect("its id");
        member.browser.delete(&format!("/api/emoji/{id}")).await.problem(403, "EMOJI_MANAGE_REQUIRED");
        owner.browser.delete(&format!("/api/emoji/{id}")).await.status(204);
        assert_eq!(names(&owner.browser.get(&path).await.body), Vec::<&str>::new());
        owner.browser.delete(&format!("/api/emoji/{id}")).await.problem(404, "EMOJI_NOT_FOUND");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn the_community_s_set_is_for_admins_and_admins_remove_any_emoji() {
    run(async {
        let p = people().await;
        let admin = &cast().await.admin;
        let owner = &p.ema;
        let club = club(owner, &[]).await;

        let image = upload(&owner.browser, "EMOJI").await;
        add(&owner.browser, "/api/community/emoji", "nope", &image).await.problem(403, "EMOJI_MANAGE_REQUIRED");
        let name = unique("wave");
        let wave = add(admin, "/api/community/emoji", &name, &upload(admin, "EMOJI").await).await;
        wave.status(201).matches_schema("/api/community/emoji");
        assert_eq!(wave.body["clubId"], Value::Null);
        let community = owner.browser.get("/api/community/emoji").await;
        community.status(200).matches_schema("/api/community/emoji");
        assert_eq!(community.body["canManage"], false);
        assert!(names(&community.body).contains(&name.as_str()));
        let token = Client::token(&owner.token(&["clubs:read"]).await);
        token.get("/api/community/emoji").await.problem(403, "TOKEN_NOT_ALLOWED");

        let rude = add(&owner.browser, &format!("/api/clubs/{club}/emoji"), "rude", &image).await;
        rude.status(201);
        admin.delete(&format!("/api/emoji/{}", rude.body["id"].as_str().unwrap())).await.status(204);
        admin.delete(&format!("/api/emoji/{}", wave.body["id"].as_str().unwrap())).await.status(204);
        assert!(!names(&owner.browser.get("/api/community/emoji").await.body).contains(&name.as_str()));
    });
}
