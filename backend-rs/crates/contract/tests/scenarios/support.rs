//! Help & feedback (Java's `SupportController` and `CantLogInController`), moving in #598 F2: a person's own
//! requests, and "Can't log in" with no session. The sync with the tracker runs in the background either way, so a
//! request's status may already be OPEN when read back.

use contract::{Client, RUN, person, run};
use serde_json::json;

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn people_send_read_and_answer_their_own_requests() {
    run(async {
        let ana = person("help").await;
        let sent = ana
            .browser
            .post(
                "/api/support/tickets",
                json!({
                    "type": "BUG", "title": " The map is blank ", "description": "On every page.",
                    "pageUrl": "/c/chess", "userAgent": "Firefox/140",
                }),
            )
            .await;
        sent.status(201).matches_schema("/api/support/tickets");
        let number = sent.body["number"].as_i64().expect("a number");
        assert_eq!(sent.body["ref"], format!("T-{number}"));
        assert_eq!(
            (sent.body["title"].as_str(), sent.body["status"].as_str()),
            (Some("The map is blank"), Some("RECEIVED"))
        );
        assert_eq!(sent.body["pageUrl"], "/c/chess");

        let mine = ana.browser.get("/api/support/tickets").await;
        mine.status(200).matches_schema("/api/support/tickets");
        assert_eq!(mine.body[0]["number"].as_i64(), Some(number));
        let one = ana.browser.get(&format!("/api/support/tickets/{number}")).await;
        one.status(200).matches_schema("/api/support/tickets/{number}");
        assert_eq!(
            (one.body["canReply"].as_bool(), one.body["messages"].as_array().map(Vec::len)),
            (Some(true), Some(0))
        );

        let replied =
            ana.browser.post(&format!("/api/support/tickets/{number}/messages"), json!({"body": " Firefox "})).await;
        replied.status(201).matches_schema("/api/support/tickets/{number}/messages");
        assert_eq!(
            (replied.body["author"].as_str(), replied.body["body"].as_str()),
            (Some("REPORTER"), Some("Firefox"))
        );

        // one invalid field at a time: Java's validator lists several in no fixed order
        let invalid = |body| async { ana.browser.post("/api/support/tickets", body).await };
        let check = |a: &contract::Answer, field: &str, message: &str| {
            a.problem(400, "VALIDATION_FAILED");
            assert_eq!(a.body["errors"], json!([{"field": field, "message": message}]));
        };
        let a = invalid(json!({"title": "t", "description": "d"})).await;
        check(&a, "type", "must not be null");
        let a = invalid(json!({"type": "BUG", "title": " ", "description": "d"})).await;
        check(&a, "title", "must not be blank");
        let a = invalid(json!({"type": "BUG", "title": "x".repeat(121), "description": "d"})).await;
        check(&a, "title", "size must be between 0 and 120");
        let a = ana.browser.post(&format!("/api/support/tickets/{number}/messages"), json!({"body": ""})).await;
        check(&a, "body", "must not be blank");

        let other = person("help-other").await;
        other.browser.get(&format!("/api/support/tickets/{number}")).await.problem(404, "TICKET_NOT_FOUND");
        other
            .browser
            .post(&format!("/api/support/tickets/{number}/messages"), json!({"body": "Mine?"}))
            .await
            .problem(404, "TICKET_NOT_FOUND");
        Client::anonymous().get("/api/support/tickets").await.status(401);

        // a token needs support:read to read and support:write to send
        let reader = Client::token(&ana.token(&["support:read"]).await);
        reader.get(&format!("/api/support/tickets/{number}")).await.status(200);
        reader.post("/api/support/tickets", json!({"type": "BUG", "title": "t", "description": "d"})).await.status(403);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn anyone_can_say_they_cant_log_in() {
    run(async {
        // a visitor's browser, as the page: Java checks CSRF on public changes too
        let nobody = Client::browser();
        nobody.get("/api/auth/csrf").await;
        let email = format!("h{}-locked@example.test", *RUN);
        let sent = nobody
            .post(
                "/api/public/support/cant-log-in",
                json!({"email": email, "what": "FORGOT_PASSWORD", "fortyTwoLogin": "ana", "proof": "Chess club"}),
            )
            .await;
        sent.status(201);
        assert_eq!(sent.body, json!({}), "never the reference: it would tell a stranger a request exists (#1546)");
        nobody
            .post("/api/public/support/cant-log-in", json!({"email": "not an email"}))
            .await
            .problem(400, "EMAIL_MISSING");
        nobody.post("/api/public/support/cant-log-in", json!({})).await.problem(400, "EMAIL_MISSING");
    });
}
