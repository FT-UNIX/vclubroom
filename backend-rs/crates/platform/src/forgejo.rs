//! The ticket tracker's REST API (Forgejo, E17), for the worker's support sync (#598 F2): Java's
//! `ForgejoTicketTracker`'s HTTP, no more. It talks to the one address configured (`TICKETS_FORGEJO_URL`, the tracker
//! on the compose network only it and the worker share), as the bot account of `scripts/tickets-setup.sh`, whose token
//! goes in every request's `Authorization` header. What the calls mean (markers, labels, the staff team) is
//! `support::tracker`'s; areas never hold an HTTP client of their own (`server/tests/roles.rs`).
//!
//! Java's timeouts: 3 seconds to connect and 10 to read, so the tracker never holds the job up. Java's split of what
//! went wrong: an answer with a status is [`Error::Status`] (the item's fault when it's 400, 404 or 422, #1200), no
//! answer at all is [`Error::Unreachable`].

use std::fmt::Write as _;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde_json::Value;

/// What a call couldn't do, in the words Java logged and stored (`tracker_last_error`).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    /// The tracker answered, with something other than a 2xx: "Forgejo answered 404 Not Found".
    #[error("Forgejo answered {status} {reason}")]
    Status { status: u16, reason: String },
    /// No usable answer: nothing listens, it timed out, or a 2xx whose body isn't what the call takes.
    #[error("Forgejo unreachable: {0}")]
    Unreachable(String),
}

impl Error {
    /// The status the tracker answered with, if it answered.
    #[must_use]
    pub const fn status(&self) -> Option<u16> {
        match self {
            Self::Status { status, .. } => Some(*status),
            Self::Unreachable(_) => None,
        }
    }
}

/// The tracker's API at `<url>/api/v1`, as one account.
#[derive(Clone)]
pub struct Forgejo {
    http: reqwest::Client,
    api: String,
    authorization: String,
}

impl std::fmt::Debug for Forgejo {
    /// Never the token: a log of the client says where it goes, not as whom.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Forgejo").field("api", &self.api).field("authorization", &"<redacted>").finish_non_exhaustive()
    }
}

impl Forgejo {
    /// # Errors
    /// The TLS configuration (for an `https` tracker) can't be built.
    pub fn new(url: &str, token: &str) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .use_preconfigured_tls(crate::tls::config()?)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .read_timeout(Duration::from_secs(10))
            .user_agent("Clubroom")
            .no_proxy()
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self { http, api: format!("{}/api/v1", url.trim_end_matches('/')), authorization: format!("token {token}") })
    }

    /// GETs `path` (`/repos/o/r/issues?state=all`, with its query) and reads the JSON answer.
    ///
    /// # Errors
    /// See [`Error`].
    pub async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, Error> {
        json(self.send(self.http.get(self.url(path))).await?).await
    }

    /// GETs `path` and drops the answer: whether it's there (2xx) or not.
    ///
    /// # Errors
    /// See [`Error`].
    pub async fn head(&self, path: &str) -> Result<(), Error> {
        self.send(self.http.get(self.url(path))).await.map(drop)
    }

    /// POSTs JSON to `path` and reads the JSON answer.
    ///
    /// # Errors
    /// See [`Error`].
    pub async fn post<T: DeserializeOwned>(&self, path: &str, body: &Value) -> Result<T, Error> {
        let request = self.http.post(self.url(path)).header("content-type", "application/json").body(body.to_string());
        json(self.send(request).await?).await
    }

    /// DELETEs `path`.
    ///
    /// # Errors
    /// See [`Error`].
    pub async fn delete(&self, path: &str) -> Result<(), Error> {
        self.send(self.http.delete(self.url(path))).await.map(drop)
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.api)
    }

    async fn send(&self, request: reqwest::RequestBuilder) -> Result<reqwest::Response, Error> {
        let answer = request
            .header("authorization", &self.authorization)
            .header("accept", "application/json")
            .send()
            .await
            .map_err(|e| Error::Unreachable(failure(&e)))?;
        let status = answer.status();
        if status.is_success() {
            Ok(answer)
        } else {
            Err(Error::Status { status: status.as_u16(), reason: status.canonical_reason().unwrap_or("").to_owned() })
        }
    }
}

async fn json<T: DeserializeOwned>(answer: reqwest::Response) -> Result<T, Error> {
    let bytes = answer.bytes().await.map_err(|e| Error::Unreachable(failure(&e)))?;
    serde_json::from_slice(&bytes).map_err(|_| Error::Unreachable("an answer that isn't what was asked for".to_owned()))
}

/// The step that failed, never the URL's query or a body.
fn failure(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "timed out".to_owned()
    } else if e.is_connect() {
        "couldn't connect".to_owned()
    } else {
        "the request failed".to_owned()
    }
}

/// One path segment as a URL carries it: letters, digits and `-._~` as they are, every other byte percent-encoded
/// (Spring's URI template did the same with a login or a team name).
#[must_use]
pub fn segment(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_read_as_java_stored_them() {
        let refused = Error::Status { status: 404, reason: "Not Found".into() };
        assert_eq!(refused.to_string(), "Forgejo answered 404 Not Found");
        assert_eq!(refused.status(), Some(404));
        let down = Error::Unreachable("couldn't connect".into());
        assert_eq!(down.to_string(), "Forgejo unreachable: couldn't connect");
        assert_eq!(down.status(), None);
    }

    #[test]
    fn a_segment_carries_nothing_but_itself() {
        assert_eq!(segment("ana-b.c_d~"), "ana-b.c_d~");
        assert_eq!(segment("a/b?c#d e"), "a%2Fb%3Fc%23d%20e");
        assert_eq!(segment("é"), "%C3%A9");
    }

    #[test]
    fn the_api_is_under_api_v1() {
        let f = Forgejo::new("http://forgejo:3000///", "secret").unwrap();
        assert_eq!(f.url("/user"), "http://forgejo:3000/api/v1/user");
        assert_eq!(f.authorization, "token secret");
        let shown = format!("{f:?}");
        assert!(shown.contains("<redacted>") && !shown.contains("secret"), "{shown}");
    }
}
