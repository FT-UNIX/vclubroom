//! The reports' routes (Java's `ReportController`). Filing and deciding are the clubs area's scopes, as Java's
//! `/api/reports/**`; the admins' queues are for admins at the edge, as `/api/admin/**`; the Community's queue is for
//! the app's own sessions, as `/api/community/**`.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use clubs::Actor;
use domain::problem::{FieldError, Problem};
use domain::text::java_len;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, ExtraLimit, Params, PathParam, Scope, bad_parameter};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use time::OffsetDateTime;
use uuid::Uuid;

use super::{ClubItem, New, Page, View};

pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .post("/api/reports", Scope::ClubsWrite.limited(ExtraLimit::Reports), file)
        .get("/api/clubs/{clubId}/reports", Scope::ClubsRead, club_queue)
        .get("/api/community/reports", Access::SessionOnly, community_queue)
        .get("/api/admin/reports", Access::Admin, admin_queue)
        .get("/api/admin/reports/club-content", Access::Admin, admin_club_queue)
        .post("/api/reports/{reportId}/dismiss", Scope::ClubsWrite, dismiss)
        .post("/api/admin/reports/{reportId}/remove-picture", Access::Admin, remove_picture)
        .post("/api/reports/{reportId}/send-to-admins", Scope::ClubsWrite, send_to_admins)
        .post("/api/reports/{reportId}/handled", Scope::ClubsWrite, handled)
}

/// A `String` as Jackson reads one: a JSON string, or any other scalar as its text; null as none.
fn java_string<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    match Option::<Value>::deserialize(d)? {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        Some(Value::Number(n)) => Ok(Some(n.to_string())),
        Some(Value::Bool(b)) => Ok(Some(b.to_string())),
        Some(_) => Err(serde::de::Error::custom("not a string")),
    }
}

/// Java's `ReportRequest`: `targetId` up to 40, `details` up to 1000.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReportRequest {
    #[serde(default, deserialize_with = "java_string")]
    target_type: Option<String>,
    #[serde(default, deserialize_with = "java_string")]
    target_id: Option<String>,
    #[serde(default, deserialize_with = "java_string")]
    reason: Option<String>,
    #[serde(default, deserialize_with = "java_string")]
    details: Option<String>,
}

/// Java's `RemovePictureRequest`: `reason` up to 300.
#[derive(Debug, Default, Deserialize)]
struct RemovePictureRequest {
    #[serde(default, deserialize_with = "java_string")]
    reason: Option<String>,
}

fn sizes(fields: &[(&str, Option<&String>, usize)]) -> Result<(), ApiProblem> {
    let errors: Vec<FieldError> = fields
        .iter()
        .filter(|(_, v, max)| v.is_some_and(|v| java_len(v) > *max))
        .map(|(field, _, max)| FieldError {
            field: (*field).to_owned(),
            message: format!("size must be between 0 and {max}"),
        })
        .collect();
    if errors.is_empty() { Ok(()) } else { Err(Problem::validation_failed(errors).into()) }
}

#[derive(Serialize)]
struct Filed {
    id: Uuid,
}

async fn file(
    State(state): State<AppState>,
    actor: Actor,
    Body(request): Body<Option<ReportRequest>>,
) -> Result<(StatusCode, Json<Filed>), ApiProblem> {
    let request = request.unwrap_or_default();
    sizes(&[("targetId", request.target_id.as_ref(), 40), ("details", request.details.as_ref(), 1000)])?;
    let new = New {
        target_type: request.target_type,
        target_id: request.target_id,
        reason: request.reason,
        details: request.details,
    };
    let mut tx = state.pool.begin().await?;
    let id = super::file(&mut tx, actor, &new, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Filed { id })))
}

async fn club_queue(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
) -> Result<Json<Vec<View>>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(super::club_queue(&mut conn, files(&state), actor, club).await?))
}

async fn community_queue(State(state): State<AppState>, actor: Actor) -> Result<Json<Vec<View>>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(super::community_queue(&mut conn, files(&state), actor).await?))
}

async fn admin_queue(State(state): State<AppState>, actor: Actor) -> Result<Json<Vec<View>>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(super::admin_queue(&mut conn, files(&state), actor).await?))
}

fn files(state: &AppState) -> super::Files<'_> {
    super::Files { public: &state.public_files, objects: state.objects.as_ref() }
}

/// Spring's `int` parameters: an empty one takes its default.
#[derive(Debug, Default, Deserialize)]
struct PageParams {
    page: Option<String>,
    size: Option<String>,
}

fn int(name: &str, value: Option<&String>, default: i32) -> Result<i64, ApiProblem> {
    match value.map(String::as_str).filter(|v| !v.is_empty()) {
        None => Ok(i64::from(default)),
        Some(v) => v
            .trim()
            .parse::<i32>()
            .map(i64::from)
            .map_err(|_| bad_parameter(format!("Invalid value for parameter '{name}'."))),
    }
}

async fn admin_club_queue(
    State(state): State<AppState>,
    actor: Actor,
    Params(p): Params<PageParams>,
) -> Result<Json<Page<ClubItem>>, ApiProblem> {
    let page = int("page", p.page.as_ref(), 0)?;
    let size = int("size", p.size.as_ref(), 20)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(super::admin_club_queue(&mut conn, files(&state), actor.user, page, size).await?))
}

async fn decide(state: &AppState, actor: Actor, report: Uuid, outcome: &str) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    super::decide(&mut tx, actor, report, outcome, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn dismiss(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(report): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    decide(&state, actor, report, "DISMISSED").await
}

async fn handled(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(report): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    decide(&state, actor, report, "ACTIONED").await
}

async fn send_to_admins(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(report): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    super::send_to_admins(&mut tx, actor, report, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_picture(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(report): PathParam<Uuid>,
    Body(request): Body<Option<RemovePictureRequest>>,
) -> Result<StatusCode, ApiProblem> {
    let request = request.unwrap_or_default();
    sizes(&[("reason", request.reason.as_ref(), 300)])?;
    let now = OffsetDateTime::now_utc();
    let mut tx = state.pool.begin().await?;
    let file = super::remove_picture(&mut tx, actor, report, request.reason.as_deref(), &state.public_url, now).await?;
    tx.commit().await?;
    // the file goes only once the row has (Java's discard after commit); a failure is only logged
    if let (Some(file), Some(objects)) = (file, state.objects.as_ref())
        && let Err(error) = objects.delete(&file.bucket, &file.key).await
    {
        tracing::warn!(?error, bucket = %file.bucket, key = %file.key, "could not delete a removed profile picture");
    }
    Ok(StatusCode::NO_CONTENT)
}
