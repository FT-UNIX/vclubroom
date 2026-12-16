//! Moderation (ARCHITECTURE.md §1). Moved from Java in E61-S06: the community rules (Java's `CommunityRules`) and the
//! community's moderators (`ModerationService`'s appointments); in #598 F3, reports ([`reports`]). Moderators removing
//! community posts and room messages move with the Community: until then Java keeps them, and asks the same table who
//! moderates.

pub mod moderators;
pub mod removals;
pub mod reports;
pub mod rules;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use clubs::Actor;
use domain::problem::Problem;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, PathParam};
use time::OffsetDateTime;
use uuid::Uuid;

/// Why moderation said no: Java's codes, statuses and words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    RulesNotFound,
    VersionNotFound,
    RulesEmpty,
    RulesTooLong,
    NoteTooLong,
    NoteRequired,
    RulesChanged,
    RulesUnchanged,
    UserNotFound,
    NotAModerator,
    PostNotFound,
    /// Someone not an admin removing an admin's content: they report it instead (#1215, MO-9).
    AdminsContent,
    /// A removal's reason or note too long.
    Why(notify::removal::TooLong),
    /// #1080: a restore of something that isn't removed (or that its author deleted).
    NotRemoved,
    /// #1080 (MO-14): a moderator restoring past their Undo.
    NotAnAdmin,
    /// #1080: an admin's restore without a reason, or with one too long.
    ReasonRequired,
    ReasonTooLong,
    /// #1080 (MO-14): removed more than 90 days ago, so its words are gone.
    RestoreExpired,
}

impl Refusal {
    #[must_use]
    pub fn problem(self) -> Problem {
        let (status, code, detail) = match self {
            Self::Why(too_long) => return too_long.problem(), // its own codes and words (notify::removal)
            Self::RulesNotFound => (404, "RULES_NOT_FOUND", "There are no rules yet."),
            Self::VersionNotFound => (404, "RULES_VERSION_NOT_FOUND", "This version of the rules isn't available."),
            Self::RulesEmpty => (400, "RULES_EMPTY", "The rules can't be empty."),
            Self::RulesTooLong => (400, "RULES_TOO_LONG", "The rules can be up to 20000 characters."),
            Self::NoteTooLong => (400, "RULES_NOTE_TOO_LONG", "The note can be up to 300 characters."),
            Self::NoteRequired => {
                (400, "RULES_NOTE_REQUIRED", "Say what changed, so the notice tells people something.")
            }
            Self::RulesChanged => (409, "RULES_CHANGED", "Someone updated the rules since you opened them."),
            Self::RulesUnchanged => (400, "RULES_UNCHANGED", "Nothing changed: edit the rules first."),
            Self::UserNotFound => (404, "USER_NOT_FOUND", "Nobody has that login."),
            Self::NotAModerator => (403, "NOT_A_COMMUNITY_MODERATOR", "Only community moderators can remove this."),
            Self::PostNotFound => (404, "COMMUNITY_POST_NOT_FOUND", "This post isn't available."),
            Self::NotRemoved => (409, "NOT_REMOVED", "Someone already restored this post."),
            Self::NotAnAdmin => (403, "NOT_AN_ADMIN", "Only Clubroom admins can restore a post."),
            Self::ReasonRequired => (400, "REASON_REQUIRED", "Add a reason. It goes in the audit log."),
            Self::ReasonTooLong => (400, "REASON_TOO_LONG", "Use 500 characters or fewer for the reason."),
            Self::RestoreExpired => {
                (409, "RESTORE_EXPIRED", "It's been more than 90 days, so this post can't be restored.")
            }
            Self::AdminsContent => (
                403,
                "CANNOT_REMOVE_ADMIN_CONTENT",
                "Only admins can remove an admin's posts. Report it and an admin will look at it.",
            ),
        };
        Problem::new(status, code, detail)
    }
}

