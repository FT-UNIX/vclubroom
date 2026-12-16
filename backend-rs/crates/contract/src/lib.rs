//! The contract harness (E61-S04): HTTP scenarios that run against the stack through its proxy, so each route meets
//! whichever backend serves it, as in production. Both backends must pass them. CI runs them twice: with
//! `BACKEND_RS_ROUTE_ALL_TO_JAVA=1` on the proxy (everything on Java, `HARNESS_MODE=java`) and with the real routing
//! (`HARNESS_MODE=routed`). A port is done when its area's scenarios pass in both.
//!
//! The scenarios live in `tests/contract.rs` and are `#[ignore]`d, because they need a running stack:
//!
//! ```sh
//! HARNESS_BASE_URL=http://localhost:8080 HARNESS_ADMIN_USERNAME=admin HARNESS_ADMIN_PASSWORD=… \
//!   cargo test -p contract --test contract -- --ignored
//! ```
//!
//! Every run makes its own people, named with a run-unique suffix, and assumes nothing about what's already in the
//! database, so runs can repeat on one stack and run side by side.
//!
//! What a scenario checks: status, problem `code`, and the body against the response schema in Java's committed
//! `OpenAPI` document (`routes/java-openapi.json`), strictly: every property the schema lists must be present (Java
//! writes nulls), and a value may be null only where the schema doesn't mark it required. Additions are allowed
//! (ARCHITECTURE.md §9), so extra properties pass.

#![allow(
    clippy::missing_panics_doc,
    clippy::must_use_candidate,
    reason = "test support: failing a scenario is a panic, and its assertions return Self only for chaining"
)]

use std::sync::{Arc, LazyLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::cookie::{CookieStore, Jar};
use reqwest::{Method, StatusCode, Url};
use serde_json::{Value, json};
use tokio::runtime::Runtime;
use tokio::sync::OnceCell;

pub mod schema;
pub mod stomp;
pub mod two_factor;

/// One runtime for the whole run: reqwest's connection pools belong to the runtime that made them, and the
/// scenarios share signed-in people across tests.
static RUNTIME: LazyLock<Runtime> = LazyLock::new(|| Runtime::new().expect("a tokio runtime"));

/// Held while a scenario runs: scenarios share the run's people (sign-ins are scarce, see [`Client::sign_in`]), and
/// one changing Rui's status while another reads it would make both flaky. The suite takes seconds, one at a time.
static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Runs a scenario on the shared runtime, alone.
pub fn run<F: Future<Output = ()>>(scenario: F) {
    let _alone = ONE_AT_A_TIME.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    RUNTIME.block_on(scenario);
}

/// Which way the proxy routes: everything to Java, or as configured.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Java,
    Routed,
}

#[derive(Debug, Clone)]
pub struct Settings {
    pub base: Url,
    pub mode: Mode,
    pub admin_username: String,
    pub admin_password: String,
    /// The app's public URL, sent as the WebSocket's `Origin` (`HARNESS_ORIGIN`, default the base URL).
    pub origin: String,
    /// The admin's TOTP secret, for a stack with a two-factor key (`HARNESS_ADMIN_TOTP_SECRET`, [`two_factor`]).
    pub admin_totp_secret: Option<String>,
    /// Mailpit's API, where the mail role's emails land (`HARNESS_MAILPIT_URL`; E61-S08). None: the email scenarios
    /// skip.
    pub mailpit: Option<Url>,
}

