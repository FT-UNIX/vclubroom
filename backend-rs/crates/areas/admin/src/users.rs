//! People, for administrators (#597 B1a; Java's `AdminUserController`): finding them, local accounts, role, status,
//! labels and 42 logins, restoring access, temporary passwords, revoking tokens and resetting a lost second factor.
//! The rules are `identity::admin_users`'s; each change is audited here, in the same transaction, with the reason it
//! requires checked before acting.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use domain::problem::{FieldError, Problem};
use identity::admin_users::{self, AdminUserView, AuditLine, NewAccount, Page, Restored, Update, UpdateError};
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, Me, Params, PathParam, bad_parameter};
use serde::Deserialize;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::audit::{self, Entry};

/// These routes: administrators only (`/api/admin/**`).
pub fn routes() -> ApiRoutes<AppState> {
    let admin = Access::Admin;
    ApiRoutes::new()
        .get("/api/admin/users", admin, list)
        .post("/api/admin/users", admin, create)
        .patch("/api/admin/users/{userId}", admin, update)
        .post("/api/admin/users/{userId}/restore-access", admin, restore)
        .post("/api/admin/users/{userId}/password", admin, reset_password)
        .delete("/api/admin/users/{userId}/tokens", admin, revoke_tokens)
        .delete("/api/admin/users/{userId}/two-factor", admin, reset_two_factor)
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

fn problem(e: admin_users::Error) -> ApiProblem {
    match e {
        admin_users::Error::Db(e) => e.into(),
        admin_users::Error::Redis(e) => ApiProblem::internal("a Redis error", &e),
        admin_users::Error::Refused(r) => r.problem().into(),
    }
}

async fn write(
    tx: &mut sqlx::PgConnection,
    actor: Uuid,
    line: AuditLine,
    now: OffsetDateTime,
) -> Result<(), ApiProblem> {
    let entry = Entry {
        actor,
        action: line.action,
        target_type: "USER",
        target_id: line.target.to_string(),
        label: line.label,
        details: line.details,
    };
    audit::record(tx, entry, now).await?;
    Ok(())
}

fn field(name: &str, message: &str) -> FieldError {
    FieldError { field: name.to_owned(), message: message.to_owned() }
}

/// Bean validation's `@NotBlank @Size(max)`.
fn not_blank(errors: &mut Vec<FieldError>, name: &str, value: Option<&str>, max: usize) {
    match value {
        Some(v) if !v.trim().is_empty() => size(errors, name, Some(v), max),
        _ => errors.push(field(name, "must not be blank")),
    }
}

/// `@Size(max)`, on a present value.
fn size(errors: &mut Vec<FieldError>, name: &str, value: Option<&str>, max: usize) {
    if value.is_some_and(|v| domain::text::java_len(v) > max) {
        errors.push(field(name, &format!("size must be between 0 and {max}")));
    }
}

/// Hibernate's `@Email`, roughly: blank is fine; else one `@` between a local part and a domain, no spaces.
fn well_formed_email(email: &str) -> bool {
    if email.is_empty() {
        return true;
    }
    match email.rsplit_once('@') {
        Some((local, domain)) => {
            !local.is_empty()
                && !domain.is_empty()
                && !domain.starts_with('.')
                && !domain.ends_with('.')
                && !email.chars().any(char::is_whitespace)
                && !local.contains('@')
        }
        None => false,
    }
}

#[derive(Debug, Default, Deserialize)]
struct ListParams {
    query: Option<String>,
    page: Option<String>,
    size: Option<String>,
}

fn int(raw: Option<&str>, default: i64, name: &str) -> Result<i64, ApiProblem> {
    match raw.filter(|v| !v.is_empty()) {
        None => Ok(default),
        Some(v) => v
            .trim()
            .parse::<i32>()
            .map(i64::from)
            .map_err(|_| bad_parameter(format!("Invalid value for parameter '{name}'."))),
    }
}

async fn list(State(state): State<AppState>, _me: Me, Params(p): Params<ListParams>) -> Result<Json<Page>, ApiProblem> {
    let page = int(p.page.as_deref(), 0, "page")?;
    let size = int(p.size.as_deref(), 20, "size")?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(admin_users::list(&mut conn, p.query.as_deref().unwrap_or_default(), page, size).await?))
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum LocalLabel {
    Staff,
    Alumni,
    Guest,
    Partner,
}

impl LocalLabel {
    fn as_str(self) -> &'static str {
        match self {
            Self::Staff => "STAFF",
            Self::Alumni => "ALUMNI",
            Self::Guest => "GUEST",
            Self::Partner => "PARTNER",
        }
    }
}

