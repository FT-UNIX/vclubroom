//! Signing in's own routes (#597 C2; Java's `AuthController`), served here only with `BACKEND_RS_WHOAMI=rust-login`
//! (nginx: snippets/backend-rs-login.conf). Each answer that signs someone in carries a new session cookie and a new
//! `XSRF-TOKEN`, and ends any session the browser sent, Rust's or Java's. The new token is a deliberate difference:
//! Java's login (`AuthController`) only changes the session id and keeps the browser's token; a token planted before
//! the sign-in shouldn't outlive it.
//! #597 C3 adds the emailed links' routes ([`crate::links`]): "Forgot password?" and the login link an admin sends.

use std::fmt::Write as _;

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use domain::problem::{FieldError, Problem};
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, ExtraLimit, Params};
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
    ApiRoutes::new()
        .post("/api/auth/login", Access::Public, login)
        .get("/api/auth/two-factor", Access::Public, waiting)
        .post("/api/auth/two-factor", Access::Public, second_factor)
        .get("/api/auth/csrf", Access::Public, csrf)
        .post("/api/auth/logout", Access::Public, logout)
        .post("/api/me/confirm-identity", Access::SessionOnly, confirm_identity)
        .put("/api/me/password", Access::SessionWhileChangingPassword, change_password)
        .put("/api/me/sign-in-methods/temporary-password", Access::SessionWhileChangingPassword, replace_temporary)
        // #597 C3: the emailed links (Java's PasswordResetController, SignInLinkController); the reset routes take
        // Java's extra per-address bucket (RateLimitFilter's "/api/public/password-reset" prefix)
        .post("/api/public/password-reset", Access::Public.limited(ExtraLimit::PasswordResets), request_reset)
        .post("/api/public/password-reset/confirm", Access::Public.limited(ExtraLimit::PasswordResets), confirm_reset)
        .get("/api/public/sign-in-link", Access::Public, open_link)
        .get("/api/public/sign-in-link/preview", Access::Public, preview_link)
        .post("/api/public/sign-in-link", Access::Public, sign_in_with_link)
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResetRequest {
    login_or_email: Option<String>,
}

/// POST /api/public/password-reset: 204 whatever is behind it (never says whether an account exists).
async fn request_reset(
    State(state): State<AppState>,
    axum::Extension(context): axum::Extension<platform::http::RequestContext>,
    Body(body): Body<Option<ResetRequest>>,
) -> Result<StatusCode, ApiProblem> {
    let body = body.unwrap_or_default();
    let mut tx = state.pool.begin().await?;
    let from = crate::links::from(context.client_ip);
    crate::links::request(&mut tx, body.login_or_email.as_deref(), &from, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewPassword {
    token: Option<String>,
    new_password: Option<String>,
}

/// POST /api/public/password-reset/confirm: the link's new password; `RESET_LINK_INVALID`, `WEAK_PASSWORD`,
/// `PASSWORD_TOO_LONG` otherwise (the link stays working after a refusal).
async fn confirm_reset(State(state): State<AppState>, Body(body): Body<Option<NewPassword>>) -> Response {
    let body = body.unwrap_or_default();
    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => return internal("the database", &e),
    };
    let done = crate::links::reset(
        &mut tx,
        &state.redis,
        body.token.as_deref(),
        body.new_password.as_deref(),
        OffsetDateTime::now_utc(),
    )
    .await;
    match done {
        Ok(()) => {}
        Err(crate::links::Error::Refused(r)) => return problem_response(r.problem(), None),
        Err(crate::links::Error::Db(e)) => return internal("the database", &e),
        Err(crate::links::Error::Redis(e)) => return internal("Redis", &e),
    }
    if let Err(e) = tx.commit().await {
        return internal("the database", &e);
    }
    StatusCode::NO_CONTENT.into_response()
}

#[derive(Debug, Default, Deserialize)]
struct TokenParam {
    token: Option<String>,
}

/// Java's `URLEncoder.encode(…, UTF_8)`: letters, digits and `.-*_` as they are, a space as `+`, every other byte
/// `%XX`.
fn java_url_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'.' | b'-' | b'*' | b'_' => out.push(char::from(b)),
            b' ' => out.push('+'),
            _ => {
                let _ = write!(out, "%{b:02X}");
            }
        }
    }
    out
}

