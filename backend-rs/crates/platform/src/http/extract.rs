//! Request bodies and query strings, with the API's problems when they don't parse (ARCHITECTURE.md W2: Java's
//! answers have the same status and no `code`).

use axum::extract::Path;
use axum::extract::rejection::{JsonRejection, QueryRejection};
use axum::extract::{FromRequest, FromRequestParts, Request};
use axum::http::request::Parts;
use domain::problem::Problem;
use serde::de::DeserializeOwned;

use super::problem::ApiProblem;

/// A JSON body (`axum::Json`): 415 `UNSUPPORTED_MEDIA_TYPE` without a JSON content type, 400 `MALFORMED_REQUEST` when
/// it doesn't parse into `T`.
#[derive(Debug, Clone, Copy, Default)]
pub struct Body<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for Body<T> {
    type Rejection = ApiProblem;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        match axum::Json::<T>::from_request(req, state).await {
            Ok(axum::Json(value)) => Ok(Self(value)),
            Err(JsonRejection::MissingJsonContentType(_)) => Err(ApiProblem::from(Problem::new(
                415,
                "UNSUPPORTED_MEDIA_TYPE",
                "Send the body as JSON (Content-Type: application/json).",
            ))),
            Err(rejection) => {
                tracing::debug!(%rejection, "a body that doesn't parse");
                Err(ApiProblem::from(Problem::new(400, "MALFORMED_REQUEST", "The request body isn't what this takes.")))
            }
        }
    }
}

/// A query string (`axum::extract::Query`): 400 `INVALID_PARAMETER` when it doesn't parse into `T`.
#[derive(Debug, Clone, Copy, Default)]
pub struct Params<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequestParts<S> for Params<T> {
    type Rejection = ApiProblem;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        match axum::extract::Query::<T>::from_request_parts(parts, state).await {
            Ok(axum::extract::Query(value)) => Ok(Self(value)),
            Err(rejection) => Err(invalid_parameter(&rejection)),
        }
    }
}

fn invalid_parameter(rejection: &QueryRejection) -> ApiProblem {
    ApiProblem::from(Problem::new(
        400,
        "INVALID_PARAMETER",
        format!("A query parameter is wrong: {}", rejection.body_text()),
    ))
}

/// A path's parameters (`axum::extract::Path`): 400 `INVALID_PARAMETER` when one doesn't parse into `T`, a malformed
/// id say (Java's answer is Spring's 400 with no `code`, W2).
#[derive(Debug, Clone, Copy, Default)]
pub struct PathParam<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned + Send> FromRequestParts<S> for PathParam<T> {
    type Rejection = ApiProblem;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        match Path::<T>::from_request_parts(parts, state).await {
            Ok(Path(value)) => Ok(Self(value)),
            Err(rejection) => Err(ApiProblem::from(Problem::new(
                400,
                "INVALID_PARAMETER",
                format!("A path parameter is wrong: {}", rejection.body_text()),
            ))),
        }
    }
}

/// 400 `INVALID_PARAMETER`, for a parameter a handler reads itself.
#[must_use]
pub fn bad_parameter(detail: impl Into<String>) -> ApiProblem {
    ApiProblem::from(Problem::new(400, "INVALID_PARAMETER", detail))
}
