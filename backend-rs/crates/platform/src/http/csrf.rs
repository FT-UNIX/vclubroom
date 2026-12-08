//! CSRF, the Java contract (ARCHITECTURE.md W6): a change (any method but GET, HEAD, OPTIONS and TRACE) must echo the
//! `XSRF-TOKEN` cookie in the `X-XSRF-TOKEN` header, unless its credential is an `Authorization: Bearer` header,
//! which a browser never adds by itself. Java issues the cookie (`GET /api/auth/csrf` and its other responses); this
//! service only checks it.
//!
//! Spring also accepts a masked token in a `_csrf` form field when the header is missing. No API route takes a form,
//! so that path isn't carried over.

use axum::http::{HeaderMap, Method, header};
use subtle::ConstantTimeEq;

/// Whether CSRF applies to this method at all (Spring's default set of safe methods).
#[must_use]
pub fn is_change(method: &Method) -> bool {
    !matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS | Method::TRACE)
}

/// `Authorization: Bearer …`, the scheme in any case: the only exemption.
#[must_use]
pub fn has_bearer(headers: &HeaderMap) -> bool {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.as_bytes().get(..7))
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case(b"Bearer "))
}

/// Whether the header echoes the cookie (a constant-time comparison; an empty header never passes).
#[must_use]
pub fn token_matches(headers: &HeaderMap) -> bool {
    let Some(sent) = headers.get("x-xsrf-token").map(axum::http::HeaderValue::as_bytes).filter(|v| !v.is_empty())
    else {
        return false;
    };
    cookie(headers, "XSRF-TOKEN").is_some_and(|expected| bool::from(expected.as_bytes().ct_eq(sent)))
}

/// A cookie's value from the request's `Cookie` headers (the first with that name, as servlet containers read it).
#[must_use]
pub fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (k, v) in pairs {
            map.append(*k, v.parse().unwrap());
        }
        map
    }

    #[test]
    fn the_header_must_echo_the_cookie() {
        let ok = headers(&[("cookie", "SESSION=abc; XSRF-TOKEN=t-1"), ("x-xsrf-token", "t-1")]);
        assert!(token_matches(&ok));
        assert!(!token_matches(&headers(&[("cookie", "XSRF-TOKEN=t-1"), ("x-xsrf-token", "t-2")])));
        assert!(!token_matches(&headers(&[("cookie", "XSRF-TOKEN=t-1")])));
        assert!(!token_matches(&headers(&[("x-xsrf-token", "t-1")])));
        assert!(!token_matches(&headers(&[("cookie", "XSRF-TOKEN="), ("x-xsrf-token", "")])));
        // Two Cookie headers, as HTTP/2 clients send them.
        assert!(token_matches(&headers(&[("cookie", "a=1"), ("cookie", "XSRF-TOKEN=t-1"), ("x-xsrf-token", "t-1")])));
    }

    #[test]
    fn only_bearer_is_exempt() {
        assert!(has_bearer(&headers(&[("authorization", "Bearer vcr_pat_x")])));
        assert!(has_bearer(&headers(&[("authorization", "bEaReR vcr_pat_x")])));
        assert!(!has_bearer(&headers(&[("authorization", "Basic Zm9vOmJhcg==")])));
        assert!(!has_bearer(&headers(&[("authorization", "Bearer")])));
        assert!(!has_bearer(&headers(&[])));
    }

    #[test]
    fn safe_methods() {
        assert!(!is_change(&Method::GET) && !is_change(&Method::HEAD) && !is_change(&Method::OPTIONS));
        assert!(is_change(&Method::POST) && is_change(&Method::DELETE) && is_change(&Method::PATCH));
    }
}