fn sign_in_link_invalid() -> Problem {
    Problem::new(
        404,
        "SIGN_IN_LINK_INVALID",
        "This login link has expired or was already used. Ask an admin for a new one.",
    )
}

/// GET /api/public/sign-in-link: links already sent point here; it only goes to the confirm page (#1221: mail scanners
/// open links, and a GET never uses one up). 303, as Java's answers it (the contract harness's java and whoami legs).
async fn open_link(Params(p): Params<TokenParam>) -> Response {
    let to = p
        .token
        .map_or_else(|| "/login?error=link".to_owned(), |t| format!("/sign-in-link?token={}", java_url_encode(&t)));
    let mut response = StatusCode::SEE_OTHER.into_response();
    if let Ok(value) = HeaderValue::from_str(&to) {
        response.headers_mut().insert(header::LOCATION, value);
    }
    response
}

#[derive(serde::Serialize)]
struct LinkPreview {
    login: String,
}

/// GET /api/public/sign-in-link/preview: whose link it is ("Log in as @rui?"); nothing is used up.
async fn preview_link(
    State(state): State<AppState>,
    Params(p): Params<TokenParam>,
) -> Result<Json<LinkPreview>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    crate::links::peek_sign_in_link(&mut conn, p.token.as_deref(), OffsetDateTime::now_utc())
        .await?
        .map(|(_, login)| Json(LinkPreview { login }))
        .ok_or_else(|| sign_in_link_invalid().into())
}

#[derive(serde::Serialize)]
struct LinkResult {
    next: String,
}

/// Where a login link lands: Settings › Account and security, saying access was restored.
const RESTORED: &str = "/settings/security?restored=1";

/// POST /api/public/sign-in-link: the confirm button. Without a second factor the link is used and the person is
/// signed in; with one (#1400, the owner's A shape), the link is held by the sign-in waiting for its code and used when
/// the code is right. `next` is where to go: the code page first with a second factor.
async fn sign_in_with_link(
    State(state): State<AppState>,
    headers: HeaderMap,
    Body(body): Body<Option<TokenParam>>,
) -> Response {
    let token = body.unwrap_or_default().token;
    let now = OffsetDateTime::now_utc();
    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => return internal("the database", &e),
    };
    let user = match crate::links::peek_sign_in_link(&mut tx, token.as_deref(), now).await {
        Ok(Some((user, _))) => user,
        Ok(None) => return problem_response(sign_in_link_invalid(), None),
        Err(e) => return internal("the database", &e),
    };
    let link_hash = crate::secrets::token_hash(token.as_deref().unwrap_or_default());
    let second_factor = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM identity.two_factor WHERE user_id = $1 AND confirmed_at IS NOT NULL) AS "on!""#,
        user
    )
    .fetch_one(&mut *tx)
    .await;
    let second_factor = match second_factor {
        Ok(on) => on,
        Err(e) => return internal("the database", &e),
    };
    if !second_factor {
        match crate::links::use_sign_in_link(&mut tx, &state.redis, &link_hash, user, now).await {
            Ok(true) => {}
            Ok(false) => return problem_response(sign_in_link_invalid(), None),
            Err(e) => return internal("using the login link", &e),
        }
        if let Err(e) = login::logged_in(&mut tx, user, now).await {
            return internal("the database", &e);
        }
    }
    if let Err(e) = end_sent(&mut tx, &state.redis, &headers).await {
        return internal("ending the sessions this browser sent", &e);
    }
    let agent = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok());
    let (cookie, record) = match sessions::create(&state.redis, user, "pwd", second_factor, now, agent).await {
        Ok(made) => made,
        Err(e) => return internal("Redis", &e),
    };
    if second_factor && let Err(e) = crate::links::hold(&state.redis, &record, &link_hash).await {
        return internal("Redis", &e);
    }
    if let Err(e) = tx.commit().await {
        return internal("the database", &e);
    }
    let next = if second_factor {
        format!("/login/two-factor?returnTo={}", java_url_encode(RESTORED))
    } else {
        RESTORED.to_owned()
    };
    let mut response = Json(LinkResult { next }).into_response();
    for cookie in signed_in_cookies(&cookie) {
        if let Ok(value) = HeaderValue::from_str(&cookie) {
            response.headers_mut().append(header::SET_COOKIE, value);
        }
    }
    response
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
            Ok(None) => {
                return problem_response(Problem::new(404, "USER_NOT_FOUND", "We couldn't find that person."), None);
            }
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

