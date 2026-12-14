//! Routes that can't forget their access rule (ARCHITECTURE.md §7). Areas build [`ApiRoutes`], whose only ways to
//! add a route take a [`Rule`]; each route gets a guard that applies it before the handler runs.

use axum::Router;
use axum::extract::Request;
use axum::handler::Handler;
use axum::http::Method;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{MethodRouter, delete, get, patch, post, put};

use super::caller::Caller;
use super::csrf;
use super::edge::RequestContext;
use super::problem::{EdgeError, rate_limit_headers};
use super::scope::Scope;
use crate::rate_limit::Bucket;

/// Who may call a route.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    /// Anyone, and the answer doesn't depend on who (nginx doesn't ask Java for these, so they work while Java is
    /// down, and caches their GETs for a few seconds). Under `/api/public/` each address has a rate limit sized for
    /// a campus NAT (`Limits::public`).
    Public,
    /// A signed-in session, or a token with this scope.
    Scope(Scope),
    /// A signed-in session only: never a token (Java's `NOT_FOR_TOKENS`: passwords, tokens, the second factor…).
    SessionOnly,
    /// An administrator's session (never a token), with their second factor set up.
    Admin,
    /// As `Scope`, and also someone still on a temporary password (#597 C2: Java's `PasswordChangeFilter.allowed`:
    /// GET /api/me, and the two routes that choose the new password).
    ScopeWhileChangingPassword(Scope),
    /// As `SessionOnly`, and also someone still on a temporary password (#597 C2: the two routes that choose the new
    /// password are the gate's exits).
    SessionWhileChangingPassword,
}

/// A stricter rate limit a route takes from on top of the usual ones.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtraLimit {
    /// Sending a chat message (a session's POST).
    ChatMessages,
    /// Filing a report (a session's POST).
    Reports,
    /// "Forgot password?" and support requests without signing in (a public route, per address).
    PasswordResets,
}

/// A route's access, and any extra rate limit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rule {
    pub access: Access,
    pub extra: Option<ExtraLimit>,
}

impl From<Access> for Rule {
    fn from(access: Access) -> Self {
        Self { access, extra: None }
    }
}

impl From<Scope> for Rule {
    fn from(scope: Scope) -> Self {
        Access::Scope(scope).into()
    }
}

impl Access {
    #[must_use]
    pub fn limited(self, extra: ExtraLimit) -> Rule {
        Rule { access: self, extra: Some(extra) }
    }
}

impl Scope {
    #[must_use]
    pub fn limited(self, extra: ExtraLimit) -> Rule {
        Access::Scope(self).limited(extra)
    }
}

/// One registered route, for the route inventory and the tests that compare it with the `OpenAPI` document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RouteInfo {
    pub method: Method,
    pub path: &'static str,
    pub rule: Rule,
}

/// An area's routes. `S` is the router's state.
#[must_use]
pub struct ApiRoutes<S = ()> {
    router: Router<S>,
    routes: Vec<RouteInfo>,
}

impl<S: Clone + Send + Sync + 'static> Default for ApiRoutes<S> {
    fn default() -> Self {
        Self::new()
    }
}

