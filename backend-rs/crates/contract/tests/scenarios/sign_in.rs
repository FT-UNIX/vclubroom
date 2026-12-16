//! Signing in itself (#597 C2): the login, the second factor's step, logging out, "Confirm it's you" and the password
//! routes, as Java answers them. They pass against Java first; with BACKEND_RS_WHOAMI=rust-login the same answers come
//! from Rust. Which cookie holds the session (Java's SESSION, Rust's __Host-vc_session) is never asked: only what a
//! browser sees.

use contract::{Answer, Client, PASSWORD, person, run};
use serde_json::{Value, json};
use std::time::Duration;

/// A login try, waiting out nginx's per-address limit (5 a minute) as `Client::sign_in` does.
async fn login(browser: &Client, body: Value) -> Answer {
    for _ in 0..8 {
        let answer = browser.post("/api/auth/login", body.clone()).await;
        if answer.body["code"] != "LOGIN_RATE_LIMITED" && answer.status.as_u16() != 503 {
            return answer;
        }
        tokio::time::sleep(Duration::from_secs(10)).await;
    }
    panic!("the login limit never let a try through")
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_login_answers_as_java_s() {
    run(async {
        let sam = person("signin").await;
        let browser = Client::browser();
        browser.get("/api/auth/csrf").await.status(204);
        assert!(browser.cookie("XSRF-TOKEN").is_some(), "the CSRF cookie comes first");
        login(&browser, json!({ "username": "", "password": PASSWORD })).await.problem(400, "VALIDATION_FAILED");
        login(&browser, json!({ "username": sam.username, "password": "not the password" }))
            .await
            .problem(401, "INVALID_CREDENTIALS");
        let before = browser.cookie("XSRF-TOKEN");
        let signed = login(&browser, json!({ "username": sam.username.to_uppercase(), "password": PASSWORD })).await;
        signed.status(200).matches_schema("/api/auth/login"); // Java documents login's 200 as MeResponse
        assert_eq!(signed.body["id"], sam.id.as_str());
        // A deliberate difference (#597 C2): Rust gives a sign-in a new CSRF token; Java's login (AuthController, only
        // ChangeSessionIdAuthenticationStrategy) keeps the one the browser had. Asked only where Rust signs in.
        if std::env::var("HARNESS_MODE").as_deref() == Ok("login") {
            assert_ne!(browser.cookie("XSRF-TOKEN"), before, "a sign-in gets a new CSRF token");
        }
        browser.get("/api/me").await.status(200);
        // nothing waits for a second factor here
        assert_eq!(browser.get("/api/auth/two-factor").await.status(200).body["waiting"], false);
        browser.post("/api/auth/two-factor", json!({ "code": "123456" })).await.problem(409, "NO_SIGN_IN_WAITING");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn logging_out_ends_the_session_and_clears_the_cache() {
    run(async {
        let lou = person("logout").await;
        let out = lou.browser.post("/api/auth/logout", json!({})).await;
        out.status(204);
        assert!(out.header("Clear-Site-Data").is_some_and(|v| v.contains("cache")), "#1188: nothing of theirs stays");
        lou.browser.get("/api/me").await.status_and_code_if_any(401, "SESSION_ENDED");
        // logging out again, signed out: still 204, with the CSRF token any change needs (both backends refuse one
        // without: 403)
        let nobody = Client::browser();
        nobody.get("/api/auth/csrf").await.status(204);
        nobody.post("/api/auth/logout", json!({})).await.status(204);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn confirming_it_s_you_and_the_password_routes_say_what_went_wrong() {
    run(async {
        let pia = person("confirm").await;
        pia.browser
            .post("/api/me/confirm-identity", json!({ "password": "wrong" }))
            .await
            .problem(400, "PASSWORD_WRONG");
        pia.browser.post("/api/me/confirm-identity", json!({ "password": "" })).await.problem(400, "PROOF_REQUIRED");
        pia.browser.post("/api/me/confirm-identity", json!({ "password": PASSWORD })).await.status(204);
        pia.browser
            .put("/api/me/password", json!({ "currentPassword": "wrong", "newPassword": "a brand new password" }))
            .await
            .problem(422, "WRONG_PASSWORD");
        pia.browser
            .put("/api/me/sign-in-methods/temporary-password", json!({ "newPassword": "a brand new password" }))
            .await
            .problem(422, "NO_TEMPORARY_PASSWORD");
    });
}
