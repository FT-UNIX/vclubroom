//! Who a request is from. Until the Rust service has its own sessions (S11), nginx asks Java's `/internal/whoami`
//! and passes the answer in `X-Vc-*` headers, which [`super::edge::layer`] trusts only with the proxy's secret.

use axum::extract::FromRequestParts;
use axum::http::HeaderMap;
use axum::http::request::Parts;
use domain::ids::{TokenId, UserId};

use super::edge::RequestContext;
use super::problem::EdgeError;
use super::scope::Scopes;

/// The caller, as Java's `/internal/whoami` decided.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Caller {
    /// No session and no token.
    Anonymous,
    /// A session whose password step is done, waiting for the second factor: it can do nothing here.
    SecondFactorPending { user: UserId },
    /// A session or token of someone still on a temporary password (#1081): until they choose their own, nothing
    /// served here is for them (the change screen's routes are Java's).
    PasswordChangeRequired { user: UserId },
    /// A signed-in browser. `admin` is false for an administrator held back until their second factor is set up,
    /// and `admin_held_back` says so.
    Session { user: UserId, admin: bool, admin_held_back: bool },
    /// A personal access token or an app's token. Never an administrator.
    Token { user: UserId, token: TokenId, scopes: Scopes },
    /// An `Authorization: Bearer` header that isn't a valid token now.
    InvalidToken,
    /// #1610: a login from before the update, past its carry-over (Java's `ended-update`): signed out, and told why.
    EndedByUpdate,
}

impl Caller {
    /// The person, for a signed-in session or a token.
    #[must_use]
    pub fn user(&self) -> Option<UserId> {
        match self {
            Self::Session { user, .. } | Self::Token { user, .. } => Some(*user),
            _ => None,
        }
    }

    /// From nginx's `X-Vc-*` headers. No `X-Vc-Auth` at all is an anonymous caller: nginx clears the headers on
    /// locations that don't ask Java. Anything else malformed is a broken bridge, never a guess.
    pub fn from_trusted_headers(headers: &HeaderMap) -> Result<Self, BridgeFault> {
        let get = |name: &'static str| headers.get(name).and_then(|v| v.to_str().ok());
        let user = || get("x-vc-user-id").and_then(|v| v.parse().ok()).ok_or(BridgeFault("X-Vc-User-Id"));
        let flag = |name: &'static str| match get(name) {
            Some("true") => Ok(true),
            Some("false") => Ok(false),
            _ => Err(BridgeFault(name)),
        };
        match get("x-vc-auth") {
            None if !headers.contains_key("x-vc-auth") => Ok(Self::Anonymous),
            Some("anonymous") => Ok(Self::Anonymous),
            Some("invalid-token") => Ok(Self::InvalidToken),
            Some("ended-update") => Ok(Self::EndedByUpdate),
            Some("second-factor-pending") => Ok(Self::SecondFactorPending { user: user()? }),
            Some("password-change-required") => Ok(Self::PasswordChangeRequired { user: user()? }),
            Some("session") => Ok(Self::Session {
                user: user()?,
                admin: flag("x-vc-admin")?,
                admin_held_back: flag("x-vc-admin-held-back")?,
            }),
            Some("token") => Ok(Self::Token {
                user: user()?,
                token: get("x-vc-token-id").and_then(|v| v.parse().ok()).ok_or(BridgeFault("X-Vc-Token-Id"))?,
                scopes: Scopes::parse_list(get("x-vc-scopes").unwrap_or("")),
            }),
            _ => Err(BridgeFault("X-Vc-Auth")),
        }
    }
}

/// nginx's headers didn't make sense: the header that was wrong.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("the sign-in bridge sent a missing or malformed {0}")]
pub struct BridgeFault(pub &'static str);

/// For handlers: the caller the route's guard let through. On a route not built with `ApiRoutes`, a 500.
impl<S: Send + Sync> FromRequestParts<S> for Caller {
    type Rejection = EdgeError;

    fn from_request_parts(parts: &mut Parts, _: &S) -> impl Future<Output = Result<Self, Self::Rejection>> + Send {
        std::future::ready(match parts.extensions.get::<RequestContext>().map(|c| &c.caller) {
            Some(Ok(caller)) => Ok(caller.clone()),
            Some(Err(fault)) => Err(EdgeError::BridgeBroken(*fault)),
            None => Err(EdgeError::BridgeBroken(BridgeFault("context"))),
        })
    }
}

/// For handlers of routes whose guard needs a person (a session, or a token with a scope): who it is. Anyone else is a
/// 401, which the guard has already given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Me(pub UserId);

impl<S: Send + Sync> FromRequestParts<S> for Me {
    type Rejection = EdgeError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        Caller::from_request_parts(parts, state).await?.user().map(Me).ok_or(EdgeError::Unauthenticated)
    }
}

/// The person, also while they must still change a temporary password (for [`super::Access::ScopeWhileChangingPassword`]
/// routes, #597 C2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MeChangingPassword(pub UserId);

impl<S: Send + Sync> FromRequestParts<S> for MeChangingPassword {
    type Rejection = EdgeError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        match Caller::from_request_parts(parts, state).await? {
            Caller::PasswordChangeRequired { user } => Ok(Self(user)),
            caller => caller.user().map(Self).ok_or(EdgeError::Unauthenticated),
        }
    }
}

