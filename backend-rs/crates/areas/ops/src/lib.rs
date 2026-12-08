//! Running the platform in the open (ARCHITECTURE.md §1): the changelog so far. The public status page moves with
//! the worker signals (E61-S14), the operators' report with the admin console.

pub mod changelog;

use axum::Json;
use axum::extract::State;
use platform::AppState;
use platform::http::ApiRoutes;

/// This area's routes for the `public` role (and `api`, nginx's fallback).
pub fn public_routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().public_get("/api/public/changelog", changelog_route)
}

/// Public (E19-S03): nginx caches it for seconds, like every public route.
async fn changelog_route(State(state): State<AppState>) -> Json<changelog::Changelog> {
    Json(changelog::read(state.release_notes.as_deref()).as_ref().clone())
}
