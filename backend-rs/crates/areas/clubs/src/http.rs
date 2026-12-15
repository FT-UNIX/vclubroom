//! Roles' and groups' routes (#596 slice C), as Java's `RoleController`, `ClubGroupController` and
//! `CampusGroupController` answer them: bean validation first (400 `VALIDATION_FAILED`, Java's words), then the
//! services' codes. The admin's campus-group routes are the admin crate's (they write the audit log).

use std::collections::HashSet;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use domain::problem::{FieldError, Problem};
use domain::text::java_len;
use platform::AppState;
use platform::http::{ApiProblem, ApiRoutes, Body, PathParam, Scope};
use serde::Deserialize;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Actor;
use crate::groups::{self, RemoveError};
use crate::roles::{self, Change, Perms};

impl From<roles::Error> for ApiProblem {
    fn from(e: roles::Error) -> Self {
        match e {
            roles::Error::Db(e) => e.into(),
            roles::Error::Refused(r) => r.problem().into(),
        }
    }
}

impl From<groups::Error> for ApiProblem {
    fn from(e: groups::Error) -> Self {
        match e {
            groups::Error::Db(e) => e.into(),
            groups::Error::Refused(r) => r.problem().into(),
        }
    }
}

impl From<RemoveError> for ApiProblem {
    fn from(e: RemoveError) -> Self {
        match e {
            RemoveError::Groups(e) => e.into(),
            RemoveError::Roles(e) => e.into(),
        }
    }
}

/// These routes, in the clubs area for tokens (Java's `ApiScopes`).
pub fn routes() -> ApiRoutes<AppState> {
    use Scope::{ClubsRead, ClubsWrite};
    ApiRoutes::new()
        .get("/api/permissions", ClubsRead, permissions)
        .get("/api/clubs/{clubId}/roles", ClubsRead, list_roles)
        .post("/api/clubs/{clubId}/roles", ClubsWrite, create_role)
        .patch("/api/clubs/{clubId}/roles/{roleId}", ClubsWrite, update_role)
        .delete("/api/clubs/{clubId}/roles/{roleId}", ClubsWrite, delete_role)
        .put("/api/clubs/{clubId}/members/{userId}/roles", ClubsWrite, assign_roles)
        .get("/api/clubs/{clubId}/groups", ClubsRead, list_groups)
        .post("/api/clubs/{clubId}/groups", ClubsWrite, create_group)
        .patch("/api/clubs/{clubId}/groups/{groupId}", ClubsWrite, update_group)
        .delete("/api/clubs/{clubId}/groups/{groupId}", ClubsWrite, delete_group)
        .get("/api/clubs/{clubId}/groups/{groupId}/members", ClubsRead, group_members)
        .put("/api/clubs/{clubId}/groups/{groupId}/members/{userId}", ClubsWrite, add_group_member)
        .delete("/api/clubs/{clubId}/groups/{groupId}/members/{userId}", ClubsWrite, remove_group_member)
        .get("/api/campus-groups", ClubsRead, campus_groups)
}

type Answer<T> = Result<Json<T>, ApiProblem>;

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

/// Java's bean validation, in Java's words.
#[derive(Default)]
pub struct Check(pub Vec<FieldError>);

impl Check {
    pub fn fail(&mut self, field: &str, message: impl Into<String>) {
        self.0.push(FieldError { field: field.to_owned(), message: message.into() });
    }

    pub fn size(&mut self, field: &str, value: Option<&str>, min: usize, max: usize) {
        if value.is_some_and(|v| !(min..=max).contains(&java_len(v))) {
            self.fail(field, format!("size must be between {min} and {max}"));
        }
    }

    /// # Errors
    /// 400 `VALIDATION_FAILED` listing each field.
    pub fn done(self) -> Result<(), ApiProblem> {
        if self.0.is_empty() { Ok(()) } else { Err(Problem::validation_failed(self.0).into()) }
    }
}

async fn permissions() -> Json<Vec<roles::PermissionInfo>> {
    Json(roles::catalog())
}

async fn list_roles(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
) -> Answer<Vec<roles::RoleView>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(roles::list(&mut conn, actor, club).await?))
}

/// `RoleRequest`: name 1-40, color `#rrggbb`, permissions (Java's enum: an unknown name is a 400 body error).
#[derive(Debug, Default, Deserialize)]
pub struct RoleRequest {
    pub name: Option<String>,
    pub color: Option<String>,
    pub permissions: Option<Vec<Permission>>,
}

/// One of Java's `ClubPermission` names: anything else doesn't read, as Jackson refuses an unknown enum constant.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Permission {
    ClubSettingsManage,
    MemberApprove,
    MemberRemove,
    RoleManage,
    GroupManage,
    SpaceManage,
    SpaceAccessAll,
    ContentModerate,
    EventManage,
    GoalsManage,
    EmojiManage,
}

impl Permission {
    fn name(self) -> &'static str {
        roles::ALL[self as usize]
    }
}

fn perms(list: &[Permission]) -> Perms {
    Perms::of(list.iter().map(|p| p.name()))
}

