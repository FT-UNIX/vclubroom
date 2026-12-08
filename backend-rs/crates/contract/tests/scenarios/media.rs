//! Uploads (Java's `MediaController`), moving in E61-S07: a slot, the file straight to storage, then completing it.
//! The happy path runs in presence's and emoji's scenarios ([`crate::presence::upload`]); these are the refusals, in
//! Java's order, with Media's own person.

use contract::{Client, person, run};
use serde_json::json;
use tokio::sync::OnceCell;

use crate::presence::upload;

static MIA: OnceCell<Client> = OnceCell::const_new();

async fn mia() -> &'static Client {
    MIA.get_or_init(|| async { person("mia").await.browser }).await
}

fn slot(purpose: &str, content_type: &str, size: u64) -> serde_json::Value {
    json!({"purpose": purpose, "fileName": "a.png", "contentType": content_type, "sizeBytes": size})
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn upload_slots_refuse_what_java_refuses() {
    run(async {
        let mia = mia().await;
        let bad = mia.post("/api/media/uploads", json!({"fileName": " ", "contentType": "image/png"})).await;
        bad.problem(400, "VALIDATION_FAILED");
        let mut fields: Vec<&str> =
            bad.body["errors"].as_array().into_iter().flatten().filter_map(|e| e["field"].as_str()).collect();
        fields.sort_unstable();
        assert_eq!(fields, ["fileName", "purpose", "sizeBytes"], "{}", bad.body);

        mia.post("/api/media/uploads", slot("EMOJI", "application/pdf", 10))
            .await
            .problem(422, "MEDIA_TYPE_NOT_ALLOWED");
        mia.post("/api/media/uploads", slot("CLUB_AVATAR", "video/mp4", 10))
            .await
            .problem(422, "MEDIA_KIND_NOT_ALLOWED");
        mia.post("/api/media/uploads", slot("EMOJI", "image/jpeg", 10)).await.problem(422, "MEDIA_KIND_NOT_ALLOWED");
        mia.post("/api/media/uploads", slot("EMOJI", "image/png", 256 * 1024 + 1))
            .await
            .problem(422, "MEDIA_TOO_LARGE");
        mia.post("/api/media/uploads", slot("POST_ATTACHMENT", "image/png", 10_485_761))
            .await
            .problem(422, "MEDIA_TOO_LARGE");

        let open = mia.post("/api/media/uploads", slot("POST_ATTACHMENT", "image/png", 70)).await;
        open.status(201).matches_schema("/api/media/uploads");
        assert_eq!(open.body["method"], "PUT");
        assert!(
            open.body["uploadUrl"].as_str().is_some_and(|u| u.contains("/media-private/post_attachment/")),
            "{}",
            open.body
        );
        let pending = open.body["mediaId"].as_str().expect("its id");
        mia.post(&format!("/api/media/{pending}/complete"), json!({})).await.problem(422, "MEDIA_NOT_UPLOADED");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_file_completes_once_and_only_for_its_owner() {
    run(async {
        let mia = mia().await;
        let media = upload(mia, "EVENT_COVER").await;
        let again = mia.post(&format!("/api/media/{media}/complete"), json!({})).await;
        again.problem(422, "MEDIA_NOT_PENDING");
        let other = person("mio").await.browser;
        other.post(&format!("/api/media/{media}/complete"), json!({})).await.problem(404, "MEDIA_NOT_FOUND");
        let nobody = uuid_like();
        mia.post(&format!("/api/media/{nobody}/complete"), json!({})).await.problem(404, "MEDIA_NOT_FOUND");
    });
}

fn uuid_like() -> &'static str {
    "00000000-0000-4000-8000-000000000000"
}
