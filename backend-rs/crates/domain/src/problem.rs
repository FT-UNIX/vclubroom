//! The error body every API route returns: an RFC 9457 problem details object with a stable machine-readable `code`,
//! the same shape the Java backend produces (`GlobalExceptionHandler`), so clients don't change when a route moves.

use alloc::string::String;

/// An RFC 9457 problem details body, plus the API's `code` extension.
///
/// Serialized as `{"type":"about:blank","title":"Not Found","status":404,"detail":"…","instance":"/api/…","code":"…"}`;
/// `detail` and `instance` are left out when empty, as Spring does.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Problem {
    #[cfg_attr(feature = "serde", serde(rename = "type"))]
    pub kind: String,
    pub title: String,
    pub status: u16,
    #[cfg_attr(feature = "serde", serde(default, skip_serializing_if = "Option::is_none"))]
    pub detail: Option<String>,
    #[cfg_attr(feature = "serde", serde(default, skip_serializing_if = "Option::is_none"))]
    pub instance: Option<String>,
    pub code: String,
}

impl Problem {
    /// A problem with `type` `about:blank`, whose title is the status's reason phrase.
    #[must_use]
    pub fn new(status: u16, code: impl Into<String>, detail: impl Into<String>) -> Self {
        let detail = detail.into();
        Self {
            kind: String::from("about:blank"),
            title: String::from(reason_phrase(status)),
            status,
            detail: if detail.is_empty() { None } else { Some(detail) },
            instance: None,
            code: code.into(),
        }
    }

    #[must_use]
    pub fn with_instance(mut self, instance: impl Into<String>) -> Self {
        self.instance = Some(instance.into());
        self
    }
}

/// The reason phrases the API uses (Spring's `HttpStatus.getReasonPhrase()`).
#[must_use]
pub fn reason_phrase(status: u16) -> &'static str {
    match status {
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Payload Too Large",
        415 => "Unsupported Media Type",
        422 => "Unprocessable Entity",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "Error",
    }
}

#[cfg(all(test, feature = "serde"))]
mod tests {
    use super::*;

    #[test]
    fn serializes_like_spring_problem_detail() {
        let p = Problem::new(404, "NOT_FOUND", "No such club.").with_instance("/api/clubs/7");
        assert_eq!(
            serde_json::to_value(&p).unwrap(),
            serde_json::json!({
                "type": "about:blank",
                "title": "Not Found",
                "status": 404,
                "detail": "No such club.",
                "instance": "/api/clubs/7",
                "code": "NOT_FOUND"
            })
        );
    }

    #[test]
    fn leaves_out_empty_detail_and_instance() {
        let v = serde_json::to_value(Problem::new(503, "UNAVAILABLE", "")).unwrap();
        assert_eq!(v.get("detail"), None);
        assert_eq!(v.get("instance"), None);
        assert_eq!(v["title"], "Service Unavailable");
    }
}
