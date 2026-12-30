use axum::extract::State;
use axum::http::{StatusCode, Uri};
use axum::middleware::from_fn_with_state;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use domain::problem::Problem;
use platform::AppState;

use crate::roles::{Role, Roles};
use platform::db::PgPool;
use platform::http::{Access, ApiProblem, ApiRoutes, Caller, Scope, edge};
use platform::outbox::{self, Target};
use serde::Serialize;

/// The `public` role's routes: reads that need no session and are the same for everyone (ARCHITECTURE.md §15).
/// nginx sends them to `public`, and to `api` when `public` doesn't answer.
pub fn public() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .public_get("/api/v2-probe", probe)
        .merge(ops::public_routes())
        .merge(ops::api_docs::routes()) // #1766 (U-328 B): the API's documentation, from the saved description
        .merge(moderation::public_routes())
        .merge(calendar::public_routes())
        .merge(discovery::public_routes())
        .merge(notify::public_routes())
        .merge(clubs::public_routes()) // #598 F4: the logged-out invite page and its preview head
}

/// The `api` role's routes: every API route this service serves, the public ones included (nginx's fallback).
/// nginx sends exactly these here (frontend/nginx/default.conf).
pub fn api() -> ApiRoutes<AppState> {
    public()
        .get("/api/v2-probe/caller", Scope::ProfileRead, probe_caller)
        .post("/api/v2-probe/events", Access::Admin, probe_events)
        .merge(social::routes())
        .merge(goals::routes())
        .merge(emoji::routes())
        .merge(moderation::routes())
        .merge(ops::routes())
        .merge(ops::report::routes()) // #598 F1: the operators' report
        .merge(admin::audit_log::routes()) // #598 F1: the audit log
        .merge(admin::needs_you::routes()) // #598 F1: Needs you
        .merge(calendar::routes())
        .merge(history::routes())
        .merge(media::routes())
        .merge(notify::routes())
        .merge(posts::routes())
        .merge(messages::routes())
        .merge(identity::routes()) // #597 A: finding people, profiles, pictures, Clubroom names
        .merge(clubs::profiles::routes()) // #597 A: the profile page (its clubs)
        .merge(admin::forty_two_logins::routes()) // #597 A: the 42-logins setting (admins)
        .merge(identity::security_http::routes()) // #597 B1: tokens, the second factor, sign-in methods
        .merge(identity::me::routes()) // #597 C2: GET /api/me (nginx sends it here with BACKEND_RS_WHOAMI=rust-login)
        .merge(identity::auth_http::routes()) // #597 C2: logging in (likewise)
        .merge(identity::email_http::routes()) // #1806 (C4): confirming an email address
        .merge(admin::setup::routes()) // #1806 (C4): the first admin's account step (audited)
        .merge(clubs::routes()) // #596 slices A, C and D, #598 F4: spaces and channels, roles and groups, ownership, invite links
        .merge(admin::routes()) // #596 slice C: campus groups (admins)
        .merge(admin::club_owners::routes()) // #596 slice D: owners (admins)
        .merge(support::routes())
        .merge(admin::users::routes()) // #597 B1a: people, for administrators
}

/// The routes this process serves for its roles: health always (every role has a health check), then `api`'s or
/// `public`'s routes, and the gateway's `/ws` when this process runs it (#598 F5, under the same edge layer: it reads
/// whoami's headers).
pub fn router(state: AppState, roles: &Roles, gateway: Option<&gateway::server::Gateway>) -> Router {
    let mut health = Router::new().route("/health", get(live)).route("/health/ready", get(ready));
    if roles.has(Role::Api) {
        // #597 C1: the sign-in check nginx asks (BACKEND_RS_WHOAMI=rust); outside /api and its edge: it answers
        // only nginx (the secret), never a visitor
        health = health.route("/internal/whoami", get(identity::whoami::answer));
    }
    let routes = if roles.has(Role::Api) {
        Some(api())
    } else if roles.has(Role::Public) {
        Some(public())
    } else {
        None
    };
    let health = match routes {
        Some(routes) => health.merge(
            routes
                .into_router()
                .method_not_allowed_fallback(method_not_allowed)
                .layer(from_fn_with_state(state.edge.clone(), edge::layer)),
        ),
        None => health,
    };
    let health = match gateway {
        Some(gateway) => health.merge(gateway.routes().layer(from_fn_with_state(state.edge.clone(), edge::layer))),
        None => health,
    };
    health.fallback(not_found).method_not_allowed_fallback(method_not_allowed).with_state(state)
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
        return ApiProblem::from(Problem::new(400, "PROBE_NONCE_INVALID", "Give a nonce of 1 to 64 characters."))
            .into_response();
    }
    match raise_probe(&state.pool, &probe).await {
        Ok(()) => (StatusCode::ACCEPTED, Json(probe)).into_response(),
        Err(error) => {
            tracing::error!(%error, "probe: couldn't write the outbox row");
            ApiProblem::from(Problem::new(500, "INTERNAL_ERROR", "Something went wrong on our side.")).into_response()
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
    ApiProblem::from(Problem::new(404, "NOT_FOUND", "This isn't available.").with_instance(uri.path()))
}

async fn method_not_allowed(uri: Uri) -> ApiProblem {
    ApiProblem::from(
        Problem::new(405, "METHOD_NOT_ALLOWED", "This resource doesn't take that method.").with_instance(uri.path()),
    )
}
