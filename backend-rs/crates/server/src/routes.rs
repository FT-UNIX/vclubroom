use axum::extract::State;
use axum::http::{StatusCode, Uri};
use axum::middleware::from_fn_with_state;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use domain::problem::Problem;
use platform::db::PgPool;
use platform::http::{Access, ApiProblem, ApiRoutes, Caller, Edge, Scope, edge};
use platform::outbox::{self, Target};
use serde::Serialize;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    /// The release this runs (`APP_VERSION`, set by compose: `v1.2.0`, or `local` for a build from a checkout).
    pub version: String,
    pub edge: Edge,
}

/// Every API route this service serves. nginx sends exactly these here (frontend/nginx/default.conf).
pub fn api() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .public_get("/api/v2-probe", probe)
        .get("/api/v2-probe/caller", Scope::ProfileRead, probe_caller)
        .post("/api/v2-probe/events", Access::Admin, probe_events)
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(live))
        .route("/health/ready", get(ready))
        .merge(
            api()
                .into_router()
                .method_not_allowed_fallback(method_not_allowed)
                .layer(from_fn_with_state(state.edge.clone(), edge::layer)),
        )
        .fallback(not_found)
        .method_not_allowed_fallback(method_not_allowed)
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
    match platform::db::ping(&state.pool).await {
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProbeCaller {
    kind: &'static str,
    user_id: Option<String>,
    admin: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    scopes: Option<Vec<&'static str>>,
}

/// The sign-in bridge's smoke route (E61-S02): who the Rust service thinks you are, as nginx and Java told it.
async fn probe_caller(caller: Caller) -> Json<ProbeCaller> {
    let user_id = caller.user().map(|u| u.to_string());
    Json(match caller {
        Caller::Session { admin, .. } => ProbeCaller { kind: "session", user_id, admin, scopes: None },
        Caller::Token { scopes, .. } => ProbeCaller {
            kind: "token",
            user_id,
            admin: false,
            scopes: Some(scopes.iter().map(Scope::as_str).collect()),
        },
        // The guard lets nobody else through.
        _ => ProbeCaller { kind: "other", user_id, admin: false, scopes: None },
    })
}

/// The outbox's smoke route (E61-S03): raises `probe.ping` for the Java backend, which pushes to `/topic/probe` and
/// answers with `probe.pong`, which this service pushes too. An administrator watching the topic sees both.
async fn probe_events(State(state): State<AppState>, Json(probe): Json<crate::events::Probe>) -> Response {
    if probe.nonce.is_empty() || probe.nonce.chars().count() > 64 {
        return ApiProblem(Problem::new(400, "PROBE_NONCE_INVALID", "Give a nonce of 1 to 64 characters."))
            .into_response();
    }
    match raise_probe(&state.pool, &probe).await {
        Ok(()) => (StatusCode::ACCEPTED, Json(probe)).into_response(),
        Err(error) => {
            tracing::error!(%error, "probe: couldn't write the outbox row");
            ApiProblem(Problem::new(500, "INTERNAL_ERROR", "Something went wrong on our side.")).into_response()
        }
    }
}

async fn raise_probe(pool: &PgPool, probe: &crate::events::Probe) -> Result<(), platform::db::DbError> {
    let mut tx = pool.begin().await?;
    let payload = serde_json::to_value(probe).unwrap_or_default();
    outbox::append(&mut tx, Target::Java, crate::events::PROBE_PING, &payload).await?;
    tx.commit().await
}

async fn not_found(uri: Uri) -> ApiProblem {
    ApiProblem(Problem::new(404, "NOT_FOUND", "No such resource.").with_instance(uri.path()))
}

async fn method_not_allowed(uri: Uri) -> ApiProblem {
    ApiProblem(
        Problem::new(405, "METHOD_NOT_ALLOWED", "This resource doesn't take that method.").with_instance(uri.path()),
    )
}
