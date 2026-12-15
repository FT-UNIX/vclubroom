//! The first thing every API request meets: whether to trust nginx's `X-Vc-*` headers, the visitor's address, CORS
//! for token requests, and CSRF. Like Java's filters, it runs before routing picks a method, so a change without its
//! CSRF token is refused even where the method doesn't exist, and preflights are answered for every route.
//!
//! nginx proves a request came through it with a secret header only it and this service know
//! (`BACKEND_RS_PROXY_SECRET`, which deploy/deploy.sh generates). Without it, the `X-Vc-*` headers are ignored and
//! the caller is anonymous: anything else on the compose network (Forgejo, cloudflared) can reach this port, but it
//! can't claim to be someone.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;

use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use subtle::ConstantTimeEq;

use super::caller::{BridgeFault, Caller};
use super::csrf;
use super::problem::EdgeError;
use crate::config::ConfigError;
use crate::rate_limit::RateLimiter;

/// The header nginx proves itself with.
pub const SECRET_HEADER: &str = "x-vc-proxy-secret";

/// The proxy's secret. Never printed.
#[derive(Clone)]
pub struct ProxySecret(Arc<[u8]>);

impl ProxySecret {
    /// Shorter than this is a placeholder, not a secret.
    pub const MIN_LEN: usize = 16;

    pub fn new(secret: &str) -> Result<Self, ConfigError> {
        if secret.len() < Self::MIN_LEN {
            return Err(ConfigError::Missing("BACKEND_RS_PROXY_SECRET (at least 16 characters)"));
        }
        Ok(Self(Arc::from(secret.as_bytes())))
    }

    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        Self::new(&var("BACKEND_RS_PROXY_SECRET").ok_or(ConfigError::Missing("BACKEND_RS_PROXY_SECRET"))?)
    }

    fn matches(&self, sent: &[u8]) -> bool {
        bool::from(self.0.ct_eq(sent))
    }

    /// Whether a request carries the secret: it came through nginx (#597 C1: the sign-in check answers only then).
    #[must_use]
    pub fn proves(&self, headers: &HeaderMap) -> bool {
        headers.get(SECRET_HEADER).is_some_and(|sent| self.matches(sent.as_bytes()))
    }
}

impl std::fmt::Debug for ProxySecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ProxySecret(<redacted>)")
    }
}

/// What [`layer`] needs: the secret, and the rate limiter it hands on to the routes' guards.
#[derive(Clone, Debug)]
pub struct Edge {
    pub secret: ProxySecret,
    pub limiter: RateLimiter,
}

/// What the edge found out about a request, for the route's guard and the [`Caller`] extractor.
#[derive(Clone, Debug)]
pub struct RequestContext {
    pub caller: Result<Caller, BridgeFault>,
    /// The visitor's address: nginx's `X-Forwarded-For` when trusted, else the peer's.
    pub client_ip: IpAddr,
    /// The credential is an `Authorization: Bearer` header: exempt from CSRF, and CORS applies.
    pub bearer: bool,
    pub limiter: RateLimiter,
    /// #1188 (SD-2): when this session last proved it's its person (signed in, or confirmed it), from Java's
    /// `X-Vc-Last-Proof` (epoch seconds); `None` for anything else.
    pub last_proof: Option<time::OffsetDateTime>,
    /// #597 B1: this session's sign-in alone, how it was made and its id, from Java's `X-Vc-Auth-Time`, `X-Vc-Amr`
    /// and `X-Vc-Session-Id`; empty for anything but a trusted session.
    pub session: SessionFacts,
}

/// What Java's whoami tells of a signed-in session (#597 B1), for [`super::caller::ThisSession`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SessionFacts {
    /// When it signed in (a confirmation isn't one: that's `last_proof`).
    pub auth_time: Option<time::OffsetDateTime>,
    /// Java's AMR: `pwd` (a password or a sign-in link) or `ext` (Login with 42), then ` otp` after a second factor.
    pub amr: String,
    /// The Spring Session id, which a revocation keeps.
    pub id: Option<String>,
}

impl SessionFacts {
    /// Whether this session signed in with 42 (Java's `fortyTwoAt`: the AMR starts with `ext`).
    #[must_use]
    pub fn with_forty_two(&self) -> bool {
        self.amr.starts_with("ext")
    }

    fn from_trusted(headers: &axum::http::HeaderMap) -> Self {
        let text =
            |name: &str| headers.get(name).and_then(|v| v.to_str().ok()).map(str::trim).filter(|v| !v.is_empty());
        Self {
            auth_time: text("x-vc-auth-time")
                .and_then(|v| v.parse::<i64>().ok())
                .and_then(|s| time::OffsetDateTime::from_unix_timestamp(s).ok()),
            amr: text("x-vc-amr").unwrap_or_default().to_owned(),
            id: text("x-vc-session-id").map(str::to_owned),
        }
    }
}

