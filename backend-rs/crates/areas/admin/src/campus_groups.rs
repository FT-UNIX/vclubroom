//! Manual campus groups and their members (#596 slice C; Java's `AdminCampusGroupController`): the groups' rules are
//! `clubs::groups`', and each change is audited here, as Java audits it (E35, #1251).

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use clubs::Actor;
use clubs::groups::{self, CampusGroupView, GroupMemberView};
use clubs::http::GroupRequest;
use domain::problem::Problem;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, PathParam};
use serde::Deserialize;
use serde_json::json;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::audit::{self, Entry};

/// How many of a deleted group's members its audit entry names (#496 NIT: the first 200 logins, and how many).
pub const MEMBERS_LOGGED: usize = 200;
/// A reason's most UTF-16 units (Java's `AuditReasons.MAX`).
pub const REASON_MAX: usize = 500;

/// These routes: administrators only (`/api/admin/**`).
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .post("/api/admin/campus-groups", Access::Admin, create)
        .patch("/api/admin/campus-groups/{groupId}", Access::Admin, update)
        .delete("/api/admin/campus-groups/{groupId}", Access::Admin, delete)
        .get("/api/admin/campus-groups/{groupId}/members", Access::Admin, members)
        .put("/api/admin/campus-groups/{groupId}/members/{userId}", Access::Admin, add)
        .delete("/api/admin/campus-groups/{groupId}/members/{userId}", Access::Admin, remove)
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

fn problem(e: groups::Error) -> ApiProblem {
    match e {
        groups::Error::Db(e) => e.into(),
        groups::Error::Refused(r) => r.problem().into(),
    }
}

fn entry(
    admin: Uuid,
    action: &'static str,
    group: Uuid,
    label: Option<String>,
    details: serde_json::Value,
) -> Entry<'static> {
    Entry { actor: admin, action, target_type: "CAMPUS_GROUP", target_id: group.to_string(), label, details }
}

async fn create(
    State(state): State<AppState>,
    admin: Actor,
    Body(body): Body<Option<GroupRequest>>,
) -> Result<Response, ApiProblem> {
    let body = body.unwrap_or_default();
    body.validate()?;
    let name = body.required_name()?;
    let mut tx = state.pool.begin().await?;
    let made =
        groups::campus_create(&mut tx, admin.user, name, body.description.as_deref(), now()).await.map_err(problem)?;
    audit::record(
        &mut tx,
        entry(admin.user, "CAMPUS_GROUP_CREATED", made.id, Some(made.name.clone()), json!({})),
        now(),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(made)).into_response())
}

async fn update(
    State(state): State<AppState>,
    admin: Actor,
    PathParam(id): PathParam<Uuid>,
    Body(body): Body<Option<GroupRequest>>,
) -> Result<Json<CampusGroupView>, ApiProblem> {
    let body = body.unwrap_or_default();
    body.validate()?;
    let mut tx = state.pool.begin().await?;
    let view =
        groups::campus_update(&mut tx, id, body.name.as_deref(), body.description.as_deref()).await.map_err(problem)?;
    audit::record(&mut tx, entry(admin.user, "CAMPUS_GROUP_UPDATED", id, Some(view.name.clone()), json!({})), now())
        .await?;
    tx.commit().await?;
    Ok(Json(view))
}

/// #1251 (F384-6, R9A-7): a reason in the body, never the URL; optional until the apps ask for it.
#[derive(Debug, Default, Deserialize)]
struct DeleteRequest {
    reason: Option<String>,
}

/// Java's `AuditReasons.optional`: blank is none; otherwise stripped, and at most [`REASON_MAX`] UTF-16 units.
fn optional_reason(reason: Option<&str>) -> Result<Option<String>, ApiProblem> {
    let Some(reason) = reason.map(domain::text::java_strip).filter(|r| !r.is_empty()) else { return Ok(None) };
    if domain::text::java_len(reason) > REASON_MAX {
        return Err(Problem::new(
            400,
            "REASON_TOO_LONG",
            format!("Use {REASON_MAX} characters or fewer for the reason."),
        )
        .into());
    }
    Ok(Some(reason.to_owned()))
}

async fn delete(
    State(state): State<AppState>,
    admin: Actor,
    PathParam(id): PathParam<Uuid>,
    Body(body): Body<Option<DeleteRequest>>,
) -> Result<StatusCode, ApiProblem> {
    let reason = optional_reason(body.unwrap_or_default().reason.as_deref())?;
    let mut tx = state.pool.begin().await?;
    let deleted = groups::campus_delete(&mut tx, id).await.map_err(problem)?;
    let mut details = json!({
        "members": deleted.members.iter().take(MEMBERS_LOGGED).collect::<Vec<_>>(),
        "memberCount": deleted.members.len(),
    });
    if let Some(reason) = reason {
        details["reason"] = json!(reason);
    }
    audit::record(&mut tx, entry(admin.user, "CAMPUS_GROUP_DELETED", id, Some(deleted.name), details), now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn members(
    State(state): State<AppState>,
    PathParam(id): PathParam<Uuid>,
) -> Result<Json<Vec<GroupMemberView>>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(groups::campus_members(&mut conn, id).await.map_err(problem)?))
}

async fn add(
    State(state): State<AppState>,
    admin: Actor,
    PathParam((id, user)): PathParam<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    groups::campus_add(&mut tx, admin.user, id, user, now()).await.map_err(problem)?;
    let details = json!({ "userId": user.to_string() });
    audit::record(&mut tx, entry(admin.user, "CAMPUS_GROUP_MEMBER_ADDED", id, None, details), now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove(
    State(state): State<AppState>,
    admin: Actor,
    PathParam((id, user)): PathParam<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    groups::campus_remove(&mut tx, id, user).await.map_err(problem)?;
    let details = json!({ "userId": user.to_string() });
    audit::record(&mut tx, entry(admin.user, "CAMPUS_GROUP_MEMBER_REMOVED", id, None, details), now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reason_is_optional_stripped_and_at_most_500() {
        assert_eq!(optional_reason(None).unwrap(), None);
        assert_eq!(optional_reason(Some("   ")).unwrap(), None);
        assert_eq!(optional_reason(Some("  spam ")).unwrap(), Some("spam".into()));
        assert!(optional_reason(Some(&"a".repeat(501))).is_err());
    }
}
