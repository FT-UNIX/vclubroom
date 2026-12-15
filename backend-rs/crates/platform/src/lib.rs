//! What every area of the Rust backend shares (ARCHITECTURE.md §2): settings, PostgreSQL, Redis, rate limits and the
//! HTTP edge. Areas depend on it; it depends on no area.

pub mod activity;
pub mod address;
pub mod config;
pub mod db;
pub mod egress;
pub mod forgejo;
pub mod heartbeat;
pub mod http;
pub mod instant;
pub mod kv;
pub mod mail;
pub mod objects;
pub mod outbox;
pub mod rate_limit;
pub mod realtime;
pub mod state;
pub mod storage;
#[cfg(any(test, feature = "testing"))]
pub mod testing;
pub mod tls;

pub use state::AppState;