macro_rules! method {
    ($(#[$doc:meta])* $name:ident, $method:ident, $wrap:ident) => {
        $(#[$doc])*
        pub fn $name<H, T>(self, path: &'static str, rule: impl Into<Rule>, handler: H) -> Self
        where
            H: Handler<T, S>,
            T: 'static,
        {
            self.add(Method::$method, path, rule.into(), $wrap(handler))
        }
    };
}

impl<S: Clone + Send + Sync + 'static> ApiRoutes<S> {
    pub fn new() -> Self {
        Self { router: Router::new(), routes: Vec::new() }
    }

    method!(get, GET, get);
    method!(post, POST, post);
    method!(put, PUT, put);
    method!(patch, PATCH, patch);
    method!(delete, DELETE, delete);

    /// A public GET: says so by name.
    pub fn public_get<H, T>(self, path: &'static str, handler: H) -> Self
    where
        H: Handler<T, S>,
        T: 'static,
    {
        self.add(Method::GET, path, Access::Public.into(), get(handler))
    }

    /// A public GET for a file outside `/api/` whose name ends in an extension, such as a calendar feed: axum matches
    /// whole segments only, so it's registered at `path` (`/ical/feeds/{file}`, the handler checks the extension),
    /// and recorded for the route inventory at `java_path`, Java's (`/ical/feeds/{token}.ics`).
    ///
    /// # Panics
    /// For a path under `/api/`, or a Java path in another directory: a mistake in the area's routes.
    pub fn public_file<H, T>(mut self, path: &'static str, java_path: &'static str, handler: H) -> Self
    where
        H: Handler<T, S>,
        T: 'static,
    {
        assert!(!path.starts_with("/api/"), "GET {path}: API routes take public_get");
        assert!(
            java_path.rsplit_once('/').map(|(dir, _)| dir) == path.rsplit_once('/').map(|(dir, _)| dir),
            "GET {path}: {java_path} is another directory"
        );
        let rule = Rule::from(Access::Public);
        let guard = Guard { rule, per_address: false, sign_in: false };
        let route =
            get(handler).layer(middleware::from_fn(move |request: Request, next: Next| guard.run(request, next)));
        self.router = self.router.route(path, route);
        self.routes.push(RouteInfo { method: Method::GET, path: java_path, rule });
        self
    }

    pub fn merge(mut self, other: Self) -> Self {
        self.router = self.router.merge(other.router);
        self.routes.extend(other.routes);
        self
    }

    #[must_use]
    pub fn routes(&self) -> &[RouteInfo] {
        &self.routes
    }

    /// The router, for `server` to merge. It needs [`super::edge::layer`] around it.
    pub fn into_router(self) -> Router<S> {
        self.router
    }

    /// Rules that can't be right panic here, when the router is built: at start-up, and in every test that builds it.
    fn add(mut self, method: Method, path: &'static str, rule: Rule, route: MethodRouter<S>) -> Self {
        assert!(path.starts_with("/api/"), "{method} {path}: API routes live under /api/");
        match (rule.access, rule.extra) {
            (Access::Public, Some(ExtraLimit::ChatMessages | ExtraLimit::Reports)) => {
                panic!("{method} {path}: chat and report limits are per person, and a public route has no person")
            }
            (Access::Scope(_) | Access::SessionOnly | Access::Admin, Some(ExtraLimit::PasswordResets)) => {
                panic!("{method} {path}: the password-reset limit is for public routes")
            }
            (_, Some(_)) if method != Method::POST => panic!("{method} {path}: extra limits are for POSTs"),
            _ => {}
        }
        let guard = Guard {
            rule,
            per_address: rule.access == Access::Public && path.starts_with("/api/public/"),
            sign_in: path.starts_with("/api/auth/"),
        };
        let route = route.layer(middleware::from_fn(move |request: Request, next: Next| guard.run(request, next)));
        self.router = self.router.route(path, route);
        self.routes.push(RouteInfo { method, path, rule });
        self
    }
}

/// One route's checks, in Java's order: a bad token, rate limits, then who may call. (CSRF came before, in the edge.)
#[derive(Debug, Clone, Copy)]
struct Guard {
    rule: Rule,
    /// A public route under /api/public/: the per-address limit.
    per_address: bool,
    /// Under /api/auth/: signing in and out, which a session's writes limit doesn't count (as in Java).
    sign_in: bool,
}

impl Guard {
    async fn run(self, request: Request, next: Next) -> Response {
        let Some(context) = request.extensions().get::<RequestContext>().cloned() else {
            return EdgeError::BridgeBroken(super::caller::BridgeFault("context")).into_response();
        };
        let change = csrf::is_change(request.method());
        // A public route's answer never depends on the caller, so it doesn't look at it (nginx didn't ask Java).
        let caller = match (&context.caller, self.rule.access) {
            (_, Access::Public) => None,
            (Ok(caller), _) => Some(caller),
            (Err(fault), _) => return EdgeError::BridgeBroken(*fault).into_response(),
        };
        if caller == Some(&Caller::InvalidToken) {
            return EdgeError::TokenInvalid.into_response();
        }
        let buckets = self.buckets(caller, &context, change);
        let decision = context.limiter.take(&buckets).await;
        if !decision.allowed {
            return EdgeError::RateLimited(decision).into_response();
        }
        let mut response = match caller.map(|c| self.rule.access.allows(c)) {
            Some(Err(refused)) => refused.into_response(),
            None | Some(Ok(())) => next.run(request).await,
        };
        rate_limit_headers(response.headers_mut(), &decision);
        // #1188 (R5C-9, SD-3): an answer about someone stays out of every cache, a shared computer's included, unless
        // its handler chose otherwise (an image that's the same for everyone).
        if self.rule.access != Access::Public {
            response
                .headers_mut()
                .entry(axum::http::header::CACHE_CONTROL)
                .or_insert(axum::http::HeaderValue::from_static("no-store"));
        }
        response
    }

    /// The buckets this request takes from (Java's `RateLimitFilter`).
    fn buckets(self, caller: Option<&Caller>, context: &RequestContext, change: bool) -> Vec<Bucket> {
        let limits = &context.limiter.limits;
        let bucket = |key: String, limit| Bucket { key, limit };
        let extra = |wanted: ExtraLimit| self.rule.extra == Some(wanted);
        match caller {
            None if self.per_address && !context.client_ip.is_loopback() => {
                let ip = context.client_ip;
                let mut b = vec![bucket(format!("public-ip:{ip}"), limits.public)];
                if extra(ExtraLimit::PasswordResets) {
                    b.push(bucket(format!("password-resets:{ip}"), limits.password_resets));
                }
                b
            }
            Some(Caller::Token { user, token, .. }) => {
                let mut b =
                    vec![bucket(format!("token:{token}"), limits.token), bucket(format!("user:{user}"), limits.user)];
                if change {
                    b.push(bucket(format!("token-writes:{token}"), limits.token_writes));
                }
                b
            }
            Some(Caller::Session { user, .. }) if change && !self.sign_in => {
                let mut b = vec![bucket(format!("session-writes:{user}"), limits.session_writes)];
                if extra(ExtraLimit::ChatMessages) {
                    b.push(bucket(format!("chat-messages:{user}"), limits.chat_messages));
                }
                if extra(ExtraLimit::Reports) {
                    b.push(bucket(format!("reports:{user}"), limits.reports));
                }
                b
            }
            _ => Vec::new(),
        }
    }
}

impl Access {
    /// Whether this caller may use a route with this access. A bad token never gets here (the guard refuses it
    /// first), and public routes don't ask.
    pub fn allows(self, caller: &Caller) -> Result<(), EdgeError> {
        match (self, caller) {
            (Access::Public, _)
            | (
                Access::ScopeWhileChangingPassword(_) | Access::SessionWhileChangingPassword,
                Caller::PasswordChangeRequired { .. },
            )
            | (
                Access::Scope(_)
                | Access::ScopeWhileChangingPassword(_)
                | Access::SessionOnly
                | Access::SessionWhileChangingPassword,
                Caller::Session { .. },
            )
            | (Access::Admin, Caller::Session { admin: true, .. }) => Ok(()),
            (_, Caller::Anonymous) => Err(EdgeError::Unauthenticated),
            (_, Caller::SecondFactorPending { .. }) => Err(EdgeError::SecondFactorPending),
            (_, Caller::PasswordChangeRequired { .. }) => Err(EdgeError::PasswordChangeRequired),
            (_, Caller::InvalidToken) => Err(EdgeError::TokenInvalid),
            (_, Caller::EndedByUpdate) => Err(EdgeError::SessionEndedByUpdate),
            (Access::Scope(scope) | Access::ScopeWhileChangingPassword(scope), Caller::Token { scopes, .. }) => {
                if scopes.contains(scope) {
                    Ok(())
                } else {
                    Err(EdgeError::InsufficientScope(scope))
                }
            }
            (Access::SessionOnly | Access::SessionWhileChangingPassword | Access::Admin, Caller::Token { .. }) => {
                Err(EdgeError::TokenNotAllowed)
            }
            (Access::Admin, Caller::Session { admin_held_back: true, .. }) => Err(EdgeError::AdminHeldBack),
            (Access::Admin, Caller::Session { .. }) => Err(EdgeError::Forbidden),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::Scopes;

    fn session(admin: bool, held_back: bool) -> Caller {
        Caller::Session {
            user: "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa".parse().unwrap(),
            admin,
            admin_held_back: held_back,
        }
    }

    fn token(scopes: &str) -> Caller {
        Caller::Token {
            user: "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa".parse().unwrap(),
            token: "0b5b8c1e-3f2a-4d7e-9c1b-6a2d4e8f0c11".parse().unwrap(), // gitleaks:allow (a test token id)
            scopes: Scopes::parse_list(scopes),
        }
    }

    #[test]
    fn who_may_call_what() {
        use EdgeError as E;
        let pending = Caller::SecondFactorPending { user: "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa".parse().unwrap() };
        let scoped = Access::Scope(Scope::ClubsWrite);
        let changing = Caller::PasswordChangeRequired { user: "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa".parse().unwrap() };
        let cases: [(Access, Caller, Result<(), E>); 20] = [
            (scoped, Caller::Anonymous, Err(E::Unauthenticated)),
            (scoped, pending.clone(), Err(E::SecondFactorPending)),
            (scoped, session(false, false), Ok(())),
            (scoped, token("clubs:write"), Ok(())),
            (scoped, token("clubs:read profile:write"), Err(E::InsufficientScope(Scope::ClubsWrite))),
            (Access::SessionOnly, session(false, false), Ok(())),
            (Access::SessionOnly, token("clubs:write"), Err(E::TokenNotAllowed)),
            (Access::SessionOnly, Caller::Anonymous, Err(E::Unauthenticated)),
            (Access::Admin, session(true, false), Ok(())),
            (Access::Admin, session(false, true), Err(E::AdminHeldBack)),
            (Access::Admin, session(false, false), Err(E::Forbidden)),
            (Access::Admin, token("clubs:write"), Err(E::TokenNotAllowed)),
            (Access::Admin, pending, Err(E::SecondFactorPending)),
            (Access::Public, Caller::Anonymous, Ok(())),
            (Access::Public, Caller::InvalidToken, Ok(())),
            (Access::Public, Caller::EndedByUpdate, Ok(())),
            (Access::SessionOnly, Caller::EndedByUpdate, Err(E::SessionEndedByUpdate)),
            (scoped, changing.clone(), Err(E::PasswordChangeRequired)),
            (Access::SessionOnly, changing.clone(), Err(E::PasswordChangeRequired)),
            (Access::Public, changing, Ok(())),
        ];
        for (access, caller, expected) in cases {
            assert_eq!(access.allows(&caller), expected, "{access:?} for {caller:?}");
        }
    }

    fn context(ip: &str) -> RequestContext {
        RequestContext {
            caller: Ok(Caller::Anonymous),
            client_ip: ip.parse().unwrap(),
            bearer: false,
            limiter: crate::rate_limit::RateLimiter::off(),
            last_proof: None,
            session: crate::http::edge::SessionFacts::default(),
        }
    }

    #[test]
    fn public_routes_count_per_address_in_their_own_campus_sized_bucket() {
        let limits = crate::rate_limit::Limits::default();
        let guard = |path: &str, extra| Guard {
            rule: Rule { access: Access::Public, extra },
            per_address: path.starts_with("/api/public/"),
            sign_in: false,
        };
        let keys = |g: Guard, ip: &str| -> Vec<(String, crate::rate_limit::Limit)> {
            g.buckets(None, &context(ip), false).into_iter().map(|b| (b.key, b.limit)).collect()
        };
        assert_eq!(
            keys(guard("/api/public/clubs", None), "203.0.113.9"),
            [("public-ip:203.0.113.9".into(), limits.public)]
        );
        assert_eq!(
            keys(guard("/api/public/password-reset", Some(ExtraLimit::PasswordResets)), "203.0.113.9"),
            [
                ("public-ip:203.0.113.9".into(), limits.public),
                ("password-resets:203.0.113.9".into(), limits.password_resets)
            ]
        );
        assert!(
            keys(guard("/api/v2-probe", None), "203.0.113.9").is_empty(),
            "outside /api/public/: no limit, as in Java"
        );
        assert!(keys(guard("/api/public/clubs", None), "127.0.0.1").is_empty(), "this machine: none, as in Java");
    }

    #[test]
    #[should_panic(expected = "a public route has no person")]
    fn a_public_route_cannot_take_a_persons_limit() {
        let _ = ApiRoutes::<()>::new().post("/api/public/x", Access::Public.limited(ExtraLimit::Reports), || async {});
    }

    #[test]
    #[should_panic(expected = "under /api/")]
    fn api_routes_are_under_api() {
        let _ = ApiRoutes::<()>::new().public_get("/health", || async {});
    }

    #[test]
    fn the_inventory_lists_every_route() {
        let routes = ApiRoutes::<()>::new()
            .public_get("/api/public/a", || async {})
            .post("/api/reports", Scope::ClubsWrite.limited(ExtraLimit::Reports), || async {})
            .merge(ApiRoutes::new().delete("/api/admin/b", Access::Admin, || async {}));
        let listed: Vec<_> = routes.routes().iter().map(|r| (r.method.as_str(), r.path)).collect();
        assert_eq!(listed, [("GET", "/api/public/a"), ("POST", "/api/reports"), ("DELETE", "/api/admin/b")]);
    }
}
