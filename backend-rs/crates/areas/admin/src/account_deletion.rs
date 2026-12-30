//! Admin › People › Delete account (#1226, U-93 A; Java's `AdminAccountDeletionController`): an admin turns someone's
//! account into a "Deleted account" placeholder, with their Clubroom name typed and a reason, audited in the same
//! transaction. The row work is `identity::account_deletion`'s.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use identity::account_deletion::{self, Error, PLACEHOLDER};
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, Me};
use serde::Deserialize;
use serde_json::json;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::audit::{self, Entry};

/// This route: administrators only, with their second factor (`/api/admin/**`).
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().post("/api/admin/users/{userId}/delete", Access::Admin, delete)
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteBody {
    confirm_name: Option<String>,
    reason: Option<String>,
    /// The Help request it answers (RB-2), optional.
    ticket_number: Option<serde_json::Value>,
}

fn problem(e: Error) -> ApiProblem {
    match e {
        Error::Db(e) => e.into(),
        Error::Sessions(e) => ApiProblem::internal("couldn't end a deleted account's sessions", &e),
        Error::Refused(r) => r.problem().into(),
    }
}

async fn delete(
    State(state): State<AppState>,
    Me(admin): Me,
    Path(user): Path<Uuid>,
    Body(body): Body<Option<DeleteBody>>,
) -> Result<StatusCode, ApiProblem> {
    let body = body.unwrap_or_default();
    let now = OffsetDateTime::now_utc();
    let mut tx = state.pool.begin().await?;
    let deleted = account_deletion::delete(
        &mut tx,
        &state.redis,
        admin.0,
        user,
        account_deletion::Request {
            confirm_name: body.confirm_name.as_deref(),
            reason: body.reason.as_deref(),
            ticket_number: body.ticket_number.as_ref(),
        },
        now,
    )
    .await
    .map_err(problem)?;
    let entry = Entry {
        actor: admin.0,
        action: "USER_DELETED",
        target_type: "USER",
        target_id: deleted.user.to_string(),
        label: Some(PLACEHOLDER.to_owned()),
        details: match deleted.ticket_number {
            Some(number) => json!({ "reason": deleted.reason, "ticketNumber": number }),
            None => json!({ "reason": deleted.reason }),
        },
    };
    audit::record(&mut tx, entry, now).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
