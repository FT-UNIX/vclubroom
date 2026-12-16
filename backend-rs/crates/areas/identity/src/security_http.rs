//! #597 B1's routes: a person's own tokens, second factor and sign-in methods, and (#1807) their signed-in sessions (Java's `TokenController`,
//! `TwoFactorController`, `SignInMethodsController` but for starting a 42 link). All are the app's only, never a
//! token's (Java's `ApiScopes.NOT_FOR_TOKENS`). Java still signs people in; whoami tells these routes when this session
//! signed in, how, and its id ([`ThisSession`]).

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use domain::problem::{FieldError, Problem};
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, PathParam, RequestContext, ThisSession};
use serde::Deserialize;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::revocation::Kept;
use crate::sign_in_methods::{self, PasswordChange, SignInMethods};
use crate::tokens::{self, CreatedToken, TokenView};
use crate::two_factor::{self, FirstFactor, Setup, Status};

/// These routes.
pub fn routes() -> ApiRoutes<AppState> {
    let app = Access::SessionOnly;
    ApiRoutes::new()
        .get("/api/me/tokens", app, list_tokens)
        .post("/api/me/tokens", app, create_token)
        .delete("/api/me/tokens/{tokenId}", app, revoke_token)
        .get("/api/me/two-factor", app, two_factor_status)
        .post("/api/me/two-factor", app, start_two_factor)
        .post("/api/me/two-factor/confirm", app, confirm_two_factor)
        .post("/api/me/two-factor/recovery-codes", app, new_recovery_codes)
        .delete("/api/me/two-factor", app, turn_off_two_factor)
        .get("/api/me/sign-in-methods", app, sign_in_methods)
        .put("/api/me/sign-in-methods/password", app, set_password)
        .delete("/api/me/sign-in-methods/password", app, remove_password)
        .get("/api/me/sessions", app, my_sessions)
        .delete("/api/me/sessions/{id}", app, end_session)
        .post("/api/me/sessions/log-out-others", app, log_out_others)
}

/// #1807 (SD-1): "Your sessions", this browser first, then by last activity, in both stores.
async fn my_sessions(
    State(state): State<AppState>,
    me: ThisSession,
) -> Result<Json<Vec<crate::my_sessions::SessionView>>, Refused> {
    let current = me.facts.id.as_deref().map(Kept::from_session_id);
    let views = crate::my_sessions::list(&state.redis, me.user.0, current.as_ref(), now(), crate::sessions::cutover())
        .await
        .map_err(ApiProblem::from)?;
    Ok(Json(views))
}

