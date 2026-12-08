use std::net::{Ipv4Addr, SocketAddr};
use std::process::ExitCode;
use std::time::Duration;

use server::{AppState, router};
use tracing_subscriber::EnvFilter;

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// The port to listen on (`PORT`, default 8080); the health check uses the same one.
fn port() -> Result<u16, String> {
    match std::env::var("PORT") {
        Err(_) => Ok(8080),
        Ok(p) => p.parse().map_err(|_| format!("PORT is not a port number: {p:?}")),
    }
}

fn main() -> ExitCode {
    match std::env::args().nth(1).as_deref() {
        None => serve(),
        Some("healthcheck") => {
            let Ok(port) = port() else {
                return ExitCode::FAILURE;
            };
            let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
            if server::healthcheck::probe(addr, "/health/ready", Duration::from_secs(2)) {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        Some(other) => {
            eprintln!("unknown command {other:?}: run without arguments to serve, or `healthcheck`");
            ExitCode::from(2)
        }
    }
}

fn serve() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .with_ansi(false)
        .init();
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(rt) => rt,
        Err(error) => {
            tracing::error!(%error, "couldn't start the runtime");
            return ExitCode::FAILURE;
        }
    };
    match runtime.block_on(run()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!("{error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), String> {
    let port = port()?;
    let var = |k: &str| std::env::var(k).ok();
    let db = platform::db::DbConfig::from_vars(var).map_err(|e| e.to_string())?;
    let redis = platform::kv::RedisConfig::from_vars(var).map_err(|e| e.to_string())?;
    let secret = platform::http::ProxySecret::from_vars(var).map_err(|e| e.to_string())?;
    let redis = platform::kv::connect_lazy(&redis, Duration::from_millis(500))
        .map_err(|e| format!("bad Redis settings: {e}"))?;
    let state = AppState {
        pool: platform::db::connect_lazy(&db),
        version: std::env::var("APP_VERSION").unwrap_or_else(|_| "local".to_owned()),
        edge: platform::http::Edge {
            secret,
            limiter: platform::rate_limit::RateLimiter::new(
                redis,
                platform::rate_limit::Limits::from_vars(var).map_err(|e| e.to_string())?,
            ),
        },
    };
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::UNSPECIFIED, port))
        .await
        .map_err(|e| format!("couldn't listen on port {port}: {e}"))?;
    tracing::info!(port, version = %state.version, "backend-rs listening");
    let pool = state.pool.clone();
    // The peer's address is the visitor's only for requests that didn't come through nginx (edge.rs).
    axum::serve(listener, router(state).into_make_service_with_connect_info::<std::net::SocketAddr>())
        .with_graceful_shutdown(shutdown())
        .await
        .map_err(|e| format!("server error: {e}"))?;
    pool.close().await;
    tracing::info!("stopped");
    Ok(())
}

/// Docker stops a container with SIGTERM; Ctrl-C for a local run.
async fn shutdown() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! { () = ctrl_c => {}, () = term => {} }
}
