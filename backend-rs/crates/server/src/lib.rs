//! The Rust backend's HTTP service. nginx routes the paths of each area ported from the Java backend here
//! (frontend/nginx/default.conf, `upstream backend_rs`); everything else still goes to Java.

pub mod events;
pub mod healthcheck;
pub mod live;
pub mod roles;
mod routes;
pub mod setup;

pub use platform::AppState;
pub use routes::{api, public, router};
