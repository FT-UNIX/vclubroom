//! Running the platform in the open (ARCHITECTURE.md §1): the changelog, the public status page and the admins'
//! health view (E61-S14), and the operators' report (#598 F1, [`report`]).

pub mod api_docs;
pub mod changelog;
pub mod collect;
pub mod release;
pub mod report;
pub mod status;

use axum::Json;
use axum::extract::State;
use platform::AppState;
use platform::http::{Access, ApiRoutes};

/// This area's routes for the `public` role (and `api`, nginx's fallback).
pub fn public_routes() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .public_get("/api/public/changelog", changelog_route)
        .public_get("/api/public/status", status_route)
        .public_get("/api/public/login-status", login_status_route)
}

/// This area's routes for the `api` role.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().get("/api/admin/platform/health", Access::Admin, health_route)
}

/// The changelog with when carried-over logins end (#1611 SWW-4), for public pages: Java's `Changelog`.
#[derive(Debug, serde::Serialize)]
struct ChangelogAnswer {
    #[serde(flatten)]
    changelog: changelog::Changelog,
    #[serde(rename = "sessionsEndAt", with = "platform::instant::option")]
    sessions_end_at: Option<time::OffsetDateTime>,
}

/// Public (E19-S03): nginx caches it for seconds, like every public route.
async fn changelog_route(State(state): State<AppState>) -> Json<ChangelogAnswer> {
    Json(ChangelogAnswer {
        changelog: changelog::read(state.release_notes.as_deref()).as_ref().clone(),
        sessions_end_at: changelog::sessions_end_at(time::OffsetDateTime::now_utc()),
    })
}

/// Public (E19-S02, E61-S14): checked at most every 10 s per process, and cached for seconds by nginx.
async fn status_route(State(state): State<AppState>) -> Json<collect::PublicStatus> {
    Json(collect::public_status(&state).await.as_ref().clone())
}

/// Public (#1363, FD-3): from the same 10 s snapshot as the status page; caches may keep it 30 s.
async fn login_status_route(
    State(state): State<AppState>,
) -> ([(axum::http::header::HeaderName, &'static str); 1], Json<collect::LoginStatus>) {
    let status = collect::public_status(&state).await;
    ([(axum::http::header::CACHE_CONTROL, "public, max-age=30")], Json(status.login()))
}

/// Admins (E61-S14): every instance, its version, uptime and memory, and each row's numbers.
async fn health_route(State(state): State<AppState>) -> Json<collect::Health> {
    Json(collect::health(&state).await)
}
