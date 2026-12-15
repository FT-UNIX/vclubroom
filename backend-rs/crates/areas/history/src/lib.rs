//! History (ARCHITECTURE.md §1): a club's timeline, the facts of its life era by era (requested, founded, owners
//! added, stepping down or removed, archived, revived). Moved from Java in E61-S07.
//!
//! The facts come from Java's events while clubs and memberships are there (the kinds below); Java's account merge
//! (E37-S04) still moves someone's entries to the account they're merged into, with identity.

pub mod timeline;

use axum::Json;
use axum::extract::State;
use clubs::Actor;
use domain::problem::Problem;
use platform::AppState;
use platform::http::{ApiProblem, ApiRoutes, Params, PathParam, Scope, bad_parameter};
use serde::Deserialize;
use uuid::Uuid;

/// Java's `ClubCreationRequested`, raised by Java's `HistoryBridge`.
pub const CREATION_REQUESTED: &str = "club.creation_requested";
/// Java's `ClubRevived`, raised by Java's `HistoryBridge`.
pub const REVIVED: &str = "club.revived";
/// Java's `OwnerAdded`, raised by Java's `HistoryBridge`.
pub const OWNER_ADDED: &str = "membership.owner_added";
/// Java's `OwnerSteppedDown`, raised by Java's `HistoryBridge`.
pub const OWNER_STEPPED_DOWN: &str = "membership.owner_stepped_down";
/// Java's `OwnerRemoved`, raised by Java's `HistoryBridge`.
pub const OWNER_REMOVED: &str = "membership.owner_removed";

/// This area's routes for the `api` role: the clubs area for tokens (Java's `ApiScopes`).
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().get("/api/clubs/{clubId}/timeline", Scope::ClubsRead, club_timeline)
}

#[derive(Debug, Default, Deserialize)]
struct PageParams {
    cursor: Option<String>,
    limit: Option<String>,
}

/// An open club's timeline (active or archived) for anyone signed in; a pending or rejected one's for administrators
/// only, as if it didn't exist for the others.
async fn club_timeline(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Params(p): Params<PageParams>,
) -> Result<Json<timeline::Page>, ApiProblem> {
    let limit = match p.limit.as_deref().filter(|l| !l.is_empty()) {
        None => 30,
        Some(l) => l.trim().parse::<i32>().map_err(|_| bad_parameter("Invalid value for parameter 'limit'."))?,
    };
    let mut conn = state.pool.acquire().await?;
    let not_found = || ApiProblem::from(Problem::new(404, "CLUB_NOT_FOUND", "This club isn't available."));
    let found = clubs::find(&mut *conn, club).await?.ok_or_else(not_found)?;
    let open = found.status == "ACTIVE" || found.status == "ARCHIVED";
    if !open && !actor.admin {
        return Err(not_found());
    }
    let after = match p.cursor.as_deref() {
        None => timeline::Cursor::FIRST,
        Some(c) => timeline::Cursor::decode(c).ok_or_else(|| {
            ApiProblem::from(Problem::new(400, "INVALID_CURSOR", "The pagination cursor is invalid."))
        })?,
    };
    Ok(Json(timeline::page(&mut conn, club, after, i64::from(limit.clamp(1, 100))).await?))
}