fn color_ok(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn check_role(body: &RoleRequest) -> Result<(), ApiProblem> {
    let mut check = Check::default();
    check.size("name", body.name.as_deref(), 1, 40);
    if body.color.as_deref().is_some_and(|c| !color_ok(c)) {
        check.fail("color", "must match \"#[0-9a-fA-F]{6}\"");
    }
    check.done()
}

async fn create_role(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Body(body): Body<Option<RoleRequest>>,
) -> Result<Response, ApiProblem> {
    let body = body.unwrap_or_default();
    check_role(&body)?;
    let (Some(name), Some(asked)) =
        (body.name.as_deref().filter(|n| !n.trim().is_empty()), body.permissions.as_deref())
    else {
        return Err(roles::Refusal::RoleIncomplete.problem().into());
    };
    let mut tx = state.pool.begin().await?;
    let made = roles::create(&mut tx, actor, club, name, body.color.as_deref(), &perms(asked), now()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(made)).into_response())
}

async fn update_role(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((club, role)): PathParam<(Uuid, Uuid)>,
    Body(body): Body<Option<RoleRequest>>,
) -> Answer<roles::RoleView> {
    let body = body.unwrap_or_default();
    check_role(&body)?;
    let change = Change { name: body.name, color: body.color, permissions: body.permissions.as_deref().map(perms) };
    let mut tx = state.pool.begin().await?;
    let view = roles::update(&mut tx, actor, club, role, &change).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn delete_role(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((club, role)): PathParam<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    roles::delete(&mut tx, actor, club, role).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `MemberRolesRequest`: the member's custom roles, all of them (`@NotNull`).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberRoles {
    pub role_ids: Option<HashSet<Uuid>>,
}

async fn assign_roles(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((club, user)): PathParam<(Uuid, Uuid)>,
    Body(body): Body<Option<MemberRoles>>,
) -> Answer<Vec<Uuid>> {
    let Some(wanted) = body.unwrap_or_default().role_ids else {
        let missing = FieldError { field: "roleIds".to_owned(), message: "must not be null".to_owned() };
        return Err(Problem::validation_failed(vec![missing]).into());
    };
    let mut tx = state.pool.begin().await?;
    let held = roles::assign(&mut tx, actor, club, user, &wanted).await?;
    tx.commit().await?;
    Ok(Json(held))
}

/// `GroupRequest`: name 1-80, description up to 500.
#[derive(Debug, Default, Deserialize)]
pub struct GroupRequest {
    pub name: Option<String>,
    pub description: Option<String>,
}

impl GroupRequest {
    /// # Errors
    /// 400 `VALIDATION_FAILED`.
    pub fn validate(&self) -> Result<(), ApiProblem> {
        let mut check = Check::default();
        check.size("name", self.name.as_deref(), 1, 80);
        check.size("description", self.description.as_deref(), 0, 500);
        check.done()
    }

    /// The name a new group needs (`GROUP_NAME_REQUIRED`).
    ///
    /// # Errors
    /// 400 `GROUP_NAME_REQUIRED`.
    pub fn required_name(&self) -> Result<&str, ApiProblem> {
        self.name
            .as_deref()
            .filter(|n| !n.trim().is_empty())
            .ok_or_else(|| groups::Refusal::NameRequired.problem().into())
    }
}

async fn list_groups(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
) -> Answer<Vec<groups::ClubGroupView>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(groups::list(&mut conn, actor, club).await?))
}

async fn create_group(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Body(body): Body<Option<GroupRequest>>,
) -> Result<Response, ApiProblem> {
    let body = body.unwrap_or_default();
    body.validate()?;
    let name = body.required_name()?;
    let mut tx = state.pool.begin().await?;
    let made = groups::create(&mut tx, actor, club, name, body.description.as_deref(), now()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(made)).into_response())
}

async fn update_group(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((club, group)): PathParam<(Uuid, Uuid)>,
    Body(body): Body<Option<GroupRequest>>,
) -> Answer<groups::ClubGroupView> {
    let body = body.unwrap_or_default();
    body.validate()?;
    let mut tx = state.pool.begin().await?;
    let view = groups::update(&mut tx, actor, club, group, body.name.as_deref(), body.description.as_deref()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn delete_group(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((club, group)): PathParam<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    groups::delete(&mut tx, actor, club, group).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn group_members(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((club, group)): PathParam<(Uuid, Uuid)>,
) -> Answer<Vec<groups::GroupMemberView>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(groups::members(&mut conn, actor, club, group).await?))
}

async fn add_group_member(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((club, group, user)): PathParam<(Uuid, Uuid, Uuid)>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    groups::add_member(&mut tx, actor, club, group, user, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_group_member(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((club, group, user)): PathParam<(Uuid, Uuid, Uuid)>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    groups::remove_member(&mut tx, actor, club, group, user).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn campus_groups(State(state): State<AppState>) -> Answer<Vec<groups::CampusGroupView>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(groups::campus_list(&mut conn).await?))
}
