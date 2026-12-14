//! Signing in's own routes (#597 C2; Java's `AuthController`), served here only with `BACKEND_RS_WHOAMI=rust-login`
//! (nginx: snippets/backend-rs-login.conf). Each answer that signs someone in carries a new session cookie and a new
//! `XSRF-TOKEN` (Spring's `CsrfAuthenticationStrategy`), and ends any session the browser sent, Rust's or Java's.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use domain::problem::{FieldError, Problem};
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body};
use platform::outbox::{self, Target};
use serde::Deserialize;
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::login;
use crate::revocation::{self, keys};
use crate::{me, sessions};

/// These routes: public (anyone may try to sign in); CSRF applies, as Java's.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().post("/api/auth/login", Access::Public, login)
}

/// `{noop}` passwords: never in production (the code review); `APP_NOOP_PASSWORDS=true` for development only.
fn noop_allowed() -> bool {
    static ALLOWED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ALLOWED.get_or_init(|| std::env::var("APP_NOOP_PASSWORDS").is_ok_and(|v| v.trim().eq_ignore_ascii_case("true")))
}

/// The cookies' `Secure` attribute, as Java's (`COOKIE_SECURE`, true unless plain-HTTP development says otherwise).
fn secure() -> bool {
    static SECURE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *SECURE.get_or_init(|| !std::env::var("COOKIE_SECURE").is_ok_and(|v| v.trim().eq_ignore_ascii_case("false")))
}

/// Java's `LoginRequest`: `username` and `password`, both `@NotBlank`.
#[derive(Debug, Default, Deserialize)]
struct LoginBody {
    username: Option<String>,
    password: Option<String>,
}

fn blank(v: Option<&str>) -> bool {
    v.is_none_or(|v| v.trim().is_empty())
}

fn problem_response(problem: Problem, retry_after: Option<i64>) -> Response {
    let mut response = ApiProblem::from(problem).into_response();
    if let Some(seconds) = retry_after
        && let Ok(value) = HeaderValue::from_str(&seconds.to_string())
    {
        response.headers_mut().insert(header::RETRY_AFTER, value);
    }
    response
}

fn internal(what: &str, e: &dyn std::fmt::Display) -> Response {
    ApiProblem::internal(what, e).into_response()
}

async fn login(State(state): State<AppState>, headers: HeaderMap, Body(body): Body<Option<LoginBody>>) -> Response {
    let body = body.unwrap_or_default();
    let mut errors = Vec::new();
    for (name, value) in [("username", body.username.as_deref()), ("password", body.password.as_deref())] {
        if blank(value) {
            errors.push(FieldError { field: name.to_owned(), message: "must not be blank".to_owned() });
        }
    }
    if !errors.is_empty() {
        return problem_response(Problem::validation_failed(errors), None);
    }
    let (username, password) = (body.username.unwrap_or_default(), body.password.unwrap_or_default());
    let now = OffsetDateTime::now_utc();
    let agent = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok());
    let mut conn = match state.pool.acquire().await {
        Ok(conn) => conn,
        Err(e) => return internal("the database", &e),
    };
    let done = login::login(&mut conn, &state.redis, &username, &password, agent, noop_allowed(), now).await;
    let logged_in = match done {
        Ok(logged_in) => logged_in,
        Err(login::Error::Refused(r)) => return problem_response(r.problem(), r.retry_after()),
        Err(login::Error::Db(e)) => return internal("the database", &e),
        Err(login::Error::Redis(e)) => return internal("Redis", &e),
    };
    if let Err(e) = end_sent(&mut conn, &state.redis, &headers).await {
        return internal("ending the sessions this browser sent", &e);
    }
    let mut response = if logged_in.second_factor_waiting {
        // Java's SecondFactorSessions: the password was right, the code is next
        problem_response(
            Problem::new(
                401,
                "TWO_FACTOR_REQUIRED",
                "Enter the code from your authenticator app to finish signing in.",
            ),
            None,
        )
    } else {
        match me::of(&mut conn, logged_in.user, logged_in.record.started(), sessions::cutover(), now).await {
            Ok(Some(me)) => Json(me).into_response(),
            Ok(None) => return problem_response(Problem::new(404, "USER_NOT_FOUND", "User not found"), None),
            Err(e) => return internal("the database", &e),
        }
    };
    for cookie in signed_in_cookies(&logged_in.cookie) {
        if let Ok(value) = HeaderValue::from_str(&cookie) {
            response.headers_mut().append(header::SET_COOKIE, value);
        }
    }
    response
}

/// The new session's cookie, Java's `SESSION` dropped, and a new `XSRF-TOKEN` (Java's attributes: readable by the
/// app, `SameSite=Strict`).
fn signed_in_cookies(session: &str) -> Vec<String> {
    let secure = if secure() { "; Secure" } else { "" };
    vec![
        format!("{}={session}; Path=/; Secure; HttpOnly; SameSite=Lax", sessions::COOKIE),
        format!("SESSION=; Path=/; Max-Age=0{secure}; HttpOnly; SameSite=Lax"),
        format!("XSRF-TOKEN={}; Path=/{secure}; SameSite=Strict", Uuid::new_v4()),
    ]
}

/// Whatever session the browser sent ends (#597 C2, the code review: a sign-in never keeps one): a Rust record, told to
/// push as signed out; a Java session, its keys.
async fn end_sent(
    conn: &mut PgConnection,
    redis: &platform::kv::ConnectionManager,
    headers: &HeaderMap,
) -> Result<(), String> {
    let cookie = |name: &str| platform::http::csrf::cookie(headers, name).map(str::to_owned);
    if let Some(sent) = cookie(sessions::COOKIE)
        && let Some(record) = sessions::read(redis, &sent).await.map_err(|e| e.to_string())?
        && let Some(user) = record.user()
    {
        sessions::revoke(redis, &record.hash, user).await.map_err(|e| e.to_string())?;
        let out = json!({ "userId": user, "sessionHash": record.hash });
        outbox::append(conn, Target::Rust, revocation::SIGNED_OUT, &out).await.map_err(|e| e.to_string())?;
    }
    if let Some(id) = cookie("SESSION").and_then(|c| sessions::java_session_id(&c)) {
        redis::pipe()
            .del(keys::java_session(&id))
            .del(keys::java_expires(&id))
            .query_async::<()>(&mut redis.clone())
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
