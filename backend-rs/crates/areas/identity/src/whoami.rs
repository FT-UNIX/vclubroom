//! The sign-in check nginx asks before every Rust route (#597 C1; Java's `WhoAmIController` and the filters in front of
//! it): the same answer, always a 200 with the verdict in `X-Vc-Auth`, so nothing the Rust routes read changes. Only
//! with `BACKEND_RS_WHOAMI=rust` does nginx ask here; otherwise Java answers, and this is never called.
//!
//! - A Rust session (`__Host-vc_session`): judged as §16 says (and its carry from before the cut-over), the account
//!   active, its time kept moving by what the person does.
//! - Only Java's `SESSION`: the login Java handed off becomes a Rust session here, and nginx gives the browser its
//!   cookie (`X-Vc-Set-Cookie`). Java's session stays until Java sees both cookies (#1610 B), so requests to Java in
//!   flight still pass; its push devices move to the new session. A Java login with no handoff (waiting for its second
//!   factor, or from before the bridge release) is nobody's here: it finishes in Java and is turned over after.
//! - `Authorization: Bearer`: Java's until the apps' tokens move (E); nginx sends those to Java whatever the switch
//!   says, so one arriving here is refused.

use axum::extract::State;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use platform::AppState;
use platform::kv::ConnectionManager;
use platform::outbox::{self, Target};
use serde_json::json;
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::secrets::token_hash;
use crate::sessions::{self, Record, Verdict};
use crate::two_factor;

/// notify's kind: a browser's push devices follow its login from Java's session to the Rust one.
pub const SESSION_CONVERTED: &str = "identity.session_converted";

/// What whoami tells nginx.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub verdict: &'static str,
    pub headers: Vec<(&'static str, String)>,
    /// A new session's cookie, for nginx to give the browser.
    pub set_cookie: Option<String>,
}

impl Answer {
    fn of(verdict: &'static str) -> Self {
        Self { verdict, headers: Vec::new(), set_cookie: None }
    }

    fn for_user(verdict: &'static str, user: Uuid) -> Self {
        Self { verdict, headers: vec![("x-vc-user-id", user.to_string())], set_cookie: None }
    }

    /// The header value of `name`, for tests.
    #[must_use]
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| *n == name).map(|(_, v)| v.as_str())
    }
}

impl IntoResponse for Answer {
    fn into_response(self) -> Response {
        let mut response = StatusCode::OK.into_response();
        let h = response.headers_mut();
        h.insert(HeaderName::from_static("x-vc-auth"), HeaderValue::from_static(self.verdict));
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        for (name, value) in self.headers {
            if let Ok(value) = HeaderValue::from_str(&value) {
                h.insert(HeaderName::from_static(name), value);
            }
        }
        if let Some(cookie) = self.set_cookie.and_then(|c| HeaderValue::from_str(&c).ok()) {
            h.insert(HeaderName::from_static("x-vc-set-cookie"), cookie);
        }
        response
    }
}

/// `GET /internal/whoami`: only for nginx (its secret header), never routed from outside.
pub async fn answer(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if !state.edge.secret.proves(&headers) {
        return StatusCode::NOT_FOUND.into_response();
    }
    match decide(&state.pool, &state.redis, &headers, OffsetDateTime::now_utc(), sessions::cutover()).await {
        Ok(answer) => answer.into_response(),
        Err(e) => {
            tracing::error!(error = %e, "the sign-in check failed");
            StatusCode::SERVICE_UNAVAILABLE.into_response()
        }
    }
}

