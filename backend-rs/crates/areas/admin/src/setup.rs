//! #1806 (C4): the first admin's account step (Java's `AdminSetupController.saveAccount`, #1338 FR-E1): here because
//! the step is audited (`ADMIN_SETUP_ACCOUNT`), and the audit writer is this crate's. The step itself is
//! `identity::admin_setup`'s.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use domain::problem::Problem;
use identity::admin_setup::{self, CodedField, Error};
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, Me};
use serde::{Deserialize, Serialize};
use serde_json::json;
use time::OffsetDateTime;

use crate::audit::{self, Entry};

/// This route: the app's only (Java's `ApiScopes`: never a token's).
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().put("/api/me/admin-setup", Access::SessionOnly, save_account)
}

/// Java's `AccountStep`.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountStep {
    display_name: Option<String>,
    email: Option<String>,
    new_password: Option<String>,
}

/// emailSent: false only when this install doesn't send mail (the step is saved all the same).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountSaved {
    email_sent: bool,
}

/// Java's `FieldsInvalidException` answer: 400 `VALIDATION_FAILED`, each field with its own code (#1338).
fn fields_invalid(errors: &[CodedField]) -> Response {
    let problem = Problem::new(400, "VALIDATION_FAILED", "Some fields need another look.");
    let mut body = serde_json::to_value(&problem).unwrap_or_else(|_| json!({}));
    body["errors"] = json!(errors);
    let mut response = (StatusCode::BAD_REQUEST, Json(body)).into_response();
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/problem+json"));
    response
}

/// PUT /api/me/admin-setup: name, email and their own password, at once; audited, then the confirm link.
async fn save_account(State(state): State<AppState>, Me(me): Me, Body(body): Body<Option<AccountStep>>) -> Response {
    let body = body.unwrap_or_default();
    let now = OffsetDateTime::now_utc();
    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => return ApiProblem::from(e).into_response(),
    };
    let saved = admin_setup::save_account(
        &mut tx,
        me.0,
        body.display_name.as_deref(),
        body.email.as_deref(),
        body.new_password.as_deref(),
        now,
    )
    .await;
    let saved = match saved {
        Ok(saved) => saved,
        Err(Error::UserNotFound) => {
            return ApiProblem::from(Problem::new(404, "USER_NOT_FOUND", "We couldn't find that person."))
                .into_response();
        }
        Err(Error::Done) => {
            return ApiProblem::from(Problem::new(409, "SETUP_DONE", "This step is done.")).into_response();
        }
        Err(Error::Fields(errors)) => return fields_invalid(&errors),
        Err(Error::Link(identity::email_confirmation::Error::Refused(r))) => {
            let mut response = ApiProblem::from(r.problem()).into_response();
            if let Some(seconds) = r.retry_after()
                && let Ok(value) = HeaderValue::from_str(&seconds.to_string())
            {
                response.headers_mut().insert(header::RETRY_AFTER, value);
            }
            return response;
        }
        Err(Error::Link(identity::email_confirmation::Error::Db(e)) | Error::Db(e)) => {
            return ApiProblem::from(e).into_response();
        }
    };
    let entry = Entry {
        actor: me.0,
        action: "ADMIN_SETUP_ACCOUNT",
        target_type: "USER",
        target_id: me.0.to_string(),
        label: Some(saved.login.clone()),
        details: json!({ "step": "ACCOUNT", "by": "own setup" }),
    };
    if let Err(e) = audit::record(&mut tx, entry, now).await {
        return ApiProblem::from(e).into_response();
    }
    if let Err(e) = tx.commit().await {
        return ApiProblem::from(e).into_response();
    }
    Json(AccountSaved { email_sent: saved.email_sent }).into_response()
}