impl Settings {
    fn from_env() -> Self {
        let var = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
        let base = var("HARNESS_BASE_URL").unwrap_or_else(|| "http://localhost:8080".to_owned());
        Self {
            base: Url::parse(&base).expect("HARNESS_BASE_URL is a URL"),
            mode: match var("HARNESS_MODE").as_deref() {
                Some("java") => Mode::Java,
                // whoami and login (#597 C1, C2): routed, with the sign-in switch on; the scenarios answer the same
                Some("routed" | "whoami" | "login") | None => Mode::Routed,
                Some(other) => panic!("HARNESS_MODE is java, routed, whoami or login, not {other:?}"),
            },
            admin_username: var("HARNESS_ADMIN_USERNAME").unwrap_or_else(|| "admin".to_owned()),
            admin_password: var("HARNESS_ADMIN_PASSWORD").expect("HARNESS_ADMIN_PASSWORD (the bootstrap admin's)"),
            origin: var("HARNESS_ORIGIN").unwrap_or_else(|| base.trim_end_matches('/').to_owned()),
            admin_totp_secret: var("HARNESS_ADMIN_TOTP_SECRET"),
            mailpit: var("HARNESS_MAILPIT_URL").map(|u| Url::parse(&u).expect("HARNESS_MAILPIT_URL is a URL")),
        }
    }
}

pub static SETTINGS: LazyLock<Settings> = LazyLock::new(Settings::from_env);

/// A run-unique suffix for names: 8 lowercase letters from the time in milliseconds and the process id. Letters
/// only (#1875): a digit pair could spell "42", which app names may only carry once an admin checked them (#581),
/// so a run drawing it failed the OIDC scenario.
pub static RUN: LazyLock<String> = LazyLock::new(|| {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    run_suffix(ms.wrapping_mul(31).wrapping_add(u128::from(std::process::id())))
});

fn run_suffix(mixed: u128) -> String {
    let mut n = mixed % 26u128.pow(8);
    let mut s = String::new();
    for _ in 0..8 {
        s.push(char::from(b'a' + u8::try_from(n % 26).unwrap_or(0)));
        n /= 26;
    }
    s
}

/// An HTTP answer: status, headers, and the body as JSON (`Value::Null` when empty or not JSON).
#[derive(Debug)]
pub struct Answer {
    pub method: Method,
    pub path: String,
    pub status: StatusCode,
    pub headers: reqwest::header::HeaderMap,
    pub body: Value,
    pub bytes: Vec<u8>,
}

impl Answer {
    /// Fails unless the status is this one.
    #[track_caller]
    pub fn status(&self, expected: u16) -> &Self {
        assert_eq!(self.status.as_u16(), expected, "{} {}: {}", self.method, self.path, self.describe());
        self
    }

    /// A problem body with this status and `code`, shaped as ARCHITECTURE.md W1 says. Java leaves `type` out when
    /// it's `about:blank`; Rust may write it (an addition), so it isn't required.
    #[track_caller]
    pub fn problem(&self, status: u16, code: &str) -> &Self {
        self.status(status);
        assert_eq!(self.body["code"], code, "{} {}: {}", self.method, self.path, self.describe());
        for member in ["title", "status"] {
            assert!(self.body.get(member).is_some(), "{} {}: no {member} in {}", self.method, self.path, self.body);
        }
        assert_eq!(self.body["status"], status);
        self
    }

    /// For the answers Rust gives a body where Java gives none or Spring's `/error` (ARCHITECTURE.md W2–W4): this
    /// status, and if the body is a problem, this `code`. Both backends pass.
    #[track_caller]
    pub fn status_and_code_if_any(&self, status: u16, code: &str) -> &Self {
        self.status(status);
        if let Some(found) = self.body.get("code") {
            assert_eq!(found, code, "{} {}: {}", self.method, self.path, self.describe());
        }
        self
    }

    /// The body against the response schema Java's document gives this operation and status.
    #[track_caller]
    pub fn matches_schema(&self, template: &str) -> &Self {
        if let Err(errors) = schema::check(&self.method, template, self.status.as_u16(), &self.body) {
            panic!(
                "{} {} ({template}): the body doesn't match Java's schema:\n{errors}\n{}",
                self.method, self.path, self.body
            );
        }
        self
    }

    #[must_use]
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|v| v.to_str().ok())
    }

    fn describe(&self) -> String {
        let body =
            if self.body.is_null() { String::from_utf8_lossy(&self.bytes).into_owned() } else { self.body.to_string() };
        format!("status {}, body {}", self.status, body.chars().take(400).collect::<String>())
    }
}

