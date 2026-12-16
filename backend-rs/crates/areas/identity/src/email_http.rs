//! #1806 (C4): confirming an email address (Java's `AdminSetupController`, its email half): sending my link again, and
//! the link's page, which asks before it confirms (the owner's A shape: a GET never uses a link).

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use domain::problem::Problem;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, Me, Params};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

use crate::email_confirmation::{self, Error, Preview};

/// These routes: sending my link again is the app's only (never a token's, Java's `ApiScopes`); the link's page is
/// anyone's, signed in or not.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .post("/api/me/email/confirmation", Access::SessionOnly, send_again)
        .get("/api/public/email-confirmation", Access::Public, preview)
        .post("/api/public/email-confirmation", Access::Public, confirm)
}

/// A refusal with `Retry-After` for the 429s, as Java's `TooManyTriesException`.
fn refused(e: Error) -> Response {
    match e {
        Error::Refused(r) => {
            let mut response = ApiProblem::from(r.problem()).into_response();
            if let Some(seconds) = r.retry_after()
                && let Ok(value) = HeaderValue::from_str(&seconds.to_string())
            {
                response.headers_mut().insert(header::RETRY_AFTER, value);
            }
            response
        }
        Error::Db(e) => ApiProblem::from(e).into_response(),
    }
}

/// POST /api/me/email/confirmation: the confirm link again; 204, or 503 `MAIL_NOT_SENT` where this install doesn't
/// send mail.
async fn send_again(State(state): State<AppState>, Me(me): Me) -> Response {
    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => return ApiProblem::from(e).into_response(),
    };
    let sent = match email_confirmation::resend(&mut tx, me.0, OffsetDateTime::now_utc()).await {
        Ok(sent) => sent,
        Err(e) => return refused(e),
    };
    if let Err(e) = tx.commit().await {
        return ApiProblem::from(e).into_response();
    }
    if sent {
        StatusCode::NO_CONTENT.into_response()
    } else {
        ApiProblem::from(Problem::new(503, "MAIL_NOT_SENT", "We couldn't send the link right now.")).into_response()
    }
}

#[derive(Debug, Default, Deserialize)]
struct TokenParam {
    token: Option<String>,
}

/// GET /api/public/email-confirmation?token=: what the link would confirm ("Confirm a•••@gmail.com for @rui?"); never
/// uses it.
async fn preview(State(state): State<AppState>, Params(p): Params<TokenParam>) -> Response {
    let mut conn = match state.pool.acquire().await {
        Ok(conn) => conn,
        Err(e) => return ApiProblem::from(e).into_response(),
    };
    match email_confirmation::preview(&mut conn, p.token.as_deref(), OffsetDateTime::now_utc()).await {
        Ok(found) => Json::<Preview>(found).into_response(),
        Err(e) => refused(e),
    }
}

#[derive(Serialize)]
struct Confirmed {
    email: String,
}

/// POST /api/public/email-confirmation {token}: the button; the address it confirmed.
async fn confirm(State(state): State<AppState>, Body(body): Body<Option<TokenParam>>) -> Response {
    let token = body.unwrap_or_default().token;
    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(e) => return ApiProblem::from(e).into_response(),
    };
    let email = match email_confirmation::confirm(&mut tx, token.as_deref(), OffsetDateTime::now_utc()).await {
        Ok(email) => email,
        Err(e) => return refused(e),
    };
    if let Err(e) = tx.commit().await {
        return ApiProblem::from(e).into_response();
    }
    Json(Confirmed { email }).into_response()
}