/// #1188 (SD-2, DE-1): for a handler of something sensitive (showing or resetting the calendar feed link): a session
/// whose last sign-in or confirmation is under 10 minutes old. Otherwise a 403 `SIGN_IN_AGAIN`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RecentProof(pub time::OffsetDateTime);

/// How recent [`RecentProof`] must be (Java's `IdentityConfirmation.FRESH`).
pub const FRESH_PROOF: time::Duration = time::Duration::minutes(10);

impl<S: Send + Sync> FromRequestParts<S> for RecentProof {
    type Rejection = EdgeError;

    fn from_request_parts(parts: &mut Parts, _: &S) -> impl Future<Output = Result<Self, Self::Rejection>> + Send {
        let at = parts.extensions.get::<RequestContext>().and_then(|c| c.last_proof);
        std::future::ready(
            at.filter(|at| *at + FRESH_PROOF >= time::OffsetDateTime::now_utc())
                .map(RecentProof)
                .ok_or(EdgeError::SignInAgain),
        )
    }
}

/// #597 B1: for a handler that needs this session's own facts (its sign-in alone, how, its id): a signed-in session
/// (not a token), else 401 like [`Me`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThisSession {
    pub user: UserId,
    pub facts: super::edge::SessionFacts,
}

impl<S: Send + Sync> FromRequestParts<S> for ThisSession {
    type Rejection = EdgeError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let caller = Caller::from_request_parts(parts, state).await?;
        let Caller::Session { user, .. } = caller else { return Err(EdgeError::Unauthenticated) };
        let facts = parts.extensions.get::<RequestContext>().map(|c| c.session.clone()).unwrap_or_default();
        Ok(Self { user, facts })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::Scope;

    const USER: &str = "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa";
    const TOKEN: &str = "0b5b8c1e-3f2a-4d7e-9c1b-6a2d4e8f0c11";

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        pairs.iter().map(|(k, v)| ((*k).parse().unwrap(), v.parse().unwrap())).collect()
    }

    #[test]
    fn every_verdict() {
        let user: UserId = USER.parse().unwrap();
        assert_eq!(Caller::from_trusted_headers(&headers(&[])), Ok(Caller::Anonymous));
        assert_eq!(Caller::from_trusted_headers(&headers(&[("x-vc-auth", "anonymous")])), Ok(Caller::Anonymous));
        // #1610: a stale login past the update's carry-over is signed out, never a broken bridge (a 500)
        assert_eq!(Caller::from_trusted_headers(&headers(&[("x-vc-auth", "ended-update")])), Ok(Caller::EndedByUpdate));
        assert_eq!(Caller::from_trusted_headers(&headers(&[("x-vc-auth", "invalid-token")])), Ok(Caller::InvalidToken));
        assert_eq!(
            Caller::from_trusted_headers(&headers(&[("x-vc-auth", "second-factor-pending"), ("x-vc-user-id", USER)])),
            Ok(Caller::SecondFactorPending { user })
        );
        assert_eq!(
            Caller::from_trusted_headers(&headers(&[
                ("x-vc-auth", "password-change-required"),
                ("x-vc-user-id", USER)
            ])),
            Ok(Caller::PasswordChangeRequired { user })
        );
        assert_eq!(
            Caller::from_trusted_headers(&headers(&[
                ("x-vc-auth", "session"),
                ("x-vc-user-id", USER),
                ("x-vc-admin", "false"),
                ("x-vc-admin-held-back", "true"),
            ])),
            Ok(Caller::Session { user, admin: false, admin_held_back: true })
        );
        let token = Caller::from_trusted_headers(&headers(&[
            ("x-vc-auth", "token"),
            ("x-vc-user-id", USER),
            ("x-vc-admin", "false"),
            ("x-vc-token-id", TOKEN),
            ("x-vc-scopes", "clubs:write profile:read"),
        ]))
        .unwrap();
        let Caller::Token { scopes, token, .. } = token else { panic!("{token:?}") };
        assert_eq!(token.to_string(), TOKEN);
        assert!(scopes.contains(Scope::ClubsWrite) && scopes.contains(Scope::ProfileRead));
    }

    #[test]
    fn nonsense_is_a_broken_bridge_not_a_guess() {
        let fault = |pairs: &[(&'static str, &str)]| Caller::from_trusted_headers(&headers(pairs)).unwrap_err().0;
        assert_eq!(fault(&[("x-vc-auth", "root")]), "X-Vc-Auth");
        assert_eq!(fault(&[("x-vc-auth", "")]), "X-Vc-Auth");
        assert_eq!(fault(&[("x-vc-auth", "session"), ("x-vc-user-id", "7")]), "X-Vc-User-Id");
        assert_eq!(fault(&[("x-vc-auth", "session"), ("x-vc-user-id", USER), ("x-vc-admin", "yes")]), "x-vc-admin");
        assert_eq!(fault(&[("x-vc-auth", "token"), ("x-vc-user-id", USER)]), "X-Vc-Token-Id");
    }
}
