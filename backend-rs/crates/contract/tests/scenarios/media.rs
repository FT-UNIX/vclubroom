//! Uploads (Java's `MediaController`), moving in E61-S07: a slot, the file straight to storage, then completing it.
//! The happy path runs in presence's and emoji's scenarios ([`crate::presence::upload`]); these are the refusals, in
//! Java's order, with Media's own person.

use contract::{Client, Mode, SETTINGS, person, run};
use serde_json::json;
use tokio::sync::OnceCell;

use crate::presence::{PNG, upload};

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

/// #1468: a picture is stored without what it says besides its pixels, and its upload link, still good for a few
/// minutes, can't put the original back.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_picture_loses_its_metadata_and_its_upload_link_can_t_bring_it_back() {
    // #1468, #1512: Rust's upload completion only; Java's never stripped or sniffed (its route is Rust's since S07)
    if SETTINGS.mode == Mode::Java {
        return;
    }
    run(async {
        let mia = mia().await;
        // The test picture with a text chunk after its header: where a camera's or an editor's words go. A well-formed
        // chunk (its length, and its CRC over type and data), so it's the metadata that goes, not a broken file.
        let text: &[u8] = b"tEXtLocation\0secret 38.7N";
        let mut tagged = PNG[..33].to_vec();
        tagged.extend_from_slice(&u32::try_from(text.len() - 4).expect("short").to_be_bytes());
        tagged.extend_from_slice(text);
        tagged.extend_from_slice(&png_crc(text).to_be_bytes());
        tagged.extend_from_slice(&PNG[33..]);
        let open = mia
            .post(
                "/api/media/uploads",
                slot("PROFILE_PICTURE", "image/png", u64::try_from(tagged.len()).expect("small")),
            )
            .await;
        open.status(201);
        let put = || async {
            let mut put =
                contract::plain_client().put(open.body["uploadUrl"].as_str().expect("a link")).body(tagged.clone());
            for (name, values) in open.body["headers"].as_object().into_iter().flatten() {
                for value in values.as_array().into_iter().flatten().filter_map(|v| v.as_str()) {
                    put = put.header(name, value);
                }
            }
            put.send().await.expect("the upload").status()
        };
        assert!(put().await.is_success());
        let media = open.body["mediaId"].as_str().expect("its id");
        let done = mia.post(&format!("/api/media/{media}/complete"), json!({})).await;
        done.status(200);
        assert_eq!(done.body["sizeBytes"], PNG.len(), "{}", done.body);

        let mine = mia.post("/api/me/picture/upload", json!({"mediaId": media})).await;
        mine.status(200);
        let url = mine.body["url"].as_str().expect("the picture's link").to_owned();
        let stored = || async {
            let file = contract::plain_client().get(&url).send().await.expect("the file");
            file.bytes().await.expect("its bytes").to_vec()
        };
        assert_eq!(stored().await, PNG.as_slice(), "the pixels, nothing else");
        let _ = put().await; // the old link, again: it writes nowhere that's shown
        assert_eq!(stored().await, PNG.as_slice());
    });
}

/// PNG's CRC-32 (ISO 3309, the zlib one) over a chunk's type and data.
fn png_crc(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffff_u32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

/// Puts `bytes` through a slot's upload link with the headers it gave (a browser sets Content-Length itself).
async fn put_through(open: &serde_json::Value, bytes: Vec<u8>) -> reqwest::StatusCode {
    let mut put = contract::plain_client().put(open["uploadUrl"].as_str().expect("a link")).body(bytes);
    for (name, values) in open["headers"].as_object().into_iter().flatten() {
        if name.eq_ignore_ascii_case("content-length") {
            continue;
        }
        for value in values.as_array().into_iter().flatten().filter_map(|v| v.as_str()) {
            put = put.header(name, value);
        }
    }
    put.send().await.expect("the upload").status()
}

/// #1512: a small file claiming a huge picture, and a page sent as a picture, are refused at completion; an upload
/// link writes exactly the size it was made for.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_picture_bomb_a_page_as_a_picture_and_a_longer_file_are_refused() {
    // #1468, #1512: Rust's upload completion only; Java's never stripped or sniffed (its route is Rust's since S07)
    if SETTINGS.mode == Mode::Java {
        return;
    }
    run(async {
        let mia = mia().await;
        let mut bomb = PNG.to_vec();
        bomb[16..24].copy_from_slice(&[0, 0, 0x4e, 0x20, 0, 0, 0x4e, 0x20]); // IHDR: 20000 × 20000
        let page = b"<html><script>alert(1)</script></html>".to_vec();
        // The bomb gets its own code, with the limit (#1512: the app says how many megapixels fit)
        for (bytes, what, code) in
            [(bomb, "a picture bomb", "MEDIA_TOO_MANY_PIXELS"), (page, "a page", "MEDIA_REJECTED")]
        {
            let open = mia.post("/api/media/uploads", slot("POST_ATTACHMENT", "image/png", bytes.len() as u64)).await;
            open.status(201);
            assert!(put_through(&open.body, bytes).await.is_success(), "{what}: stored before the check");
            let media = open.body["mediaId"].as_str().expect("its id");
            let done = mia.post(&format!("/api/media/{media}/complete"), json!({})).await;
            done.status(422);
            assert_eq!(done.body["code"], code, "{what}");
        }

        let open = mia.post("/api/media/uploads", slot("POST_ATTACHMENT", "image/png", PNG.len() as u64)).await;
        open.status(201);
        let longer = [PNG.as_slice(), &[0; 1000]].concat();
        assert!(!put_through(&open.body, longer).await.is_success(), "the length is signed");
        assert!(put_through(&open.body, PNG.to_vec()).await.is_success());
    });
}

fn uuid_like() -> &'static str {
    "00000000-0000-4000-8000-000000000000"
}