/// A caller: nobody, a browser session, or a token.
#[derive(Clone)]
pub struct Client {
    http: reqwest::Client,
    jar: Arc<Jar>,
    bearer: Option<String>,
}

impl Client {
    /// Nobody: no cookies kept.
    #[must_use]
    pub fn anonymous() -> Self {
        let jar = Arc::new(Jar::default());
        Self { http: build(None), jar, bearer: None }
    }

    /// A browser: keeps its cookies, and sends the CSRF header on changes, as the SPA does.
    #[must_use]
    pub fn browser() -> Self {
        let jar = Arc::new(Jar::default());
        Self { http: build(Some(jar.clone())), jar, bearer: None }
    }

    /// A browser holding these cookies (a `Cookie` header, as [`Client::cookie_header`] gives it): a login another
    /// process made (#1732's carried login).
    #[must_use]
    pub fn with_cookies(header: &str) -> Self {
        let browser = Self::browser();
        for pair in header.split("; ").filter(|p| p.contains('=')) {
            browser.jar.add_cookie_str(&format!("{pair}; Path=/"), &SETTINGS.base);
        }
        browser
    }

    /// A token: `Authorization: Bearer`, no cookies.
    #[must_use]
    pub fn token(raw: &str) -> Self {
        Self { http: build(None), jar: Arc::new(Jar::default()), bearer: Some(raw.to_owned()) }
    }

    /// A request. `body` is sent as JSON when given.
    pub async fn send(&self, method: Method, path: &str, body: Option<Value>) -> Answer {
        self.send_with(method, path, body, &[]).await
    }

    /// A request with extra headers. A browser's changes carry `X-XSRF-TOKEN` unless `headers` has one already.
    pub async fn send_with(&self, method: Method, path: &str, body: Option<Value>, headers: &[(&str, &str)]) -> Answer {
        let url = SETTINGS.base.join(path).expect("a path");
        let mut request = self.http.request(method.clone(), url.clone());
        if let Some(token) = &self.bearer {
            request = request.bearer_auth(token);
        }
        let change = !matches!(method, Method::GET | Method::HEAD | Method::OPTIONS);
        if change
            && self.bearer.is_none()
            && !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("x-xsrf-token"))
            && let Some(token) = self.cookie("XSRF-TOKEN")
        {
            request = request.header("X-XSRF-TOKEN", token);
        }
        for (k, v) in headers {
            request = request.header(*k, *v);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.unwrap_or_else(|e| panic!("{method} {path}: {e}"));
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = response.bytes().await.map(|b| b.to_vec()).unwrap_or_default();
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Answer { method, path: path.to_owned(), status, headers, body, bytes }
    }

    /// A form post (`application/x-www-form-urlencoded`), as OAuth's endpoints take, with extra headers. A browser's
    /// carries `X-XSRF-TOKEN` like any change.
    pub async fn form(&self, path: &str, fields: &[(&str, &str)], headers: &[(&str, &str)]) -> Answer {
        let url = SETTINGS.base.join(path).expect("a path");
        let mut request = self.http.post(url).form(fields);
        if let Some(token) = &self.bearer {
            request = request.bearer_auth(token);
        }
        if self.bearer.is_none()
            && let Some(token) = self.cookie("XSRF-TOKEN")
        {
            request = request.header("X-XSRF-TOKEN", token);
        }
        for (k, v) in headers {
            request = request.header(*k, *v);
        }
        let response = request.send().await.unwrap_or_else(|e| panic!("POST {path}: {e}"));
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = response.bytes().await.map(|b| b.to_vec()).unwrap_or_default();
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Answer { method: Method::POST, path: path.to_owned(), status, headers, body, bytes }
    }

    pub async fn get(&self, path: &str) -> Answer {
        self.send(Method::GET, path, None).await
    }

    pub async fn put(&self, path: &str, body: Value) -> Answer {
        self.send(Method::PUT, path, Some(body)).await
    }

    pub async fn post(&self, path: &str, body: Value) -> Answer {
        self.send(Method::POST, path, Some(body)).await
    }