/// Java's `CreateLocalAccountRequest`.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateBody {
    username: Option<String>,
    display_name: Option<String>,
    email: Option<String>,
    temporary_password: Option<String>,
    #[serde(default)]
    admin: Option<bool>,
    expected_forty_two_login: Option<String>,
    label: Option<LocalLabel>,
    reason: Option<String>,
}

async fn create(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<CreateBody>,
) -> Result<(StatusCode, Json<AdminUserView>), ApiProblem> {
    let mut errors = Vec::new();
    not_blank(&mut errors, "username", body.username.as_deref(), 30);
    not_blank(&mut errors, "displayName", body.display_name.as_deref(), 100);
    if body.email.as_deref().is_some_and(|e| !well_formed_email(e)) {
        errors.push(field("email", "must be a well-formed email address"));
    }
    size(&mut errors, "email", body.email.as_deref(), 320);
    not_blank(&mut errors, "temporaryPassword", body.temporary_password.as_deref(), 128);
    size(&mut errors, "expectedFortyTwoLogin", body.expected_forty_two_login.as_deref(), 64);
    if !errors.is_empty() {
        return Err(Problem::validation_failed(errors).into());
    }
    let admin = body.admin.unwrap_or(false);
    let reason = if admin { Some(admin_users::required_reason(body.reason.as_deref())?) } else { None };
    let new = NewAccount {
        username: body.username.as_deref().unwrap_or_default(),
        display_name: body.display_name.as_deref().unwrap_or_default(),
        email: body.email.as_deref(),
        temporary_password: body.temporary_password.as_deref().unwrap_or_default(),
        admin,
        expected_forty_two_login: body.expected_forty_two_login.as_deref(),
        label: body.label.map(LocalLabel::as_str),
        reason: reason.as_deref(),
    };
    let now = now();
    let mut tx = state.pool.begin().await?;
    let (view, line) = admin_users::create(&mut tx, me.0, &new, now).await.map_err(problem)?;
    write(&mut tx, me.0, line, now).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view)))
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum Role {
    User,
    Admin,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum Status {
    Active,
    Disabled,
    /// #1226: never through here (identity's update refuses it with `STATUS_INVALID`, after Java's checks before it).
    Deleted,
}

/// Java's `UpdateUserRequest`: no bean validation; what is left out stays as it is.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateBody {
    platform_role: Option<Role>,
    status: Option<Status>,
    expected_forty_two_login: Option<String>,
    reason: Option<String>,
    label_override: Option<String>,
    forty_two_login_visibility: Option<String>,
    remove_posts: Option<String>,
}

async fn update(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(user): PathParam<Uuid>,
    Body(body): Body<UpdateBody>,
) -> Result<Json<AdminUserView>, ApiProblem> {
    let u = Update {
        role: body.platform_role.map(|r| match r {
            Role::User => "USER",
            Role::Admin => "ADMIN",
        }),
        status: body.status.map(|s| match s {
            Status::Active => "ACTIVE",
            Status::Disabled => "DISABLED",
            Status::Deleted => "DELETED",
        }),
        expected_forty_two_login: body.expected_forty_two_login.as_deref(),
        reason: body.reason.as_deref(),
        label_override: body.label_override.as_deref(),
        forty_two_login_visibility: body.forty_two_login_visibility.as_deref(),
        remove_posts: body.remove_posts.as_deref(),
    };
    let now = now();
    let mut tx = state.pool.begin().await?;
    let (view, lines) = admin_users::update(&mut tx, &state.redis, me.0, user, &u, now).await.map_err(|e| match e {
        UpdateError::Error(e) => problem(e),
        UpdateError::Reason(p) => p,
    })?;
    for line in lines {
        write(&mut tx, me.0, line, now).await?;
    }
    tx.commit().await?;
    Ok(Json(view))
}