/// The sign-in waiting for its second factor behind this browser's cookie, while it lasts (Java's 10 minutes: the
/// record's own time to live).
async fn pending(
    redis: &platform::kv::ConnectionManager,
    headers: &HeaderMap,
) -> Option<(String, Uuid, sessions::Record)> {
    let cookie = platform::http::csrf::cookie(headers, sessions::COOKIE)?;
    let record = sessions::read(redis, cookie).await.ok()??;
    let user = record.user()?;
    (record.fields.get("factor").map(String::as_str) == Some("pending")).then(|| (cookie.to_owned(), user, record))
}

#[derive(serde::Serialize)]
struct Waiting {
    waiting: bool,
}

/// GET /api/auth/two-factor: whether a sign-in waits for its code here (Java's `{waiting}`).
async fn waiting(State(state): State<AppState>, headers: HeaderMap) -> Json<Waiting> {
    Json(Waiting { waiting: pending(&state.redis, &headers).await.is_some() })
}

/// Java's `TwoFactorLoginRequest`: `code` up to 16 characters, `recoveryCode` up to 32.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CodeBody {
    code: Option<String>,
    recovery_code: Option<String>,
}

/// POST /api/auth/two-factor: the code (or a recovery code) finishes the sign-in: the waiting session goes, a new one
/// signed in comes, with a new `XSRF-TOKEN`, as at a login. A wrong code's count and lock are kept.
async fn second_factor(
    State(state): State<AppState>,
    headers: HeaderMap,
    Body(body): Body<Option<CodeBody>>,
) -> Response {
    let body = body.unwrap_or_default();
    let mut errors = Vec::new();
    for (name, value, max) in [("code", body.code.as_deref(), 16), ("recoveryCode", body.recovery_code.as_deref(), 32)]
    {
        if value.is_some_and(|v| domain::text::java_len(v) > max) {
            errors.push(FieldError { field: name.to_owned(), message: format!("size must be between 0 and {max}") });
        }
    }
    if !errors.is_empty() {
        return problem_response(Problem::validation_failed(errors), None);
    }
    let Some((_, user, waiting)) = pending(&state.redis, &headers).await else {
        return problem_response(
            Problem::new(409, "NO_SIGN_IN_WAITING", "Sign in again: this sign-in has ended."),
            None,
        );
    };
    let now = OffsetDateTime::now_utc();
    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => return internal("the database", &e),
    };
    let key = crate::two_factor::settings().key.as_ref();
    let checked =
        crate::two_factor::verify_sign_in(&mut tx, key, user, body.code.as_deref(), body.recovery_code.as_deref(), now)
            .await;
    match checked {
        Ok(()) => {}
        Err(crate::two_factor::Error::Refused(r)) => {
            // a wrong code counts (and may lock): kept, as Java's
            if r.keeps_changes()
                && let Err(e) = tx.commit().await
            {
                return internal("the database", &e);
            }
            return problem_response(r.problem(), r.retry_after());
        }
        Err(e) => return internal("the second factor", &format!("{e:?}")),
    }
    // #1400: a login link this sign-in held is used now that the code is right; gone meanwhile, nobody signs in
    if let Some(link) = waiting.fields.get(crate::links::HELD_LINK) {
        match crate::links::use_sign_in_link(&mut tx, &state.redis, link, user, now).await {
            Ok(true) => {}
            Ok(false) => {
                if let Err(e) = sessions::revoke(&state.redis, &waiting.hash, user).await {
                    return internal("Redis", &e);
                }
                return problem_response(sign_in_link_invalid(), None);
            }
            Err(e) => return internal("using the login link", &e),
        }
    }
    if let Err(e) = login::logged_in(&mut tx, user, now).await {
        return internal("the database", &e);
    }
    let agent = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok());
    let created = sessions::create(&state.redis, user, "pwd otp", false, now, agent).await;
    let (cookie, record) = match created {
        Ok(made) => made,
        Err(e) => return internal("Redis", &e),
    };
    if let Err(e) = sessions::revoke(&state.redis, &waiting.hash, user).await {
        return internal("Redis", &e);
    }
    let me = match me::of(&mut tx, user, record.started(), sessions::cutover(), now).await {
        Ok(Some(me)) => me,
        Ok(None) => {
            return problem_response(Problem::new(404, "USER_NOT_FOUND", "We couldn't find that person."), None);
        }
        Err(e) => return internal("the database", &e),
    };
    if let Err(e) = tx.commit().await {
        return internal("the database", &e);
    }
    let mut response = Json(me).into_response();
    for cookie in signed_in_cookies(&cookie) {
        if let Ok(value) = HeaderValue::from_str(&cookie) {
            response.headers_mut().append(header::SET_COOKIE, value);
        }
    }
    response
}

