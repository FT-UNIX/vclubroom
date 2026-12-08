//! The service's routes, without a database: the pool points at a closed port.

use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use server::{AppState, router};
use tower::ServiceExt;

fn app() -> axum::Router {
    let config = db::DbConfig::from_vars(|k| match k {
        "DB_PASSWORD" => Some("unused".into()),
        "DB_HOST" => Some("127.0.0.1".into()),
        "DB_PORT" => Some("1".into()),
        _ => None,
    })
    .unwrap();
    router(AppState { pool: db::connect_lazy(&config), version: "v9.9.9".into() })
}

async fn get(path: &str) -> (StatusCode, Option<String>, serde_json::Value) {
    let response = app().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
    let status = response.status();
    let content_type = response.headers().get("content-type").map(|v| v.to_str().unwrap().to_owned());
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, content_type, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn health_answers_without_the_database() {
    let (status, _, body) = get("/health").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, serde_json::json!({ "status": "UP" }));
}

#[tokio::test]
async fn readiness_reports_a_missing_database() {
    let (status, _, body) = get("/health/ready").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body, serde_json::json!({ "status": "DOWN" }));
}

#[tokio::test]
async fn the_probe_names_the_service_and_its_version() {
    let (status, _, body) = get("/api/v2-probe").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, serde_json::json!({ "service": "backend-rs", "version": "v9.9.9" }));
}

#[tokio::test]
async fn unknown_paths_get_a_problem_like_the_java_backend() {
    let (status, content_type, body) = get("/api/nope").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(content_type.as_deref(), Some("application/problem+json"));
    assert_eq!(
        body,
        serde_json::json!({
            "type": "about:blank", "title": "Not Found", "status": 404,
            "detail": "No such resource.", "instance": "/api/nope", "code": "NOT_FOUND"
        })
    );
}

#[tokio::test]
async fn the_healthcheck_command_follows_readiness() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app()).await });
    let probe = |path: &'static str| {
        tokio::task::spawn_blocking(move || server::healthcheck::probe(addr, path, Duration::from_secs(2)))
    };
    assert!(probe("/health").await.unwrap(), "200 → healthy");
    assert!(!probe("/health/ready").await.unwrap(), "503 → unhealthy");
    let closed = std::net::SocketAddr::from(([127, 0, 0, 1], 1));
    assert!(!server::healthcheck::probe(closed, "/health", Duration::from_millis(200)));
}
