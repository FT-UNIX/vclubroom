//! Discovery (ARCHITECTURE.md §1): the public landing page, the club directory and club profiles, read from the club
//! cards (`discovery.club_cards`) that the clubs' events keep up to date. Moved from Java in E61-S07.
//!
//! Every route is public and the same for everyone, so all of them are on the `public` role and nginx micro-caches
//! them. The events come from Java while clubs, memberships and the forum are there (the kinds below).

pub mod cards;
pub mod directory;

use axum::Json;
use axum::extract::State;
use domain::problem::Problem;
use platform::AppState;
use platform::http::{ApiProblem, ApiRoutes, Params, PathParam, bad_parameter};
use serde::Deserialize;

/// Java's `ClubProfileUpdated`, raised by Java's `DiscoveryBridge`.
pub const PROFILE_UPDATED: &str = "club.profile_updated";
/// Java's `ClubApproved`, raised by Java's `DiscoveryBridge` (history reads it too).
pub const APPROVED: &str = "club.approved";
/// Java's `MemberJoined`, raised by Java's `DiscoveryBridge`.
pub const MEMBER_JOINED: &str = "membership.member_joined";
/// Java's `PostPublished`, raised by Java's `DiscoveryBridge`.
pub const POST_PUBLISHED: &str = "forum.post_published";

/// This area's routes for the `public` role.
pub fn public_routes() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .public_get("/api/public/categories", categories)
        .public_get("/api/public/landing", landing)
        .public_get("/api/public/clubs", clubs)
        .public_get("/api/public/clubs/{slug}", club)
}

/// The fixed category list (R-20): the create-club form and the directory's filter.
async fn categories() -> Json<[&'static str; 9]> {
    Json(directory::CATEGORIES)
}

async fn landing(State(state): State<AppState>) -> Result<Json<directory::Landing>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(directory::landing(&mut conn).await?))
}

/// The directory's query, as Spring reads it: a parameter left empty takes its default.
#[derive(Debug, Default, Deserialize)]
struct SearchParams {
    q: Option<String>,
    category: Option<String>,
    tag: Option<String>,
    status: Option<String>,
    sort: Option<String>,
    page: Option<String>,
    size: Option<String>,
}

fn given(value: Option<&String>) -> Option<&str> {
    value.map(String::as_str).filter(|v| !v.is_empty())
}

/// A Java `int`: 400 `INVALID_PARAMETER` when it isn't one.
fn int(name: &str, value: Option<&String>, default: i32) -> Result<i64, ApiProblem> {
    match given(value) {
        None => Ok(i64::from(default)),
        Some(v) => v
            .trim()
            .parse::<i32>()
            .map(i64::from)
            .map_err(|_| bad_parameter(format!("Invalid value for parameter '{name}'."))),
    }
}

/// An unknown status (not `ACTIVE`, `ARCHIVED` or `ALL`) is a 400; an unknown sort falls back to `active`.
async fn clubs(
    State(state): State<AppState>,
    Params(p): Params<SearchParams>,
) -> Result<Json<directory::Page<directory::Card>>, ApiProblem> {
    let status = match given(p.status.as_ref()) {
        None => directory::Status::Active,
        Some(s) => directory::Status::parse(s).ok_or_else(|| bad_parameter("Invalid value for parameter 'status'."))?,
    };
    let query = directory::Query {
        status,
        sort: given(p.sort.as_ref()).map_or(directory::Sort::Active, directory::Sort::parse),
        page: int("page", p.page.as_ref(), 0)?,
        size: int("size", p.size.as_ref(), 20)?,
        q: p.q,
        category: p.category,
        tag: p.tag,
    };
    let mut conn = state.pool.acquire().await?;
    Ok(Json(directory::search(&mut conn, query).await?))
}

async fn club(
    State(state): State<AppState>,
    PathParam(slug): PathParam<String>,
) -> Result<Json<directory::Profile>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    directory::profile(&mut conn, &slug)
        .await?
        .map(Json)
        .ok_or_else(|| Problem::new(404, "CLUB_NOT_FOUND", "This club isn't available.").into())
}
