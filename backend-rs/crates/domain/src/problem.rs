//! The error body every API route returns: an RFC 9457 problem details object with a stable machine-readable `code`,
//! the same shape the Java backend produces (`GlobalExceptionHandler`), so clients don't change when a route moves.

use std::collections::BTreeMap;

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
    /// Further members, such as `scope` on `INSUFFICIENT_SCOPE`: written at the top level, next to `code`.
    #[cfg_attr(feature = "serde", serde(flatten, default))]
    pub extensions: BTreeMap<String, String>,
    /// `VALIDATION_FAILED`'s fields and what's wrong with each (Java's bean validation); left out when empty.
    #[cfg_attr(feature = "serde", serde(default, skip_serializing_if = "Vec::is_empty"))]
    pub errors: Vec<FieldError>,
}

/// One field a request got wrong, in Java's words (`must not be null`).
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct FieldError {
    pub field: String,
    pub message: String,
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
            extensions: BTreeMap::new(),
            errors: Vec::new(),
        }
    }

    /// 400 `VALIDATION_FAILED`: a body Java's bean validation would refuse, with each field and why.
    #[must_use]
    pub fn validation_failed(errors: Vec<FieldError>) -> Self {
        Self { errors, ..Self::new(400, "VALIDATION_FAILED", "Invalid request content.") }
    }

    /// Adds a member next to `code`.
    #[must_use]
    pub fn with(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.extensions.insert(name.into(), value.into());
        self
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
        let p = Problem::new(404, "NOT_FOUND", "This club isn't available.").with_instance("/api/clubs/7");
        assert_eq!(
            serde_json::to_value(&p).unwrap(),
            serde_json::json!({
                "type": "about:blank",
                "title": "Not Found",
                "status": 404,
                "detail": "This club isn't available.",
                "instance": "/api/clubs/7",
                "code": "NOT_FOUND"
            })
        );
    }

    #[test]
    fn extensions_sit_next_to_code() {
        let p = Problem::new(403, "INSUFFICIENT_SCOPE", "This token lacks the scope clubs:write.")
            .with("scope", "clubs:write");
        let v = serde_json::to_value(&p).unwrap();
        assert_eq!(v["scope"], "clubs:write");
        assert_eq!(serde_json::from_value::<Problem>(v).unwrap(), p);
    }

    #[test]
    fn leaves_out_empty_detail_and_instance() {
        let v = serde_json::to_value(Problem::new(503, "UNAVAILABLE", "")).unwrap();
        assert_eq!(v.get("detail"), None);
        assert_eq!(v.get("instance"), None);
        assert_eq!(v["title"], "Service Unavailable");
    }

    #[test]
    fn validation_lists_each_field_like_spring() {
        let wrong = FieldError { field: "baseVersion".into(), message: "must not be null".into() };
        let p = Problem::validation_failed(vec![wrong]);
        let v = serde_json::to_value(&p).unwrap();
        assert_eq!((v["status"].as_u64(), v["code"].as_str()), (Some(400), Some("VALIDATION_FAILED")));
        assert_eq!(v["detail"], "Invalid request content.");
        assert_eq!(v["errors"], serde_json::json!([{ "field": "baseVersion", "message": "must not be null" }]));
        assert_eq!(serde_json::from_value::<Problem>(v).unwrap(), p);
        assert_eq!(serde_json::to_value(Problem::new(400, "X", "")).unwrap().get("errors"), None);
    }
}
