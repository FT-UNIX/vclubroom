//! The Rust backend's HTTP service. nginx routes the paths of each area ported from the Java backend here
//! (frontend/nginx/default.conf, `upstream backend_rs`); everything else still goes to Java.

pub mod healthcheck;
mod problem;
mod routes;

pub use problem::ApiProblem;
pub use routes::{AppState, router};