    pub async fn delete(&self, path: &str) -> Answer {
        self.send(Method::DELETE, path, None).await
    }

    /// The `Cookie` header this browser sends to the stack.
    #[must_use]
    pub fn cookie_header(&self) -> Option<String> {
        self.jar.cookies(&SETTINGS.base).and_then(|h| h.to_str().ok().map(str::to_owned))
    }

    /// A cookie this browser holds for the stack.
    #[must_use]
    pub fn cookie(&self, name: &str) -> Option<String> {
        let header = self.jar.cookies(&SETTINGS.base)?;
        header.to_str().ok()?.split("; ").find_map(|pair| {
            let (k, v) = pair.split_once('=')?;
            (k == name).then(|| v.to_owned())
        })
    }

    /// Signs in with a password, as the SPA does: the CSRF cookie first, then the login, then a fresh CSRF cookie
    /// (Spring replaces it at sign-in). nginx allows 5 sign-ins a minute per address, so a 503 or 429 waits.
    pub async fn sign_in(username: &str, password: &str) -> Self {
        let browser = Self::browser();
        browser.get("/api/auth/csrf").await;
        for attempt in 0..8 {
            let answer = browser.post("/api/auth/login", json!({ "username": username, "password": password })).await;
            match answer.status.as_u16() {
                200..=299 => {
                    browser.get("/api/auth/csrf").await;
                    return browser;
                }
                // The admin on a stack with a two-factor key, once `up` has enrolled them (#708).
                401 if answer.body["code"] == "TWO_FACTOR_REQUIRED" && username == SETTINGS.admin_username => {
                    let secret = SETTINGS.admin_totp_secret.as_deref().expect("HARNESS_ADMIN_TOTP_SECRET (from up)");
                    two_factor::second_step(&browser, secret).await;
                    browser.get("/api/auth/csrf").await;
                    return browser;
                }
                429 | 503 if attempt < 7 => tokio::time::sleep(Duration::from_secs(10)).await,
                _ => panic!("signing in as {username}: {}", answer.describe()),
            }
        }
        unreachable!("the loop returns or panics")
    }
}

/// A client for plain HTTP outside the API (a presigned upload's link).
#[must_use]
pub fn plain_client() -> reqwest::Client {
    build(None)
}

fn build(jar: Option<Arc<Jar>>) -> reqwest::Client {
    // Ring, as the server's; already installed is fine.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut builder =
        reqwest::Client::builder().timeout(Duration::from_secs(20)).redirect(reqwest::redirect::Policy::none());
    if let Some(jar) = jar {
        builder = builder.cookie_provider(jar);
    }
    builder.build().expect("an HTTP client")
}

/// A person the run created, signed in.
#[derive(Clone)]
pub struct Person {
    pub id: String,
    pub username: String,
    pub browser: Client,
}

impl Person {
    /// A token of theirs with these scopes. Making one needs a sign-in or confirmation under 10 minutes old (SD-2), and
    /// a slow run can be past that since this person signed in: they confirm it's them first, as the app asks.
    pub async fn token(&self, scopes: &[&str]) -> String {
        self.browser.post("/api/me/confirm-identity", json!({ "password": PASSWORD })).await.status(204);
        let answer =
            self.browser.post("/api/me/tokens", json!({ "name": format!("harness {}", *RUN), "scopes": scopes })).await;
        answer.status(201);
        answer.body["token"].as_str().expect("the raw token").to_owned()
    }
}

/// The people every scenario shares: the bootstrap admin and three members, created once per run.
pub struct Cast {
    pub admin: Client,
    pub ana: Person,
    pub rui: Person,
    pub eva: Person,
}

static CAST: OnceCell<Cast> = OnceCell::const_new();

