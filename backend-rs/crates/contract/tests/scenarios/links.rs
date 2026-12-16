//! #597 C3: "Forgot password?" and the admin's login link, as Java answers them; with BACKEND_RS_WHOAMI=rust-login the
//! same answers come from Rust. The reset link arrives by email (Mailpit); without Mailpit the reset part skips.

use contract::{Client, SETTINGS, emails_to, person, run};
use serde_json::json;

/// The token in a reset email's link.
fn token_in(text: &str) -> Option<String> {
    let at = text.find("/reset-password?token=")? + "/reset-password?token=".len();
    Some(text[at..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect())
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_reset_link_sets_the_password_once_and_ends_the_sessions() {
    run(async {
        let ana = person("reset").await;
        let anon = Client::browser();
        anon.get("/api/auth/csrf").await.status(204);
        // the same answer whoever is asked for
        anon.post("/api/public/password-reset", json!({ "loginOrEmail": "nobody-by-that-name" })).await.status(204);
        anon.post("/api/public/password-reset", json!({ "loginOrEmail": ana.username })).await.status(204);
        if SETTINGS.mailpit.is_none() {
            return;
        }
        let address = format!("{}@harness.invalid", ana.username);
        let mails = emails_to(&address, |s| s.contains("Reset your")).await;
        let (_, _, text) = mails.iter().find(|(s, ..)| s.contains("Reset your")).expect("the reset email");
        let token = token_in(text).expect("a link with its token");

        anon.post("/api/public/password-reset/confirm", json!({ "token": token, "newPassword": "short" }))
            .await
            .problem(400, "WEAK_PASSWORD");
        anon.post(
            "/api/public/password-reset/confirm",
            json!({ "token": token, "newPassword": "a brand new password" }),
        )
        .await
        .status(204);
        anon.post(
            "/api/public/password-reset/confirm",
            json!({ "token": token, "newPassword": "yet another password" }),
        )
        .await
        .problem(400, "RESET_LINK_INVALID");
        // the browser that was signed in is signed out, and the new password signs in (Client::sign_in waits out
        // nginx's login limit)
        ana.browser.get("/api/me").await.status(401);
        Client::sign_in(&ana.username, "a brand new password").await.get("/api/me").await.status(200);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn opening_a_login_link_uses_nothing_up() {
    run(async {
        let anon = Client::anonymous();
        // nothing is used up on any leg (#1221 is Java's too); both backends answer 303
        let opened = anon.get("/api/public/sign-in-link?token=abc_DEF-1").await;
        opened.status(303);
        // Java's sendRedirect may write the address in front; the path is what both must agree on
        assert!(opened.header("location").is_some_and(|l| l.ends_with("/sign-in-link?token=abc_DEF-1")), "{opened:?}");
        let bare = anon.get("/api/public/sign-in-link").await;
        bare.status(303);
        assert!(bare.header("location").is_some_and(|l| l.ends_with("/login?error=link")), "{bare:?}");
        anon.get("/api/public/sign-in-link/preview?token=not-a-link").await.problem(404, "SIGN_IN_LINK_INVALID");
        let browser = Client::browser();
        browser.get("/api/auth/csrf").await;
        browser
            .post("/api/public/sign-in-link", json!({ "token": "not-a-link" }))
            .await
            .problem(404, "SIGN_IN_LINK_INVALID");
    });
}
