//! Notifications and email (ARCHITECTURE.md §1), moved from Java in E61-S08: who hears of what and how
//! ([`dispatch`]), people's choices ([`preferences`]), the inbox ([`inbox`]) and the email outbox the `mail` role
//! sends ([`email`]).
//!
//! Push to phones and computers (E46-S01) is [`push`]: devices, the push outbox and its sender, which the `push`
//! role runs; [`webpush`] is its crypto.
//!
//! Every notification arrives as an outbox row ([`dispatch::REQUESTED`]): from Rust areas through
//! [`dispatch::request`], and from Java's listeners, whose dispatcher writes the same row while they're there. Java's
//! account merge (E37-S04) still moves someone's notifications and choices, with identity.

pub mod dispatch;
pub mod email;
mod hidden;
pub mod inbox;
pub mod preferences;
pub mod push;
pub mod removal;
pub mod settle;
pub mod titles;
pub mod types;
pub mod webpush;
pub mod withdrawn;

use std::sync::OnceLock;

use axum::Extension;
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use base64::Engine as _;
use domain::problem::Problem;
use platform::AppState;
use platform::http::{
    Access, ApiProblem, ApiRoutes, Body, Me, Params, PathParam, RequestContext, Scope, bad_parameter,
};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

pub use dispatch::{Draft, Request, request, request_after, request_rewrite};
pub use types::{Group, Type};

/// This area's routes for the `api` role: the notifications area for tokens (Java's `ApiScopes`).
pub fn routes() -> ApiRoutes<AppState> {
    use Scope::{NotificationsRead, NotificationsWrite};
    ApiRoutes::new()
        .get("/api/notifications", NotificationsRead, my_inbox)
        .get("/api/notifications/unread-count", NotificationsRead, unread_count)
        .post("/api/notifications/{notificationId}/read", NotificationsWrite, mark_read)
        .post("/api/notifications/read-all", NotificationsWrite, mark_all_read)
        .get("/api/me/notification-preferences", NotificationsRead, my_preferences)
        .put("/api/me/notification-preferences", NotificationsWrite, save_preferences)
        .put("/api/me/notification-preferences/groups/{group}", NotificationsWrite, save_group)
        .get("/api/me/notification-settings", NotificationsRead, my_settings)
        .put("/api/me/notification-settings", NotificationsWrite, save_settings)
        // A browser's own subscription: sessions only, never a token.
        .get("/api/me/push-subscriptions", Access::SessionOnly, my_devices)
        .post("/api/me/push-subscriptions", Access::SessionOnly, subscribe)
        .delete("/api/me/push-subscriptions/{subscriptionId}", Access::SessionOnly, unsubscribe)
        .post("/api/me/push-subscriptions/{subscriptionId}/test", Access::SessionOnly, send_test)
}

/// This area's routes for the `public` role: the VAPID public key, the same for everyone.
pub fn public_routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().public_get("/api/public/push/key", push_key)
}

/// The VAPID public key, read once from `PUSH_VAPID_KEY` (an invalid key is the push role's error to log).
fn public_key() -> Option<&'static str> {
    static KEY: OnceLock<Option<String>> = OnceLock::new();
    KEY.get_or_init(|| webpush::Vapid::from_vars(|k| std::env::var(k).ok()).ok().flatten().map(|v| v.public_key))
        .as_deref()
}

/// The browser's session id: as the sign-in check names it (#597 C1: `rs:<hash>` for a Rust session), else Spring
/// Session's `SESSION` cookie, which is the id in base64.
fn session_id(context: Option<&RequestContext>, headers: &HeaderMap) -> Option<String> {
    if let Some(id) = context.and_then(|c| c.session.id.clone()).filter(|id| !id.is_empty()) {
        return Some(id);
    }
    let cookies = headers.get_all(header::COOKIE).into_iter().filter_map(|v| v.to_str().ok());
    let value = cookies.flat_map(|c| c.split(';')).find_map(|pair| pair.trim().strip_prefix("SESSION="))?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(value).ok()?;
    String::from_utf8(bytes).ok()
}

fn device_not_found() -> ApiProblem {
    Problem::new(404, "PUSH_SUBSCRIPTION_NOT_FOUND", "This device isn't available.").into()
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InboxParams {
    unread_only: Option<String>,
    cursor: Option<String>,
    limit: Option<String>,
}

/// Spring's boolean parameter: true/false, on/off, yes/no, 1/0, any case.
fn flag(value: Option<&str>, name: &str) -> Result<bool, ApiProblem> {
    match value.map(str::to_ascii_lowercase).as_deref() {
        Some("true" | "on" | "yes" | "1") => Ok(true),
        None | Some("" | "false" | "off" | "no" | "0") => Ok(false),
        Some(_) => Err(bad_parameter(format!("Invalid value for parameter '{name}'."))),
    }
}

async fn my_inbox(
    State(state): State<AppState>,
    Me(me): Me,
    Params(p): Params<InboxParams>,
) -> Result<Json<inbox::Page>, ApiProblem> {
    let unread_only = flag(p.unread_only.as_deref(), "unreadOnly")?;
    let limit = match p.limit.as_deref().filter(|l| !l.is_empty()) {
        None => 20,
        Some(l) => l.trim().parse::<i32>().map_err(|_| bad_parameter("Invalid value for parameter 'limit'."))?,
    };
    let after = match p.cursor.as_deref() {
        None => inbox::Cursor::FIRST,
        Some(c) => inbox::Cursor::decode(c).ok_or_else(|| {
            ApiProblem::from(Problem::new(400, "INVALID_CURSOR", "The pagination cursor is invalid."))
        })?,
    };
    let mut conn = state.pool.acquire().await?;
    Ok(Json(inbox::page(&mut conn, me.0, unread_only, after, i64::from(limit.clamp(1, 50))).await?))
}

async fn unread_count(State(state): State<AppState>, Me(me): Me) -> Result<Json<Value>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(json!({ "count": inbox::unread_count(&mut conn, me.0).await? })))
}