/// The run's people, created and signed in the first time a scenario asks.
pub async fn cast() -> &'static Cast {
    CAST.get_or_init(|| async {
        let admin = Client::sign_in(&SETTINGS.admin_username, &SETTINGS.admin_password).await;
        let mut people = Vec::new();
        for name in ["ana", "rui", "eva"] {
            people.push(create(&admin, name).await);
        }
        let eva = people.pop().expect("eva");
        let rui = people.pop().expect("rui");
        let ana = people.pop().expect("ana");
        Cast { admin, ana, rui, eva }
    })
    .await
}

/// The password every harness person sets for themselves (`person`), for scenarios that ask for it again.
pub const PASSWORD: &str = "harness-password-1";
const TEMPORARY_PASSWORD: &str = "harness-temporary-1";

/// A new person, created by the run's admin and signed in: for an area's scenarios that would otherwise spend the
/// shared people's rate limits (60 browser changes each, refilled 20 a minute).
pub async fn person(name: &str) -> Person {
    create(&cast().await.admin, name).await
}

async fn create(admin: &Client, name: &str) -> Person {
    let username = format!("h{}{name}", *RUN);
    let created = admin
        .post(
            "/api/admin/users",
            json!({
                "username": username,
                "displayName": format!("Harness {name} {}", *RUN),
                "email": format!("{username}@harness.invalid"),
                "temporaryPassword": TEMPORARY_PASSWORD,
            }),
        )
        .await;
    created.status(201);
    let id = created.body["id"].as_str().expect("the new person's id").to_owned();
    let browser = Client::sign_in(&username, TEMPORARY_PASSWORD).await;
    // #1267: an admin's password is temporary; the person sets their own before anything else, as the app makes them.
    browser
        .put("/api/me/password", json!({ "currentPassword": TEMPORARY_PASSWORD, "newPassword": PASSWORD }))
        .await
        .status(204);
    let me = browser.get("/api/me").await;
    assert_eq!(me.status(200).body["passwordChangeRequired"], false, "{username} has their own password");
    Person { id, username, browser }
}

/// Every email Mailpit holds for `address` (subject, from, text), once one whose subject `wanted` accepts has arrived
/// (or after 30 s, what came): someone may get other mail first (a race the java run lost, #407). Nothing without
/// Mailpit (`HARNESS_MAILPIT_URL`).
pub async fn emails_to(address: &str, wanted: impl Fn(&str) -> bool) -> Vec<(String, String, String)> {
    let Some(mailpit) = SETTINGS.mailpit.clone() else { return Vec::new() };
    let http = plain_client();
    let mut last = Vec::new();
    for _ in 0..60 {
        let search = mailpit.join(&format!("api/v1/search?query=to:{address}")).expect("a Mailpit URL");
        let found: Value = http.get(search).send().await.expect("Mailpit answers").json().await.expect("JSON");
        let messages = found["messages"].as_array().cloned().unwrap_or_default();
        if !messages.is_empty() {
            let mut out = Vec::new();
            for m in messages {
                let id = m["ID"].as_str().expect("a message id");
                let full: Value = http
                    .get(mailpit.join(&format!("api/v1/message/{id}")).expect("a Mailpit URL"))
                    .send()
                    .await
                    .expect("Mailpit answers")
                    .json()
                    .await
                    .expect("JSON");
                let from = format!(
                    "{} <{}>",
                    full["From"]["Name"].as_str().unwrap_or(""),
                    full["From"]["Address"].as_str().unwrap_or("")
                );
                out.push((
                    full["Subject"].as_str().unwrap_or("").to_owned(),
                    from,
                    // Mail's line endings are CRLF.
                    full["Text"].as_str().unwrap_or("").replace("\r\n", "\n"),
                ));
            }
            if out.iter().any(|(s, ..)| wanted(s)) {
                return out;
            }
            last = out;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    last
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_run_suffix_is_eight_letters_whatever_the_seed() {
        for seed in [0, 1, 25, 26, 42, 4242, u128::from(u32::MAX), u128::MAX, 1_734_352_000_000 * 31 + 12_345] {
            let s = super::run_suffix(seed);
            assert_eq!(s.len(), 8, "{s}");
            assert!(s.chars().all(|c| c.is_ascii_lowercase()), "{s}");
        }
    }
}