impl From<notify::removal::TooLong> for Error {
    fn from(e: notify::removal::TooLong) -> Self {
        Self::Refused(Refusal::Why(e))
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl From<Refusal> for Error {
    fn from(r: Refusal) -> Self {
        Self::Refused(r)
    }
}

impl From<Error> for ApiProblem {
    fn from(e: Error) -> Self {
        match e {
            Error::Db(e) => e.into(),
            Error::Refused(r) => r.problem().into(),
        }
    }
}

/// The public role's: the rules anyone reads at /rules (micro-cached by nginx, as every public route).
pub fn public_routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().public_get("/api/public/community-rules", current_rules)
}

/// The api role's. The admin console's routes are for admins only at the edge, as Java's /api/admin/**; whether I
/// moderate is for the app's own sessions, as Java's `NOT_FOR_TOKENS` /api/community/**.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .put("/api/admin/community-rules", Access::Admin, publish_rules)
        .get("/api/admin/community-rules/versions", Access::Admin, rule_versions)
        .get("/api/admin/community-rules/versions/{version}", Access::Admin, rule_version)
        .get("/api/community/moderation", Access::SessionOnly, my_moderation)
        .post("/api/community/posts/{postId}/remove", Access::SessionOnly, remove_post)
        .post("/api/community/posts/{postId}/restore", Access::SessionOnly, restore_post)
        .get("/api/admin/community/moderators", Access::Admin, list_moderators)
        .put("/api/admin/community/moderators/{login}", Access::Admin, appoint)
        // Java names this segment {userId} for DELETE; axum takes one name per segment.
        .delete("/api/admin/community/moderators/{login}", Access::Admin, dismiss)
        .merge(reports::http::routes())
}

type Answer<T> = Result<Json<T>, ApiProblem>;

async fn current_rules(State(state): State<AppState>) -> Answer<rules::Current> {
    Ok(Json(rules::current(&state.pool).await?))
}

async fn rule_versions(State(state): State<AppState>) -> Answer<Vec<rules::VersionSummary>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(rules::history(&mut conn).await?))
}

async fn rule_version(State(state): State<AppState>, PathParam(version): PathParam<i32>) -> Answer<rules::Version> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(rules::version(&mut conn, version).await?))
}

async fn publish_rules(
    State(state): State<AppState>,
    actor: Actor,
    Body(request): Body<Option<rules::PublishRequest>>,
) -> Answer<rules::Current> {
    let request = request.unwrap_or_default();
    request.validate()?;
    let mut tx = state.pool.begin().await?;
    let current = rules::publish(&mut tx, actor, request, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(current))
}

#[derive(serde::Serialize)]
struct MyModeration {
    moderator: bool,
}

async fn my_moderation(State(state): State<AppState>, actor: Actor) -> Answer<MyModeration> {
    Ok(Json(MyModeration { moderator: moderators::is_moderator(&state.pool, actor).await? }))
}

async fn list_moderators(State(state): State<AppState>) -> Answer<Vec<moderators::ModeratorView>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(moderators::list(&mut conn).await?))
}

async fn appoint(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(login): PathParam<String>,
) -> Answer<moderators::ModeratorView> {
    let mut tx = state.pool.begin().await?;
    let appointed = moderators::appoint(&mut tx, actor, &login, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(appointed))
}

async fn dismiss(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(user): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    moderators::dismiss(&mut tx, actor, user, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Why, from an optional body: the app's Remove button sent none before #1185.
fn why(body: &[u8]) -> Result<notify::removal::Why, ApiProblem> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(notify::removal::Why::default());
    }
    let why: Option<notify::removal::Why> = serde_json::from_slice(body).map_err(|e| {
        tracing::debug!(error = %e, "a removal body that doesn't parse");
        ApiProblem::from(Problem::new(400, "MALFORMED_REQUEST", "The request body isn't what this takes."))
    })?;
    Ok(why.unwrap_or_default().checked().map_err(Error::from)?)
}

#[derive(Debug, Default, serde::Deserialize)]
struct RestoreRequest {
    reason: Option<String>,
}

/// #1080 (MO-14): the remover's Undo (within 10 s), or an admin's restore with a reason.
async fn restore_post(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
    body: axum::body::Bytes,
) -> Result<StatusCode, ApiProblem> {
    let request: RestoreRequest = if body.iter().all(u8::is_ascii_whitespace) {
        RestoreRequest::default()
    } else {
        serde_json::from_slice(&body).map_err(|e| {
            tracing::debug!(error = %e, "a restore body that doesn't parse");
            ApiProblem::from(Problem::new(400, "MALFORMED_REQUEST", "The request body isn't what this takes."))
        })?
    };
    let mut tx = state.pool.begin().await?;
    removals::restore_post(&mut tx, actor, id, request.reason.as_deref(), OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_post(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
    body: axum::body::Bytes,
) -> Result<StatusCode, ApiProblem> {
    let why = why(&body)?;
    let mut tx = state.pool.begin().await?;
    let removal = removals::post(&mut tx, actor, id, &why, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    match removal.problem() {
        Some(problem) => Err(problem.into()),
        None => Ok(StatusCode::NO_CONTENT),
    }
}