async fn mark_read(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    inbox::mark_read(&mut conn, me.0, id, OffsetDateTime::now_utc()).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn mark_all_read(State(state): State<AppState>, Me(me): Me) -> Result<StatusCode, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    inbox::mark_all_read(&mut conn, me.0, OffsetDateTime::now_utc()).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn my_preferences(State(state): State<AppState>, Me(me): Me) -> Result<Json<Vec<preferences::View>>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(preferences::all_for(&mut conn, me.0).await?))
}

async fn save_preferences(
    State(state): State<AppState>,
    Me(me): Me,
    Body(choices): Body<Vec<preferences::Choice>>,
) -> Result<Json<Vec<preferences::View>>, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    let views = preferences::save(&mut tx, me.0, &choices).await?;
    tx.commit().await?;
    Ok(Json(views))
}

/// Java's `GroupRequest`: a channel left out (or null) keeps each type's value.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GroupRequest {
    in_app: Option<bool>,
    email: Option<bool>,
    push: Option<bool>,
}

async fn save_group(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(group): PathParam<Group>,
    Body(request): Body<GroupRequest>,
) -> Result<Json<Vec<preferences::View>>, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    let views = preferences::save_group(&mut tx, me.0, group, request.in_app, request.email, request.push).await?;
    tx.commit().await?;
    Ok(Json(views))
}

async fn my_settings(State(state): State<AppState>, Me(me): Me) -> Result<Json<push::Settings>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(push::settings(&mut conn, me.0).await?))
}

async fn save_settings(
    State(state): State<AppState>,
    Me(me): Me,
    Body(new): Body<push::Settings>,
) -> Result<Json<push::Settings>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(push::save_settings(&mut conn, me.0, new).await?))
}

/// 404 `PUSH_UNAVAILABLE` without a key: the app then offers no push.
async fn push_key() -> Result<Json<Value>, ApiProblem> {
    let key = public_key().ok_or_else(|| {
        ApiProblem::from(Problem::new(404, "PUSH_UNAVAILABLE", "Push notifications aren't set up here."))
    })?;
    Ok(Json(json!({ "publicKey": key })))
}

async fn my_devices(
    State(state): State<AppState>,
    Me(me): Me,
    context: Option<Extension<RequestContext>>,
    headers: HeaderMap,
) -> Result<Json<Vec<push::Device>>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    let session = session_id(context.as_deref(), &headers);
    Ok(Json(push::list(&mut conn, me.0, session.as_deref()).await?))
}

async fn subscribe(
    State(state): State<AppState>,
    Me(me): Me,
    context: Option<Extension<RequestContext>>,
    headers: HeaderMap,
    Body(new): Body<push::NewSubscription>,
) -> Result<(StatusCode, Json<push::Device>), ApiProblem> {
    if public_key().is_none() {
        return Err(Problem::new(409, "PUSH_UNAVAILABLE", "Push notifications aren't set up here.").into());
    }
    let agent = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok());
    let mut tx = state.pool.begin().await?;
    let session = session_id(context.as_deref(), &headers);
    let device =
        match push::subscribe(&mut tx, me.0, session.as_deref(), &new, agent, OffsetDateTime::now_utc()).await? {
            Ok(device) => device,
            Err(push::Refused::Endpoint) => {
                return Err(ApiProblem::bad_request("PUSH_ENDPOINT_NOT_ALLOWED", "This push service isn't supported."));
            }
            Err(push::Refused::Keys) => {
                return Err(ApiProblem::bad_request("INVALID_PUSH_KEYS", "The subscription's keys aren't valid."));
            }
        };
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(device)))
}

async fn unsubscribe(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    if push::remove(&mut conn, me.0, id).await? { Ok(StatusCode::NO_CONTENT) } else { Err(device_not_found()) }
}

async fn send_test(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    match push::queue_test(&mut tx, me.0, id, OffsetDateTime::now_utc()).await? {
        Ok(()) => {
            tx.commit().await?;
            Ok(StatusCode::ACCEPTED)
        }
        Err(push::TestRefused::NotMine) => Err(device_not_found()),
        Err(push::TestRefused::TooMany(next)) => Err(Problem::new(
            429,
            "TOO_MANY_PUSH_TESTS",
            format!("You can send {} tests an hour. Try again at {}.", push::TESTS_PER_HOUR, lisbon_time(next)),
        )
        .into()),
    }
}

/// #1315 (TP-2): a moment as Lisbon's 24-hour clock shows it ("21:05").
fn lisbon_time(at: OffsetDateTime) -> String {
    jiff::Timestamp::from_second(at.unix_timestamp())
        .ok()
        .and_then(|t| jiff::tz::TimeZone::get("Europe/Lisbon").ok().map(|z| t.to_zoned(z)))
        .map_or_else(String::new, |z| z.strftime("%H:%M").to_string())
}