/// #1807 (SD-1): logs one of my browsers out, by its listed id. As Java's: no fresh proof and no notice (#1188's
/// security review: ending one, which the owner picks, only takes access away).
async fn end_session(
    State(state): State<AppState>,
    me: ThisSession,
    PathParam(id): PathParam<String>,
) -> Result<StatusCode, Refused> {
    let mut tx = state.pool.begin().await?;
    let ended = crate::my_sessions::end(&state.redis, &mut tx, me.user.0, &id).await.map_err(|e| match e {
        crate::my_sessions::Error::Redis(e) => ApiProblem::from(e),
        crate::my_sessions::Error::Db(e) => ApiProblem::from(e),
    })?;
    if !ended {
        return Err(Problem::new(404, "SESSION_NOT_FOUND", "That session already ended.").into());
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LoggedOut {
    logged_out: usize,
}

/// #1807 (SD-1): "Log out other devices", for everyone; this browser stays. Behind SD-2's check (a sign-in or "Confirm
/// it's you" from the last 10 minutes); the security notice when any went.
async fn log_out_others(
    State(state): State<AppState>,
    me: ThisSession,
    axum::Extension(context): axum::Extension<RequestContext>,
) -> Result<Json<LoggedOut>, Refused> {
    if context.last_proof.is_none_or(|at| at + platform::http::caller::FRESH_PROOF < now()) {
        return Err(Problem::new(403, "SIGN_IN_AGAIN", "Confirm it's you first.").into());
    }
    let kept = me.facts.id.as_deref().map(Kept::from_session_id);
    let at = now();
    let mut tx = state.pool.begin().await?;
    let ended = crate::revocation::revoke_all_except(&state.redis, &mut tx, me.user.0, kept.as_ref())
        .await
        .map_err(|e| ApiProblem::internal("ending sessions", &e))?;
    if ended.total() > 0 {
        crate::notices::security_action(&mut tx, me.user.0, "OTHER_DEVICES_LOGGED_OUT", None, at).await?;
    }
    tx.commit().await?;
    Ok(Json(LoggedOut { logged_out: ended.total() }))
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

/// A refusal, with `Retry-After` for a paused password (Java's `TooManyTriesException`).
pub struct Refused(ApiProblem, Option<i64>);

impl IntoResponse for Refused {
    fn into_response(self) -> Response {
        let mut response = self.0.into_response();
        if let Some(seconds) = self.1
            && let Ok(value) = HeaderValue::from_str(&seconds.to_string())
        {
            response.headers_mut().insert(header::RETRY_AFTER, value);
        }
        response
    }
}

impl<E: Into<ApiProblem>> From<E> for Refused {
    fn from(e: E) -> Self {
        Self(e.into(), None)
    }
}

impl From<tokens::Error> for ApiProblem {
    fn from(e: tokens::Error) -> Self {
        match e {
            tokens::Error::Db(e) => e.into(),
            tokens::Error::Refused(r) => r.problem().into(),
        }
    }
}

fn two_factor_refused(e: two_factor::Error) -> Refused {
    match e {
        two_factor::Error::Db(e) => e.into(),
        two_factor::Error::Redis(e) => e.into(),
        two_factor::Error::Sealed(e) => {
            ApiProblem::internal("a second factor this key can't open", &format!("{e:?}")).into()
        }
        two_factor::Error::Refused(r) => Refused(r.problem().into(), r.retry_after()),
    }
}

fn sign_in_refused(e: sign_in_methods::Error) -> Refused {
    match e {
        sign_in_methods::Error::Db(e) => e.into(),
        sign_in_methods::Error::Redis(e) => ApiProblem::internal("a Redis error", &e).into(),
        sign_in_methods::Error::Refused(r) => Refused(r.problem().into(), r.retry_after()),
    }
}

/// The parts of this session a change needs: its sign-in, its last proof, and its id to keep.
fn session_of(me: &ThisSession, context: Option<&RequestContext>) -> sign_in_methods::ThisSession {
    sign_in_methods::ThisSession {
        signed_in_at: me.facts.auth_time,
        last_proof: context.and_then(|c| c.last_proof),
        kept: me.facts.id.as_deref().map(Kept::from_session_id),
    }
}

fn invalid(errors: Vec<FieldError>) -> Refused {
    Problem::validation_failed(errors).into()
}

fn field(name: &str, message: &str) -> FieldError {
    FieldError { field: name.to_owned(), message: message.to_owned() }
}

async fn list_tokens(State(state): State<AppState>, me: ThisSession) -> Result<Json<Vec<TokenView>>, Refused> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(tokens::list(&mut conn, me.user.0, now()).await?))
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTokenBody {
    name: Option<String>,
    scopes: Option<Vec<String>>,
    #[serde(default, with = "platform::instant::option")]
    expires_at: Option<OffsetDateTime>,
}

async fn create_token(
    State(state): State<AppState>,
    me: ThisSession,
    axum::Extension(context): axum::Extension<RequestContext>,
    Body(body): Body<CreateTokenBody>,
) -> Result<(StatusCode, Json<CreatedToken>), Refused> {
    let name = body.name.unwrap_or_default();
    let mut scopes = body.scopes.unwrap_or_default();
    let mut errors = Vec::new();
    if name.trim().is_empty() {
        errors.push(field("name", "must not be blank"));
    } else if domain::text::java_len(&name) > 80 {
        errors.push(field("name", "size must be between 0 and 80"));
    }
    if scopes.is_empty() {
        errors.push(field("scopes", "must not be empty"));
    }
    if !errors.is_empty() {
        return Err(invalid(errors));
    }
    // Java's requireFresh: a sign-in or "Confirm it's you" from the last 10 minutes
    if context.last_proof.is_none_or(|at| at + platform::http::caller::FRESH_PROOF < now()) {
        return Err(Problem::new(403, "SIGN_IN_AGAIN", "Confirm it's you first.").into());
    }
    scopes.dedup();
    let mut tx = state.pool.begin().await?;
    let created = tokens::create(&mut tx, me.user.0, &name, &scopes, body.expires_at, now()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn revoke_token(
    State(state): State<AppState>,
    me: ThisSession,
    PathParam(token): PathParam<Uuid>,
) -> Result<StatusCode, Refused> {
    let mut conn = state.pool.acquire().await?;
    tokens::revoke(&mut conn, me.user.0, token, now()).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn two_factor_status(State(state): State<AppState>, me: ThisSession) -> Result<Json<Status>, Refused> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(two_factor::status(&mut conn, me.user.0).await?))
}

#[derive(Debug, Default, Deserialize)]
struct PasswordBody {
    password: Option<String>,
}

async fn start_two_factor(
    State(state): State<AppState>,
    me: ThisSession,
    Body(body): Body<Option<PasswordBody>>,
) -> Result<Json<Setup>, Refused> {
    let password = body.and_then(|b| b.password);
    let settings = two_factor::settings();
    let mut tx = state.pool.begin().await?;
    let setup = two_factor::start(
        &mut tx,
        &state.redis,
        settings.key.as_ref(),
        me.user.0,
        password.as_deref(),
        me.facts.auth_time,
        now(),
    )
    .await
    .map_err(two_factor_refused)?;
    tx.commit().await?;
    Ok(Json(setup))
}

/// Java's `TwoFactorCodeRequest`: `code` `@NotBlank @Size(max = 16)`, `password` `@Size(max = 200)`.
#[derive(Debug, Default, Deserialize)]
struct CodeBody {
    code: Option<String>,
    password: Option<String>,
}

impl CodeBody {
    fn valid(&self) -> Result<&str, Refused> {
        let mut errors = Vec::new();
        match self.code.as_deref() {
            None => errors.push(field("code", "must not be blank")),
            Some(c) if c.trim().is_empty() => errors.push(field("code", "must not be blank")),
            Some(c) if domain::text::java_len(c) > 16 => errors.push(field("code", "size must be between 0 and 16")),
            Some(_) => {}
        }
        if self.password.as_deref().is_some_and(|p| domain::text::java_len(p) > 200) {
            errors.push(field("password", "size must be between 0 and 200"));
        }
        if errors.is_empty() { Ok(self.code.as_deref().unwrap_or_default()) } else { Err(invalid(errors)) }
    }
}

/// A route that checks a code: the first factor first (outside the change, as Java's), then the change, kept even
/// when the code is wrong (the count and any lock).
async fn with_code<T>(
    state: &AppState,
    me: &ThisSession,
    body: &CodeBody,
    change: impl AsyncFnOnce(&mut sqlx::PgConnection, Uuid, &str) -> Result<T, two_factor::Error>,
) -> Result<T, Refused> {
    let code = body.valid()?;
    let user = me.user.0;
    let forty_two_at = me.facts.auth_time.filter(|_| me.facts.with_forty_two());
    let first = FirstFactor { password: body.password.as_deref(), forty_two_at };
    let mut conn = state.pool.acquire().await?;
    two_factor::prove_first(&mut conn, &state.redis, user, first, now()).await.map_err(two_factor_refused)?;
    drop(conn);
    let mut tx = state.pool.begin().await?;
    match change(&mut tx, user, code).await {
        Ok(done) => {
            tx.commit().await?;
            Ok(done)
        }
        Err(two_factor::Error::Refused(r)) if r.keeps_changes() => {
            tx.commit().await?;
            Err(Refused(r.problem().into(), None))
        }
        Err(e) => Err(two_factor_refused(e)),
    }
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RecoveryCodes {
    recovery_codes: Vec<String>,
}

async fn confirm_two_factor(
    State(state): State<AppState>,
    me: ThisSession,
    Body(body): Body<CodeBody>,
) -> Result<Json<RecoveryCodes>, Refused> {
    let key = two_factor::settings().key.as_ref();
    let codes =
        with_code(&state, &me, &body, async |c, user, code| two_factor::confirm(c, key, user, code, now()).await)
            .await?;
    Ok(Json(RecoveryCodes { recovery_codes: codes }))
}

async fn new_recovery_codes(
    State(state): State<AppState>,
    me: ThisSession,
    Body(body): Body<CodeBody>,
) -> Result<Json<RecoveryCodes>, Refused> {
    let key = two_factor::settings().key.as_ref();
    let codes =
        with_code(&state, &me, &body, async |c, user, code| two_factor::new_codes(c, key, user, code, now()).await)
            .await?;
    Ok(Json(RecoveryCodes { recovery_codes: codes }))
}

async fn turn_off_two_factor(
    State(state): State<AppState>,
    me: ThisSession,
    Body(body): Body<CodeBody>,
) -> Result<StatusCode, Refused> {
    let settings = two_factor::settings();
    let (key, must) = (settings.key.as_ref(), settings.admins_must());
    with_code(&state, &me, &body, async |c, user, code| two_factor::turn_off(c, key, must, user, code, now()).await)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn sign_in_methods(State(state): State<AppState>, me: ThisSession) -> Result<Json<SignInMethods>, Refused> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(sign_in_methods::of(&mut conn, me.user.0).await.map_err(sign_in_refused)?))
}

/// Java's `PasswordChange`: `logOutOtherDevices` null or absent is true, `removeAccess` false.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PasswordChangeBody {
    current_password: Option<String>,
    new_password: Option<String>,
    log_out_other_devices: Option<bool>,
    remove_access: Option<bool>,
}

async fn set_password(
    State(state): State<AppState>,
    me: ThisSession,
    context: Option<axum::Extension<RequestContext>>,
    Body(body): Body<PasswordChangeBody>,
) -> Result<Json<SignInMethods>, Refused> {
    let change = PasswordChange {
        current: body.current_password.as_deref(),
        new: body.new_password.as_deref(),
        log_out_others: body.log_out_other_devices.unwrap_or(true),
        remove_access: body.remove_access.unwrap_or(false),
    };
    let session = session_of(&me, context.as_ref().map(|c| &c.0));
    let mut tx = state.pool.begin().await?;
    let done = sign_in_methods::set_password(&mut tx, &state.redis, me.user.0, &change, &session, now())
        .await
        .map_err(sign_in_refused)?;
    tx.commit().await?;
    Ok(Json(done))
}

async fn remove_password(
    State(state): State<AppState>,
    me: ThisSession,
    context: Option<axum::Extension<RequestContext>>,
    Body(body): Body<Option<PasswordBody>>,
) -> Result<Json<SignInMethods>, Refused> {
    let password = body.and_then(|b| b.password);
    let session = session_of(&me, context.as_ref().map(|c| &c.0));
    let mut tx = state.pool.begin().await?;
    let done = sign_in_methods::remove_password(&mut tx, &state.redis, me.user.0, password.as_deref(), &session, now())
        .await
        .map_err(sign_in_refused)?;
    tx.commit().await?;
    Ok(Json(done))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rust_session_is_kept_as_rust_and_a_java_one_as_java() {
        assert_eq!(Kept::from_session_id("rs:ab12"), Kept::Rust("ab12".to_owned()));
        assert_eq!(
            Kept::from_session_id("6f1c0e2a-0000-4000-8000-000000000001"),
            Kept::Java("6f1c0e2a-0000-4000-8000-000000000001".to_owned())
        );
    }
}
