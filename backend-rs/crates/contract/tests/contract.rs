//! The contract scenarios (E61-S04). They need a running stack: see the crate's documentation.
//!
//! Each area's scenarios are written before the area moves to Rust, pass against Java first, and must keep passing
//! in both CI runs (Java only, and routed) when it moves.

#[path = "scenarios/admin.rs"]
mod admin;
#[path = "scenarios/calendar.rs"]
mod calendar;
#[path = "scenarios/carried.rs"]
mod carried;
#[path = "scenarios/chat.rs"]
mod chat;
#[path = "scenarios/community.rs"]
mod community;
#[path = "scenarios/conversations.rs"]
mod conversations;
#[path = "scenarios/discovery.rs"]
mod discovery;
#[path = "scenarios/edge.rs"]
mod edge;
#[path = "scenarios/emoji.rs"]
mod emoji;
#[path = "scenarios/forum.rs"]
mod forum;
#[path = "scenarios/goals.rs"]
mod goals;
#[path = "scenarios/joining.rs"]
mod joining;
#[path = "scenarios/leaving.rs"]
mod leaving;
#[path = "scenarios/links.rs"]
mod links;
#[path = "scenarios/media.rs"]
mod media;
#[path = "scenarios/moderation.rs"]
mod moderation;
#[path = "scenarios/notify.rs"]
mod notify;
#[path = "scenarios/oidc.rs"]
mod oidc;
#[path = "scenarios/ops.rs"]
mod ops;
#[path = "scenarios/outbox.rs"]
mod outbox;
#[path = "scenarios/people.rs"]
mod people;
#[path = "scenarios/presence.rs"]
mod presence;
#[path = "scenarios/probes.rs"]
mod probes;
#[path = "scenarios/realtime.rs"]
mod realtime;
#[path = "scenarios/reports.rs"]
mod reports;
#[path = "scenarios/sign_in.rs"]
mod sign_in;
#[path = "scenarios/support.rs"]
mod support;