/// What went wrong reading the stores.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("redis: {0}")]
    Redis(#[from] redis::RedisError),
    #[error("database: {0}")]
    Database(#[from] sqlx::Error),
}

/// The verdict for a request's headers at `now`.
///
/// # Errors
/// Redis's or the database's.
pub async fn decide(
    pool: &PgPool,
    redis: &ConnectionManager,
    headers: &HeaderMap,
    now: OffsetDateTime,
    cutover: Option<OffsetDateTime>,
) -> Result<Answer, Error> {
    if headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.get(..7).is_some_and(|b| b.eq_ignore_ascii_case("bearer ")))
    {
        return Ok(Answer::of("invalid-token")); // nginx sends tokens to Java (until E)
    }
    let person = by_person(headers);
    if let Some(cookie) = cookie(headers, sessions::COOKIE)
        && let Some(record) = sessions::read(redis, cookie).await?
    {
        match sessions::judge(&record, now, cutover) {
            Verdict::Pending => return Ok(record.user().map_or(Answer::of("anonymous"), pending)),
            Verdict::EndedByUpdate => return Ok(Answer::of("ended-update")),
            Verdict::Accepted => {
                if let Some(answer) = signed_in(pool, redis, &record, now, person, None).await? {
                    return Ok(answer);
                }
            }
            Verdict::Refused => {}
        }
    }
    let Some(java) = cookie(headers, "SESSION").and_then(sessions::java_session_id) else {
        return Ok(Answer::of("anonymous"));
    };
    let Some(handoff) = sessions::read_handoff(redis, &java).await? else {
        // SWW-2, as Java: a login cookie whose session is gone, in the weeks people are told why
        let gone: bool = !redis::cmd("EXISTS")
            .arg(crate::revocation::keys::java_expires(&java))
            .query_async::<bool>(&mut redis.clone())
            .await?;
        // #1839: which branch said anonymous to a Java login (never its cookie, id or handoff)
        let branch = if gone {
            "java-session-gone"
        } else if sessions::handoff_stored(redis, &java).await? {
            "handoff-unreadable"
        } else {
            "no-handoff"
        };
        tracing::info!(branch, "the sign-in check answered a Java login without converting it");
        return Ok(Answer::of(if gone && sessions::telling(cutover, now) { "ended-update" } else { "anonymous" }));
    };
    if sessions::ended_by_update(cutover, handoff.started, now) {
        return Ok(Answer::of("ended-update"));
    }
    let agent = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok());
    let Some(made) = sessions::convert(redis, &java, &handoff, now, cutover, agent).await? else {
        tracing::info!(branch = "convert-refused", user = %handoff.user, "the sign-in check answered a Java login without converting it");
        return Ok(Answer::of("anonymous"));
    };
    let Some(record) = sessions::read(redis, &made.cookie).await? else {
        tracing::info!(branch = "converted-record-missing", user = %handoff.user, "the sign-in check answered a Java login without converting it");
        return Ok(Answer::of("anonymous"));
    };
    if made.made_here {
        let moved = json!({ "userId": handoff.user, "from": token_hash(&java), "to": record.hash });
        outbox::append(&mut *pool.acquire().await?, Target::Rust, SESSION_CONVERTED, &moved).await?;
    }
    let verdict = sessions::judge(&record, now, cutover);
    if verdict != Verdict::Accepted {
        tracing::info!(branch = "converted-record-refused", ?verdict, user = %handoff.user, "the sign-in check answered a Java login without converting it");
        return Ok(Answer::of("anonymous"));
    }
    let set_cookie = format!("{}={}; Path=/; Secure; HttpOnly; SameSite=Lax", sessions::COOKIE, made.cookie);
    let answer = signed_in(pool, redis, &record, now, person, Some(set_cookie)).await?;
    if answer.is_none() {
        tracing::info!(branch = "account-refused", user = %handoff.user, "the sign-in check answered a Java login without converting it");
    }
    Ok(answer.unwrap_or_else(|| Answer::of("anonymous")))
}

fn pending(user: Uuid) -> Answer {
    Answer::for_user("second-factor-pending", user)
}

/// A good record's answer, from the account as it is now: none for an account that isn't active (§16).
async fn signed_in(
    pool: &PgPool,
    redis: &ConnectionManager,
    record: &Record,
    now: OffsetDateTime,
    person: bool,
    set_cookie: Option<String>,
) -> Result<Option<Answer>, Error> {
    let Some(user) = record.user() else { return Ok(None) };
    let mut conn = pool.acquire().await?;
    let account = sqlx::query!(
        r#"SELECT status, platform_role, password_must_change AS "must_change!" FROM identity.users WHERE id = $1"#,
        user
    )
    .fetch_optional(&mut *conn)
    .await?;
    let Some(account) = account.filter(|a| a.status == "ACTIVE") else { return Ok(None) };
    if person {
        sessions::active(redis, record, now).await?; // idle counts from what the person did
    }
    let amr = record.amr().unwrap_or("");
    let seconds = |at: Option<OffsetDateTime>| at.map_or_else(String::new, |at| at.unix_timestamp().to_string());
    // #1081: a temporary password gates a password sign-in, never a 42 one (Java's PasswordChangeFilter.gated). With
    // the session's facts, unlike Java's answer: at rust-login the change screen's routes are Rust's (#597 C2), and
    // the password change keeps this session by its id; without it, it ended the caller's own session too.
    if account.must_change && amr.starts_with("pwd") {
        let mut answer = Answer::for_user("password-change-required", user);
        answer.headers.extend([
            ("x-vc-last-proof", seconds(record.last_proof())),
            ("x-vc-auth-time", seconds(record.auth_time())),
            ("x-vc-amr", amr.to_owned()),
            ("x-vc-session-id", format!("rs:{}", record.hash)),
        ]);
        return Ok(Some(Answer { set_cookie, ..answer }));
    }
    let admin = account.platform_role == "ADMIN";
    let held_back =
        admin && two_factor::admin_needs_setup(&mut conn, two_factor::settings().admins_must(), user).await?;
    Ok(Some(Answer {
        verdict: "session",
        headers: vec![
            ("x-vc-user-id", user.to_string()),
            ("x-vc-last-proof", seconds(record.last_proof())),
            ("x-vc-auth-time", seconds(record.auth_time())),
            ("x-vc-amr", amr.to_owned()),
            ("x-vc-session-id", format!("rs:{}", record.hash)),
            ("x-vc-admin", (admin && !held_back).to_string()),
            ("x-vc-admin-held-back", held_back.to_string()),
        ],
        set_cookie,
    }))
}