/// GET /api/auth/csrf: 204, and an `XSRF-TOKEN` cookie when the browser has none (Spring's cookie repository keeps one
/// it already has).
async fn csrf(headers: HeaderMap) -> Response {
    let mut response = StatusCode::NO_CONTENT.into_response();
    if platform::http::csrf::cookie(&headers, "XSRF-TOKEN").is_none_or(str::is_empty)
        && let Ok(value) = HeaderValue::from_str(&xsrf_cookie(&Uuid::new_v4().to_string()))
    {
        response.headers_mut().append(header::SET_COOKIE, value);
    }
    response
}

/// POST /api/auth/logout: 204, signed in or not. The Rust session behind the cookie ends and so does any Java session
/// the browser sent; each signed-in one tells push it signed out (a session still waiting for its code doesn't, as
/// Java's). The browser drops both cookies and the `XSRF-TOKEN`, and its cache of our pages (`Clear-Site-Data`, #1188).
/// Logging out's work: the Rust session behind the cookie and any Java session sent end; each signed-in one tells push.
///
/// # Errors
/// Redis's or the database's, in words.
pub async fn log_out(
    conn: &mut PgConnection,
    redis: &platform::kv::ConnectionManager,
    headers: &HeaderMap,
) -> Result<(), String> {
    let cookie = |name: &str| platform::http::csrf::cookie(headers, name).map(str::to_owned);
    if let Some(sent) = cookie(sessions::COOKIE)
        && let Ok(Some(record)) = sessions::read(redis, &sent).await
        && let Some(user) = record.user()
    {
        sessions::revoke(redis, &record.hash, user).await.map_err(|e| e.to_string())?;
        if record.fields.get("factor").map(String::as_str) == Some("done") {
            let out = json!({ "userId": user, "sessionHash": record.hash });
            outbox::append(conn, Target::Rust, revocation::SIGNED_OUT, &out).await.map_err(|e| e.to_string())?;
        }
    }
    if let Some(id) = cookie("SESSION").and_then(|c| sessions::java_session_id(&c)) {
        // a signed-in Java session says whose it is in its handoff; one waiting for a code has none
        let handoff = sessions::read_handoff(redis, &id).await.ok().flatten();
        redis::pipe()
            .del(keys::java_session(&id))
            .del(keys::java_expires(&id))
            .query_async::<()>(&mut redis.clone())
            .await
            .map_err(|e| e.to_string())?;
        if let Some(h) = handoff {
            let out = json!({ "userId": h.user, "sessionHash": crate::secrets::token_hash(&id) });
            outbox::append(conn, Target::Rust, revocation::SIGNED_OUT, &out).await.map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

async fn logout(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let mut conn = match state.pool.acquire().await {
        Ok(conn) => conn,
        Err(e) => return internal("the database", &e),
    };
    if let Err(e) = log_out(&mut conn, &state.redis, &headers).await {
        return internal("ending this browser's sessions", &e);
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    let secure = if secure() { "; Secure" } else { "" };
    for cookie in [
        format!("{}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax", sessions::COOKIE),
        format!("SESSION=; Path=/; Max-Age=0{secure}; HttpOnly; SameSite=Lax"),
        format!("XSRF-TOKEN=; Path=/; Max-Age=0{secure}; SameSite=Strict"),
    ] {
        if let Ok(value) = HeaderValue::from_str(&cookie) {
            response.headers_mut().append(header::SET_COOKIE, value);
        }
    }
    response.headers_mut().insert(HeaderName::from_static("clear-site-data"), HeaderValue::from_static("\"cache\""));
    response
}

/// Java's `ConfirmRequest`: `{password, code}`, no validation.
#[derive(Debug, Default, Deserialize)]
struct ConfirmBody {
    password: Option<String>,
    code: Option<String>,
}

/// POST /api/me/confirm-identity: "Confirm it's you" (#1188 SD-2): the first factor, and the second when it's on; then
/// this session's proof is fresh for 10 minutes (the record's `lastProof`). A wrong code's count is kept.
async fn confirm_identity(
    State(state): State<AppState>,
    me: platform::http::ThisSession,
    Body(body): Body<Option<ConfirmBody>>,
) -> Response {
    let body = body.unwrap_or_default();
    let user = me.user.0;
    let now = OffsetDateTime::now_utc();
    let forty_two_at = me.facts.auth_time.filter(|_| me.facts.with_forty_two());
    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => return internal("the database", &e),
    };
    let key = crate::two_factor::settings().key.as_ref();
    let checked = crate::two_factor::confirm_identity(
        &mut tx,
        &state.redis,
        key,
        user,
        body.password.as_deref(),
        body.code.as_deref(),
        forty_two_at,
        now,
    )
    .await;
    match checked {
        Ok(()) => {}
        Err(crate::two_factor::Error::Refused(r)) => {
            if r.keeps_changes()
                && let Err(e) = tx.commit().await
            {
                return internal("the database", &e);
            }
            return problem_response(r.problem(), r.retry_after());
        }
        Err(e) => return internal("confirming it's you", &format!("{e:?}")),
    }
    if let Err(e) = tx.commit().await {
        return internal("the database", &e);
    }
    // the record behind this request (the sign-in check names it rs:<hash>): its last proof is now
    let Some(hash) = me.facts.id.as_deref().and_then(|id| id.strip_prefix("rs:")) else {
        return internal("confirming it's you", &"a session the Rust backend doesn't hold");
    };
    let record = sessions::Record {
        hash: hash.to_owned(),
        fields: std::iter::once(("userId".to_owned(), user.to_string())).collect(),
    };
    if let Err(e) = sessions::touch(&state.redis, &record, now, &[("lastProof", sessions::instant(now))]).await {
        return internal("Redis", &e);
    }
    StatusCode::NO_CONTENT.into_response()
}

/// Java's `ChangePasswordRequest`: `currentPassword` and `newPassword` `@NotBlank`, `newPassword` `@Size(max = 128)`,
/// `removeAccess`.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangePasswordBody {
    current_password: Option<String>,
    new_password: Option<String>,
    remove_access: Option<bool>,
}

/// The session a password change keeps, from the sign-in check (its id), when the caller is a session.
fn kept(context: Option<&platform::http::RequestContext>) -> crate::sign_in_methods::ThisSession {
    crate::sign_in_methods::ThisSession {
        signed_in_at: context.and_then(|c| c.session.auth_time),
        last_proof: context.and_then(|c| c.last_proof),
        kept: context.and_then(|c| c.session.id.as_deref()).map(revocation::Kept::from_session_id),
    }
}

fn sign_in_refused(e: crate::sign_in_methods::Error) -> Response {
    match e {
        crate::sign_in_methods::Error::Refused(r) => problem_response(r.problem(), r.retry_after()),
        crate::sign_in_methods::Error::Db(e) => internal("the database", &e),
        crate::sign_in_methods::Error::Redis(e) => internal("Redis", &e),
    }
}

/// PUT /api/me/password (Java's `MeController`): 204; the other devices are logged out, this one stays.
async fn change_password(
    State(state): State<AppState>,
    platform::http::MeChangingPassword(me): platform::http::MeChangingPassword,
    context: Option<axum::Extension<platform::http::RequestContext>>,
    Body(body): Body<Option<ChangePasswordBody>>,
) -> Response {
    let body = body.unwrap_or_default();
    let mut errors = Vec::new();
    if blank(body.current_password.as_deref()) {
        errors.push(FieldError { field: "currentPassword".to_owned(), message: "must not be blank".to_owned() });
    }
    if blank(body.new_password.as_deref()) {
        errors.push(FieldError { field: "newPassword".to_owned(), message: "must not be blank".to_owned() });
    } else if body.new_password.as_deref().is_some_and(|p| domain::text::java_len(p) > 128) {
        errors
            .push(FieldError { field: "newPassword".to_owned(), message: "size must be between 0 and 128".to_owned() });
    }
    if !errors.is_empty() {
        return problem_response(Problem::validation_failed(errors), None);
    }
    let change = crate::sign_in_methods::PasswordChange {
        current: body.current_password.as_deref(),
        new: body.new_password.as_deref(),
        log_out_others: true,
        remove_access: body.remove_access.unwrap_or(false),
    };
    let session = kept(context.as_deref());
    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => return internal("the database", &e),
    };
    let now = OffsetDateTime::now_utc();
    if let Err(e) =
        crate::sign_in_methods::change_own_password(&mut tx, &state.redis, me.0, &change, &session, now).await
    {
        return sign_in_refused(e);
    }
    if let Err(e) = tx.commit().await {
        return internal("the database", &e);
    }
    StatusCode::NO_CONTENT.into_response()
}

/// Java's body for the forced change: `{newPassword}`.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TemporaryBody {
    new_password: Option<String>,
}

