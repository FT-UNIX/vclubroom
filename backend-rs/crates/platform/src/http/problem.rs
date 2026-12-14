//! Errors as HTTP responses: RFC 9457 problem details with the API's `code`, mapped once here.

use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use domain::problem::Problem;

use super::caller::BridgeFault;
use super::scope::Scope;
use crate::rate_limit::Decision;

/// A [`Problem`] as a response: its status, `application/problem+json`, and the body. Boxed, so a handler's
/// `Result<_, ApiProblem>` stays small.
#[derive(Debug)]
pub struct ApiProblem(pub Box<Problem>);

impl From<Problem> for ApiProblem {
    fn from(problem: Problem) -> Self {
        Self(Box::new(problem))
    }
}

impl ApiProblem {
    /// 400 with this code: a request the API refuses (Java's `InvalidRequestException`).
    #[must_use]
    pub fn bad_request(code: &str, detail: &str) -> Self {
        Problem::new(400, code, detail).into()
    }

    /// 500 `INTERNAL_ERROR`, after logging what went wrong: the caller learns nothing about it.
    #[must_use]
    pub fn internal(what: &str, error: &dyn std::fmt::Display) -> Self {
        tracing::error!(%error, "{what}");
        Problem::new(500, "INTERNAL_ERROR", "Something went wrong on our side.").into()
    }
}

/// A handler's `?` on a query: a 500, logged.
impl From<sqlx::Error> for ApiProblem {
    fn from(error: sqlx::Error) -> Self {
        Self::internal("a database error", &error)
    }
}

/// A handler's `?` on Redis: a 500, logged.
impl From<redis::RedisError> for ApiProblem {
    fn from(error: redis::RedisError) -> Self {
        Self::internal("a Redis error", &error)
    }
}

impl IntoResponse for ApiProblem {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.0.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let mut response = (status, axum::Json(*self.0)).into_response();
        response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/problem+json"));
        response
    }
}

/// What the edge refuses, before any handler runs. The texts and codes are the Java backend's, except where
/// ARCHITECTURE.md W3 and W4 give Java's bodiless or `/error` answers a problem body.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum EdgeError {
    /// 401: signed out (W3: Java's has no body).
    #[error("not signed in")]
    Unauthenticated,
    /// 401: the session waits for its second factor.
    #[error("second factor pending")]
    SecondFactorPending,
    /// 401: a login from before the update, past its carry-over (#1610): as Java's `/api/me` answers it.
    #[error("session ended by the update")]
    SessionEndedByUpdate,
    /// 401: an unknown, revoked or expired token.
    #[error("invalid token")]
    TokenInvalid,
    /// 403: someone still on a temporary password (#1081).
    #[error("password change required")]
    PasswordChangeRequired,
    /// 403: a token without the route's scope.
    #[error("token lacks {0}")]
    InsufficientScope(Scope),
    /// 403: a route tokens can never use.
    #[error("not for tokens")]
    TokenNotAllowed,
    /// 403: an administrator's route, for an administrator held back until their second factor is set up.
    #[error("administrator held back")]
    AdminHeldBack,
    /// 403: an administrator's route, for someone who isn't one (W4).
    #[error("forbidden")]
    Forbidden,
    /// 403: the CSRF token is missing or wrong (W4).
    #[error("CSRF token missing or wrong")]
    CsrfFailed,
    /// 429, with `Retry-After`.
    #[error("rate limited")]
    RateLimited(Decision),
    /// 403: something sensitive, and this session's last proof (a sign-in or a confirmation) is over 10 minutes old
    /// (#1188, SD-2): `POST /api/me/confirm-identity` first. Java's `IdentityConfirmation` says the same.
    #[error("sign in again")]
    SignInAgain,
    /// 500: nginx's headers made no sense (W4: a problem, not `/error`).
    #[error("{0}")]
    BridgeBroken(BridgeFault),
}