/// A cookie's value from the request's `Cookie` headers.
fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .into_iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|c| c.split(';'))
        .find_map(|pair| pair.trim().strip_prefix(name)?.strip_prefix('='))
        .filter(|v| !v.is_empty())
}

/// Whether the person did this, not their open app on its own (Java's `SessionClockFilter.byPerson`): not the
/// heartbeat, the WebSocket, or a request the app marks `X-Vc-Background: 1`. nginx names the original request in
/// `X-Vc-Original-Method` and `X-Vc-Original-Uri`, always set by itself; without them nothing counts.
#[must_use]
pub fn by_person(headers: &HeaderMap) -> bool {
    let get = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if get("x-vc-background") == Some("1") {
        return false;
    }
    let (Some(method), Some(uri)) = (get("x-vc-original-method"), get("x-vc-original-uri")) else { return false };
    let path = uri.split('?').next().unwrap_or("");
    let decoded = percent_decode(path);
    let mut path = decoded.split(';').next().unwrap_or("").to_owned();
    while path.contains("//") {
        path = path.replace("//", "/");
    }
    let heartbeat = method.eq_ignore_ascii_case("PUT") && path == "/api/me/presence";
    !heartbeat && path != "/ws" && !path.starts_with("/ws/")
}

/// `%XX` decoded as UTF-8 (lossy), as Java's `UriUtils.decode`; a stray `%` stays.
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| char::from(b).to_digit(16);
        if bytes[i] == b'%'
            && let (Some(Some(hi)), Some(Some(lo))) =
                (bytes.get(i + 1).map(|b| hex(*b)), bytes.get(i + 2).map(|b| hex(*b)))
        {
            out.push(u8::try_from(hi * 16 + lo).unwrap_or(b'?'));
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (name, value) in pairs {
            h.append(HeaderName::from_static(name), HeaderValue::from_str(value).unwrap());
        }
        h
    }

    #[test]
    fn only_what_the_person_does_counts() {
        let did = |method: &str, uri: &str| {
            by_person(&headers(&[("x-vc-original-method", method), ("x-vc-original-uri", uri)]))
        };
        assert!(did("GET", "/api/clubs?page=2"));
        assert!(!did("PUT", "/api/me/presence"), "the heartbeat");
        assert!(!did("PUT", "/api/me/%70resence"), "encoded, as nginx forwards it");
        assert!(!did("PUT", "//api/me/presence;x=1"), "normalised as routes match");
        assert!(did("GET", "/api/me/presence"), "only the heartbeat's PUT");
        assert!(!did("GET", "/ws") && !did("GET", "/ws/info"));
        assert!(!by_person(&headers(&[
            ("x-vc-original-method", "GET"),
            ("x-vc-original-uri", "/api/clubs"),
            ("x-vc-background", "1")
        ])));
        assert!(!by_person(&headers(&[])), "not from nginx: nothing counts");
    }

    #[test]
    fn cookies_are_found_by_exact_name() {
        let h = headers(&[("cookie", "a=1; SESSION=abc; __Host-vc_session=xyz"), ("cookie", "b=2")]);
        assert_eq!(cookie(&h, "SESSION"), Some("abc"));
        assert_eq!(cookie(&h, sessions::COOKIE), Some("xyz"));
        assert_eq!(cookie(&headers(&[("cookie", "XSESSION=abc")]), "SESSION"), None);
        assert_eq!(cookie(&headers(&[("cookie", "SESSION=")]), "SESSION"), None);
    }

    #[test]
    fn the_answer_is_a_200_with_the_verdict_and_no_store() {
        let response = Answer {
            set_cookie: Some("__Host-vc_session=v; Path=/".into()),
            ..Answer::for_user("session", Uuid::nil())
        }
        .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["x-vc-auth"], "session");
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.headers()["x-vc-user-id"], Uuid::nil().to_string());
        assert_eq!(response.headers()["x-vc-set-cookie"], "__Host-vc_session=v; Path=/");
    }
}