/// PUT /api/me/sign-in-methods/temporary-password: the temporary password replaced (the gate's exit); 200 with the
/// sign-in methods.
async fn replace_temporary(
    State(state): State<AppState>,
    platform::http::MeChangingPassword(me): platform::http::MeChangingPassword,
    Body(body): Body<Option<TemporaryBody>>,
) -> Response {
    let new = body.and_then(|b| b.new_password);
    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => return internal("the database", &e),
    };
    let done =
        crate::sign_in_methods::replace_temporary_password(&mut tx, me.0, new.as_deref(), OffsetDateTime::now_utc());
    let methods = match done.await {
        Ok(methods) => methods,
        Err(e) => return sign_in_refused(e),
    };
    if let Err(e) = tx.commit().await {
        return internal("the database", &e);
    }
    Json(methods).into_response()
}

fn xsrf_cookie(token: &str) -> String {
    let secure = if secure() { "; Secure" } else { "" };
    format!("XSRF-TOKEN={token}; Path=/{secure}; SameSite=Strict")
}

/// The new session's cookie, Java's `SESSION` dropped, and a new `XSRF-TOKEN` (Java's attributes: readable by the
/// app, `SameSite=Strict`).
fn signed_in_cookies(session: &str) -> Vec<String> {
    let secure = if secure() { "; Secure" } else { "" };
    vec![
        format!("{}={session}; Path=/; Secure; HttpOnly; SameSite=Lax", sessions::COOKIE),
        format!("SESSION=; Path=/; Max-Age=0{secure}; HttpOnly; SameSite=Lax"),
        xsrf_cookie(&Uuid::new_v4().to_string()),
    ]
}

/// Whatever session the browser sent ends (#597 C2, the code review: a sign-in never keeps one): a Rust record, told to
/// push as signed out; a Java session, its keys, and push told too when it was signed in (C2's review, privacy: on a
/// shared browser the next person must not get the last one's notifications), as logging out does.
///
/// # Errors
/// Redis's or the database's, in words.
pub async fn end_sent(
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
        // read before the delete: a signed-in Java session says whose it is in its handoff; one waiting for a code has none
        let handoff = sessions::read_handoff(redis, &id).await.map_err(|e| e.to_string())?;
        redis::pipe()
            .del(keys::java_session(&id))
            .del(keys::java_expires(&id))
            .query_async::<()>(&mut redis.clone())
            .await
            .map_err(|e| e.to_string())?;
        if let Some(h) = handoff {
            let out = json!({ "userId": h.user, "sessionHash": crate::secrets::token_hash(&id) });
            outbox::append(conn, Target::Rust, revocation::SIGNED_OUT, &out).await.map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