/// The middleware: `router.layer(axum::middleware::from_fn_with_state(edge, platform::http::edge::layer))`, after
/// the router's `method_not_allowed_fallback`, so that the layer covers it too.
pub async fn layer(State(edge): State<Edge>, mut request: Request, next: Next) -> Response {
    let headers = request.headers();
    let peer = request.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip());
    let trusted = headers.get(SECRET_HEADER).is_some_and(|v| edge.secret.matches(v.as_bytes()));
    let last_proof = if trusted {
        headers
            .get("x-vc-last-proof")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<i64>().ok())
            .and_then(|s| time::OffsetDateTime::from_unix_timestamp(s).ok())
    } else {
        None
    };
    let session = if trusted { SessionFacts::from_trusted(headers) } else { SessionFacts::default() };
    let (caller, client_ip) = if trusted {
        (Caller::from_trusted_headers(headers), forwarded_for(headers).or(peer))
    } else {
        if headers.keys().any(|k| k.as_str().starts_with("x-vc-")) {
            tracing::warn!(?peer, "ignoring X-Vc-* headers that came without the proxy's secret");
        }
        (Ok(Caller::Anonymous), peer)
    };
    let bearer = csrf::has_bearer(headers);
    if let Some(answer) = token_preflight(request.method(), headers, request.uri().path()) {
        return answer;
    }
    if csrf::is_change(request.method()) && !bearer && !csrf::token_matches(headers) {
        return EdgeError::CsrfFailed.into_response();
    }
    let origin = headers.get(header::ORIGIN).cloned();

    // Handlers never see the bridge's headers, the secret above all.
    let names: Vec<_> = headers.keys().filter(|k| k.as_str().starts_with("x-vc-")).cloned().collect();
    for name in names {
        request.headers_mut().remove(name);
    }
    request.extensions_mut().insert(RequestContext {
        caller,
        client_ip: client_ip.unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED)),
        bearer,
        limiter: edge.limiter,
        last_proof,
        session,
    });
    let mut response = next.run(request).await;
    if bearer && let Some(origin) = origin {
        let h = response.headers_mut();
        h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        h.insert(header::ACCESS_CONTROL_EXPOSE_HEADERS, HeaderValue::from_static(EXPOSED));
        h.append(header::VARY, HeaderValue::from_static("Origin"));
    }
    response
}

/// nginx sets it to the visitor's address alone (frontend/nginx/default.conf), never an appended chain.
fn forwarded_for(headers: &HeaderMap) -> Option<IpAddr> {
    headers.get("x-forwarded-for")?.to_str().ok()?.trim().parse().ok()
}

const ALLOWED_METHODS: &str = "GET,HEAD,POST,PUT,PATCH,DELETE";
const ALLOWED_HEADERS: [&str; 2] = ["authorization", "content-type"];
const EXPOSED: &str = "Location, WWW-Authenticate, Retry-After, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset";

/// A browser app's preflight for a token request: any origin, no cookies (Java's `tokenCors`). Other preflights
/// get no CORS answer, so browsers keep other sites away from session requests.
fn token_preflight(method: &Method, headers: &HeaderMap, path: &str) -> Option<Response> {
    let text = |name| headers.get(name).and_then(|v: &HeaderValue| v.to_str().ok());
    let requested = text(header::ACCESS_CONTROL_REQUEST_HEADERS)?;
    if method != Method::OPTIONS
        || !path.starts_with("/api/")
        || headers.contains_key(header::AUTHORIZATION)
        || !requested.to_ascii_lowercase().contains("authorization")
    {
        return None;
    }
    let origin = headers.get(header::ORIGIN)?.clone();
    let wanted = text(header::ACCESS_CONTROL_REQUEST_METHOD)?;
    let headers_ok = requested
        .split(',')
        .map(str::trim)
        .filter(|h| !h.is_empty())
        .all(|h| ALLOWED_HEADERS.iter().any(|a| a.eq_ignore_ascii_case(h)));
    let vary = HeaderValue::from_static("Origin, Access-Control-Request-Method, Access-Control-Request-Headers");
    if !ALLOWED_METHODS.split(',').any(|m| m == wanted) || !headers_ok {
        return Some((StatusCode::FORBIDDEN, [(header::VARY, vary)], "Invalid CORS request").into_response());
    }
    let echoed = HeaderValue::from_str(requested).ok()?;
    Some(
        (
            StatusCode::OK,
            [
                (header::ACCESS_CONTROL_ALLOW_ORIGIN, origin),
                (header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static(ALLOWED_METHODS)),
                (header::ACCESS_CONTROL_ALLOW_HEADERS, echoed),
                (header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("3600")),
                (header::VARY, vary),
            ],
        )
            .into_response(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_secret_is_long_and_never_printed() {
        assert!(ProxySecret::new("ci").is_err());
        let s = ProxySecret::new("0123456789abcdef-secret").unwrap();
        assert!(s.matches(b"0123456789abcdef-secret"));
        assert!(!s.matches(b"0123456789abcdef-secreT"));
        assert!(!s.matches(b""));
        assert!(!format!("{s:?}").contains("0123456789abcdef"));
    }
}
