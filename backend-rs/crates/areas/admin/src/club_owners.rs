//! D-22: administrators rescue a club's ownership (#596 slice D; Java's `AdminOwnershipController`). The rules are
//! `clubs::ownership`'s; each change is audited here, with its required reason (#496, U-21), checked before acting.

use axum::extract::State;
use axum::http::StatusCode;
use clubs::Actor;
use clubs::ownership;
use domain::problem::{FieldError, Problem};
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, PathParam};
use serde::Deserialize;
use serde_json::json;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::audit::{self, Entry};

/// A reason's most UTF-16 units (Java's `AuditReasons.MAX`).
pub const REASON_MAX: usize = 500;

/// These routes: administrators only (`/api/admin/**`).
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().post("/api/admin/clubs/{clubId}/owners", Access::Admin, assign).delete(
        "/api/admin/clubs/{clubId}/owners/{userId}",
        Access::Admin,
        remove,
    )
}

/// Java's `AuditReasons.require`: stripped, present, and at most [`REASON_MAX`] UTF-16 units.
fn required_reason(reason: Option<&str>) -> Result<String, ApiProblem> {
    let Some(reason) = reason.map(domain::text::java_strip).filter(|r| !r.is_empty()) else {
        return Err(Problem::new(400, "REASON_REQUIRED", "Add a reason. It goes in the audit log.").into());
    };
    if domain::text::java_len(reason) > REASON_MAX {
        return Err(Problem::new(
            400,
            "REASON_TOO_LONG",
            format!("Use {REASON_MAX} characters or fewer for the reason."),
        )
        .into());
    }
    Ok(reason.to_owned())
}

fn problem(e: ownership::Error) -> ApiProblem {
    match e {
        ownership::Error::Db(e) => e.into(),
        ownership::Error::Refused(r) => r.problem().into(),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssignOwner {
    user_id: Option<Uuid>,
    reason: Option<String>,
}

async fn assign(
    State(state): State<AppState>,
    admin: Actor,
    PathParam(club): PathParam<Uuid>,
    Body(body): Body<Option<AssignOwner>>,
) -> Result<StatusCode, ApiProblem> {
    let body = body.unwrap_or_default();
    let Some(user) = body.user_id else {
        let missing = FieldError { field: "userId".to_owned(), message: "must not be null".to_owned() };
        return Err(Problem::validation_failed(vec![missing]).into());
    };
    let reason = required_reason(body.reason.as_deref())?;
    let now = OffsetDateTime::now_utc();
    let mut tx = state.pool.begin().await?;
    if !ownership::assign_owner(&mut tx, admin, club, user, &reason, now).await.map_err(problem)? {
        tx.commit().await?; // already an owner: nothing changed, nothing to audit
        return Ok(StatusCode::NO_CONTENT);
    }
    let name = clubs::find(&mut *tx, club).await?.map(|c| c.name);
    let details = json!({ "userId": user.to_string(), "reason": reason });
    let entry = Entry {
        actor: admin.user,
        action: "CLUB_OWNER_ADDED",
        target_type: "CLUB",
        target_id: club.to_string(),
        label: name,
        details,
    };
    audit::record(&mut tx, entry, now).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Default, Deserialize)]
struct RemoveOwner {
    reason: Option<String>,
}

async fn remove(
    State(state): State<AppState>,
    admin: Actor,
    PathParam((club, user)): PathParam<(Uuid, Uuid)>,
    Body(body): Body<Option<RemoveOwner>>,
) -> Result<StatusCode, ApiProblem> {
    let reason = required_reason(body.unwrap_or_default().reason.as_deref())?;
    let now = OffsetDateTime::now_utc();
    let mut tx = state.pool.begin().await?;
    ownership::remove_owner(&mut tx, admin, club, user, &reason, now).await.map_err(problem)?;
    let name = clubs::find(&mut *tx, club).await?.map(|c| c.name);
    let details = json!({ "userId": user.to_string(), "reason": reason });
    let entry = Entry {
        actor: admin.user,
        action: "CLUB_OWNER_REMOVED",
        target_type: "CLUB",
        target_id: club.to_string(),
        label: name,
        details,
    };
    audit::record(&mut tx, entry, now).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
