//! Ownership's routes (#596 slice D), as Java's `OwnershipController` answers them. The administrators' owner routes
//! are the admin crate's (they write the audit log).

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use domain::problem::{FieldError, Problem};
use platform::AppState;
use platform::http::{ApiProblem, ApiRoutes, Body, PathParam, Scope};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Actor;
use crate::ownership::{self, InvitationView};

impl From<ownership::Error> for ApiProblem {
    fn from(e: ownership::Error) -> Self {
        match e {
            ownership::Error::Db(e) => e.into(),
            ownership::Error::Refused(r) => r.problem().into(),
        }
    }
}

/// These routes, in the clubs area for tokens (Java's `ApiScopes`).
pub fn routes() -> ApiRoutes<AppState> {
    use Scope::{ClubsRead, ClubsWrite};
    ApiRoutes::new()
        .post("/api/clubs/{clubId}/ownership-invitations", ClubsWrite, invite)
        .get("/api/clubs/{clubId}/ownership-invitations", ClubsRead, of_club)
        .get("/api/me/ownership-invitations", ClubsRead, mine)
        .post("/api/ownership-invitations/{invitationId}/accept", ClubsWrite, accept)
        .post("/api/ownership-invitations/{invitationId}/decline", ClubsWrite, decline)
        .delete("/api/ownership-invitations/{invitationId}", ClubsWrite, revoke)
        .post("/api/clubs/{clubId}/owners/me/step-down", ClubsWrite, step_down)
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

/// `InviteOwnerRequest`: `inviteeId` (`@NotNull`), `transfer` (the inviter steps down when they accept).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InviteOwner {
    invitee_id: Option<Uuid>,
    #[serde(default)]
    transfer: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct InvitationCreated {
    invitation_id: Uuid,
}

async fn invite(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Body(body): Body<Option<InviteOwner>>,
) -> Result<Response, ApiProblem> {
    let body = body.unwrap_or_default();
    let Some(invitee) = body.invitee_id else {
        let missing = FieldError { field: "inviteeId".to_owned(), message: "must not be null".to_owned() };
        return Err(Problem::validation_failed(vec![missing]).into());
    };
    let mut tx = state.pool.begin().await?;
    let id = ownership::invite(&mut tx, actor, club, invitee, body.transfer, now()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(InvitationCreated { invitation_id: id })).into_response())
}

async fn of_club(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
) -> Result<Json<Vec<InvitationView>>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(ownership::of_club(&mut conn, actor, club).await?))
}

async fn mine(State(state): State<AppState>, actor: Actor) -> Result<Json<Vec<InvitationView>>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(ownership::mine(&mut conn, actor).await?))
}

async fn accept(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    ownership::accept(&mut tx, actor, id, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn decline(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    ownership::decline(&mut tx, actor, id, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn revoke(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    ownership::revoke(&mut tx, actor, id, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn step_down(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    ownership::step_down(&mut tx, actor, club, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
