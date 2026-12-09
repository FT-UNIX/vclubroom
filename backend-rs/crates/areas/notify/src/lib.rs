//! Notifications and email (ARCHITECTURE.md §1), moved from Java in E61-S08: who hears of what and how
//! ([`dispatch`]), people's choices ([`preferences`]), the inbox ([`inbox`]) and the email outbox the `mail` role
//! sends ([`email`]).
//!
//! Every notification arrives as an outbox row ([`dispatch::REQUESTED`]): from Rust areas through
//! [`dispatch::request`], and from Java's listeners, whose dispatcher writes the same row while they're there. Java's
//! account merge (E37-S04) still moves someone's notifications and choices, with identity.

pub mod dispatch;
pub mod email;
pub mod inbox;
pub mod preferences;
pub mod types;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use domain::problem::Problem;
use platform::AppState;
use platform::http::{ApiProblem, ApiRoutes, Body, Me, Params, PathParam, Scope, bad_parameter};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

pub use dispatch::{Draft, Request, request};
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
}

async fn save_group(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(group): PathParam<Group>,
    Body(request): Body<GroupRequest>,
) -> Result<Json<Vec<preferences::View>>, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    let views = preferences::save_group(&mut tx, me.0, group, request.in_app, request.email).await?;
    tx.commit().await?;
    Ok(Json(views))
}
