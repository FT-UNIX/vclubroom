//! The HTTP edge every area shares (ARCHITECTURE.md §7): who is calling, CSRF, scopes, rate limits and the errors
//! they give, decided once here so no handler repeats them.
//!
//! A request goes through [`edge::layer`] (trust nginx's headers or not, token CORS, CSRF), then the route's guard
//! from [`ApiRoutes`] (a bad token, rate limits, then the route's [`Access`]), then the handler, which takes a
//! [`Caller`] if it needs one.

pub mod caller;
pub mod csrf;
pub mod edge;
pub mod extract;
pub mod problem;
pub mod routes;
pub mod scope;

pub use caller::{Caller, Me, MeChangingPassword, RecentProof, ThisSession};
pub use edge::{Edge, ProxySecret, RequestContext, SessionFacts};
pub use extract::{Body, Params, PathParam, bad_parameter};
pub use problem::{ApiProblem, EdgeError};
pub use routes::{Access, ApiRoutes, ExtraLimit, RouteInfo, Rule};
pub use scope::{Scope, Scopes};