impl IntoResponse for EdgeError {
    fn into_response(self) -> Response {
        let (problem, extra): (Problem, Option<(header::HeaderName, String)>) = match &self {
            // #1221: as Java's, so the app offers to log in again whichever backend answered.
            Self::Unauthenticated => (
                Problem {
                    title: "You're not logged in".into(),
                    ..Problem::new(401, "SESSION_ENDED", "Log in to continue.")
                },
                None,
            ),
            Self::SessionEndedByUpdate => (
                Problem::new(
                    401,
                    "SESSION_ENDED_BY_UPDATE",
                    "Clubroom was updated, so everyone needs to log in again once.",
                ),
                None,
            ),
            Self::SecondFactorPending => (
                Problem::new(
                    401,
                    "TWO_FACTOR_REQUIRED",
                    "Enter the code from your authenticator app to finish signing in.",
                ),
                None,
            ),
            Self::TokenInvalid => (
                Problem::new(401, "TOKEN_INVALID", "This token is unknown, revoked or expired."),
                Some((header::WWW_AUTHENTICATE, "Bearer error=\"invalid_token\"".to_owned())),
            ),
            Self::InsufficientScope(scope) => (
                Problem::new(403, "INSUFFICIENT_SCOPE", format!("This token lacks the scope {scope}."))
                    .with("scope", scope.as_str()),
                Some((header::WWW_AUTHENTICATE, format!("Bearer error=\"insufficient_scope\", scope=\"{scope}\""))),
            ),
            Self::TokenNotAllowed => (Problem::new(403, "TOKEN_NOT_ALLOWED", "This can't be done with a token."), None),
            Self::PasswordChangeRequired => (
                Problem::new(
                    403,
                    "PASSWORD_CHANGE_REQUIRED",
                    "Choose a new password first: you signed in with a temporary one.",
                ),
                None,
            ),
            Self::AdminHeldBack => (
                Problem::new(
                    403,
                    "TWO_FACTOR_REQUIRED",
                    "Set up two-factor sign-in (Settings › Two-factor sign-in) to use administrator rights.",
                ),
                None,
            ),
            Self::Forbidden => (Problem::new(403, "FORBIDDEN", "You don't have permission to do this."), None),
            Self::CsrfFailed => (
                Problem::new(
                    403,
                    "CSRF_FAILED",
                    "The security token is missing or out of date. Reload the page and try again.",
                ),
                None,
            ),
            Self::RateLimited(decision) => (
                Problem::new(
                    429,
                    "RATE_LIMITED",
                    format!("Too many requests. Try again in {} s.", decision.retry_after_seconds),
                ),
                Some((header::RETRY_AFTER, decision.retry_after_seconds.to_string())),
            ),
            Self::SignInAgain => (Problem::new(403, "SIGN_IN_AGAIN", "Confirm it's you first."), None),
            Self::BridgeBroken(fault) => {
                tracing::error!(%fault, "refusing the request: the sign-in bridge is misconfigured");
                (Problem::new(500, "INTERNAL_ERROR", "Something went wrong on our side."), None)
            }
        };
        let mut response = ApiProblem::from(problem).into_response();
        if let Some((name, value)) = extra
            && let Ok(value) = HeaderValue::try_from(value)
        {
            response.headers_mut().insert(name, value);
        }
        let ended = matches!(self, Self::SessionEndedByUpdate);
        if let Self::RateLimited(decision) = self {
            rate_limit_headers(response.headers_mut(), &decision);
        }
        if ended {
            // #597 C2 (the code review): as Java's /api/me, the browser drops the login that ended, whichever it holds
            for cookie in [
                "SESSION=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
                "__Host-vc_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
            ] {
                response.headers_mut().append(header::SET_COOKIE, HeaderValue::from_static(cookie));
            }
        }
        response
    }
}

/// The IETF draft's `RateLimit-*` headers, about the bucket closest to empty; none when nothing was checked.
pub fn rate_limit_headers(headers: &mut HeaderMap, decision: &Decision) {
    if decision.limit == 0 {
        return;
    }
    for (name, value) in [
        ("ratelimit-limit", decision.limit),
        ("ratelimit-remaining", decision.remaining),
        ("ratelimit-reset", decision.reset_seconds),
    ] {
        headers.insert(name, HeaderValue::from(value));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;

    async fn render(e: EdgeError) -> (StatusCode, HeaderMap, serde_json::Value) {
        let response = e.into_response();
        let (parts, body) = response.into_parts();
        let bytes = body.collect().await.unwrap().to_bytes();
        (parts.status, parts.headers, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn insufficient_scope_names_it_twice() {
        let (status, headers, body) = render(EdgeError::InsufficientScope(Scope::ClubsWrite)).await;
        assert_eq!(status, 403);
        assert_eq!(headers["content-type"], "application/problem+json");
        assert_eq!(headers["www-authenticate"], "Bearer error=\"insufficient_scope\", scope=\"clubs:write\"");
        assert_eq!(
            body,
            serde_json::json!({
                "type": "about:blank", "title": "Forbidden", "status": 403, "code": "INSUFFICIENT_SCOPE",
                "detail": "This token lacks the scope clubs:write.", "scope": "clubs:write"
            })
        );
    }

    #[tokio::test]
    async fn rate_limited_says_when() {
        let d = Decision { allowed: false, limit: 60, remaining: 0, reset_seconds: 3, retry_after_seconds: 2 };
        let (status, headers, body) = render(EdgeError::RateLimited(d)).await;
        assert_eq!(status, 429);
        assert_eq!(headers["retry-after"], "2");
        assert_eq!(headers["ratelimit-limit"], "60");
        assert_eq!(headers["ratelimit-remaining"], "0");
        assert_eq!(headers["ratelimit-reset"], "3");
        assert_eq!(body["detail"], "Too many requests. Try again in 2 s.");
    }

    #[tokio::test]
    async fn an_invalid_token_says_so_in_www_authenticate() {
        let (status, headers, body) = render(EdgeError::TokenInvalid).await;
        assert_eq!((status, body["code"].as_str()), (StatusCode::UNAUTHORIZED, Some("TOKEN_INVALID")));
        assert_eq!(headers["www-authenticate"], "Bearer error=\"invalid_token\"");
    }

    /// #1610: a login past the update's carry-over answers as Java's /api/me, so the app says why and offers to log in.
    #[tokio::test]
    async fn a_login_ended_by_the_update_is_told_why() {
        let (status, headers, body) = render(EdgeError::SessionEndedByUpdate).await;
        let cleared: Vec<_> = headers.get_all("set-cookie").iter().map(|v| v.to_str().unwrap().to_owned()).collect();
        assert!(
            cleared.iter().any(|c| c.starts_with("SESSION=;"))
                && cleared.iter().any(|c| c.starts_with("__Host-vc_session=;"))
        );
        assert_eq!((status, body["code"].as_str()), (StatusCode::UNAUTHORIZED, Some("SESSION_ENDED_BY_UPDATE")));
        assert_eq!(body["detail"], "Clubroom was updated, so everyone needs to log in again once.");
    }
}
