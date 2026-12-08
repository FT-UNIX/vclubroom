//! Virtual Clubroom's domain: the types, validation rules and text rules (Markdown, mentions, emoji tokens) that the
//! backend and the native apps' Rust core both need to agree on.
//!
//! Rules for this crate:
//! - no I/O, no async runtime, no database, no HTTP framework: those live in `db` and `server`;
//! - `no_std` with `alloc`, so it builds for wasm32 and the mobile targets;
//! - `serde` is an optional (default) feature.
//!
//! Areas move in here as they are ported from the Java backend (E61-S05 onwards).
#![cfg_attr(not(test), no_std)]

extern crate alloc;

pub mod problem;
