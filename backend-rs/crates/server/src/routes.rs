use axum::extract::State;
use axum::http::{StatusCode, Uri};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use db::PgPool;
use domain::problem::Problem;
use serde::Serialize;

use crate::ApiProblem;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    /// The release this runs (`APP_VERSION`, set by compose: `v1.2.0`, or `local` for a build from a checkout).
    pub version: String,
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(live))
        .route("/health/ready", get(ready))
        .route("/api/v2-probe", get(probe))
        .fallback(not_found)
        .with_state(state)
}

#[derive(Serialize)]
struct Health {
    status: &'static str,
}

/// Liveness: the process answers. Never touches the database.
async fn live() -> Json<Health> {
    Json(Health { status: "UP" })
}

/// Readiness: the database answers. Docker's health check (backend-rs/Dockerfile) asks this.
async fn ready(State(state): State<AppState>) -> impl IntoResponse {
    match db::ping(&state.pool).await {
        Ok(()) => (StatusCode::OK, Json(Health { status: "UP" })),
        Err(error) => {
            tracing::warn!(%error, "readiness: the database doesn't answer");
            (StatusCode::SERVICE_UNAVAILABLE, Json(Health { status: "DOWN" }))
        }
    }
}

#[derive(Serialize)]
struct Probe {
    service: &'static str,
    version: String,
}

/// The smoke route nginx sends to this service (E61-S01): proves the proxy → Rust path works in production.
async fn probe(State(state): State<AppState>) -> Json<Probe> {
    Json(Probe { service: "backend-rs", version: state.version })
}

async fn not_found(uri: Uri) -> ApiProblem {
    ApiProblem(Problem::new(404, "NOT_FOUND", "No such resource.").with_instance(uri.path()))
}
