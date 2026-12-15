//! Help & feedback requests (E17, E37-S06; #598 F2): the reporter's own tickets, "I can't log in" from the sign-in
//! page, the worker's sync with the tracker (Forgejo), and what the reporter is told. Java's `support` module, on the
//! same tables (`support.*`), next to Java's sync while both run.
//!
//! - [`tickets`]: `/api/support/tickets/**`, a person's own tickets (tokens with `support:read`/`support:write`);
//! - [`cant_log_in`]: `POST /api/public/support/cant-log-in`, no session;
//! - [`sync`] and [`tracker`]: the worker's task;
//! - [`notices`]: HR-8's words, asked in the change's transaction;
//! - [`issue_text`]: what the tracker's issue and comments say.

pub mod cant_log_in;
pub mod issue_text;
pub mod model;
pub mod notices;
pub mod sync;
pub mod tickets;
pub mod tracker;

use platform::AppState;
use platform::http::{Access, ApiRoutes, Scope};

pub use cant_log_in::configure;

/// The api role's: Java's `/api/support/**` (`ApiScopes`: `support:read` for GET, `support:write` otherwise) and
/// the public "Can't log in" form, rate-limited by address at the edge.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .post("/api/support/tickets", Access::Scope(Scope::SupportWrite), tickets::post_ticket)
        .get("/api/support/tickets", Access::Scope(Scope::SupportRead), tickets::get_mine)
        .get("/api/support/tickets/{number}", Access::Scope(Scope::SupportRead), tickets::get_one)
        .post("/api/support/tickets/{number}/messages", Access::Scope(Scope::SupportWrite), tickets::post_reply)
        .post("/api/public/support/cant-log-in", Access::Public, cant_log_in::post)
}