#[derive(Debug, Default, Deserialize)]
struct RestoreBody {
    method: Option<String>,
    ticket: Option<String>,
    /// #1525: recorded when given (B1a's review).
    reason: Option<String>,
}

async fn restore(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(user): PathParam<Uuid>,
    Body(body): Body<RestoreBody>,
) -> Result<Json<Restored>, ApiProblem> {
    let now = now();
    let reason = admin_users::optional_reason(body.reason.as_deref())?;
    let mut tx = state.pool.begin().await?;
    let (restored, line) = admin_users::restore(
        &mut tx,
        &state.redis,
        user,
        body.method.as_deref(),
        body.ticket.as_deref(),
        reason.as_deref(),
        now,
    )
    .await
    .map_err(problem)?;
    write(&mut tx, me.0, line, now).await?;
    tx.commit().await?;
    Ok(Json(restored))
}

/// Java's `PasswordRequest`: `temporaryPassword` `@NotBlank @Size(max = 128)`.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PasswordBody {
    temporary_password: Option<String>,
    reason: Option<String>,
}

async fn reset_password(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(user): PathParam<Uuid>,
    Body(body): Body<PasswordBody>,
) -> Result<StatusCode, ApiProblem> {
    let mut errors = Vec::new();
    not_blank(&mut errors, "temporaryPassword", body.temporary_password.as_deref(), 128);
    if !errors.is_empty() {
        return Err(Problem::validation_failed(errors).into());
    }
    let reason = admin_users::required_reason(body.reason.as_deref())?;
    let now = now();
    let mut tx = state.pool.begin().await?;
    let temporary = body.temporary_password.as_deref();
    let line = admin_users::reset_password(&mut tx, &state.redis, me.0, user, temporary, &reason, now)
        .await
        .map_err(problem)?;
    write(&mut tx, me.0, line, now).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Default, Deserialize)]
struct ReasonBody {
    reason: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct ReasonParams {
    reason: Option<String>,
}

/// #1251: the body's reason, else `?reason=` (for one release more).
fn reason_of(body: Option<ReasonBody>, params: ReasonParams) -> Result<String, ApiProblem> {
    let from_body = body.and_then(|b| b.reason).filter(|r| !r.trim().is_empty());
    admin_users::required_reason(from_body.or(params.reason).as_deref())
}

async fn revoke_tokens(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(user): PathParam<Uuid>,
    Params(params): Params<ReasonParams>,
    Body(body): Body<Option<ReasonBody>>,
) -> Result<StatusCode, ApiProblem> {
    let reason = reason_of(body, params)?;
    let now = now();
    let mut tx = state.pool.begin().await?;
    let line = admin_users::revoke_tokens(&mut tx, user, &reason, now).await?;
    write(&mut tx, me.0, line, now).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn reset_two_factor(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(user): PathParam<Uuid>,
    Params(params): Params<ReasonParams>,
    Body(body): Body<Option<ReasonBody>>,
) -> Result<StatusCode, ApiProblem> {
    let reason = reason_of(body, params)?;
    let now = now();
    let mut tx = state.pool.begin().await?;
    let line = admin_users::reset_two_factor(&mut tx, &state.redis, me.0, user, &reason, now).await.map_err(problem)?;
    write(&mut tx, me.0, line, now).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails_are_checked_as_loosely_as_hibernate_s() {
        assert!(well_formed_email(""));
        assert!(well_formed_email("ana@example.org"));
        assert!(!well_formed_email("ana"));
        assert!(!well_formed_email("ana @example.org"));
        assert!(!well_formed_email("ana@"));
    }
}
