//! Virtual Clubroom's domain: the types, validation rules and text rules (Markdown, mentions, emoji tokens) that the
//! backend and the native apps' Rust core both need to agree on.
//!
//! Rules for this crate (backend-rs/ARCHITECTURE.md §1):
//! - no I/O, no async runtime, no database, no HTTP framework: those live in the other crates;
//! - it builds for the apps' targets and wasm32 (CI checks wasm32 without default features);
//! - `serde` is an optional (default) feature.
//!
//! Areas move in here as they are ported from the Java backend (E61-S05 onwards).
pub mod counts;
pub mod emoji;
pub mod ids;
pub mod problem;
pub mod text;
