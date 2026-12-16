//! GET /api/me (#597 C2, B2; Java's `MeController.me` and `UserDirectoryService.me`): who I am, as the app reads it
//! after signing in. Also for someone still on a temporary password (Java's `PasswordChangeFilter.allowed`).

use axum::Json;
use axum::extract::State;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Me, MeChangingPassword, RequestContext, Scope};
use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{sessions, two_factor};

/// The release whose first start shows the update card (#1610, U-321; Java's `UserDirectoryService.CARD_RELEASE`).
const CARD_RELEASE: &str = "1.5";

/// Java's `MeResponse`, field for field (nulls written, as Java's are).
#[allow(clippy::struct_excessive_bools)] // the app reads each flag by name, as Java sends them
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeResponse {
    pub id: Uuid,
    /// The Clubroom name (Java's `login`, for the app's sake).
    pub login: String,
    pub display_name: String,
    pub email: Option<String>,
    pub avatar_url: Option<String>,
    pub provider: String,
    pub admin: bool,
    /// An administrator without a second factor: no administrator rights until they set one up (E23-S03).
    pub two_factor_setup_required: bool,
    pub welcome_pending: bool,
    pub forty_two_login: Option<String>,
    pub password_change_required: bool,
    /// #1338: the first admin's next setup step (`ACCOUNT`, `TWO_FACTOR`), or none; #1720: an admin's own, so never
    /// sent to anyone who isn't one.
    pub admin_setup: Option<String>,
    /// #1338: the only active admin (Java's: admin, active, and the active admins are just them).
    pub sole_admin: bool,
    /// #1338: an email they've confirmed (an address, and a confirmation of it).
    pub email_confirmed: bool,
    /// #1610 (U-321): made before 1.5 first started, once it has, until dismissed.
    pub update_card_due: bool,
    /// #1610: ONLY a carried-over login's end (the cut-over + 7 days); never a personal idle or absolute end.
    #[serde(with = "platform::instant::option")]
    pub session_ends_at: Option<OffsetDateTime>,
}

/// Me, as Java builds it; none for an account that isn't there.
///
/// # Errors
/// The database's.
pub async fn of(
    conn: &mut PgConnection,
    user: Uuid,
    session_started: Option<OffsetDateTime>,
    cutover: Option<OffsetDateTime>,
    now: OffsetDateTime,
) -> Result<Option<MeResponse>, sqlx::Error> {
    let Some(u) = sqlx::query!(
        r#"SELECT id, handle, display_name, email, avatar_url, auth_provider, platform_role, welcome_pending, ft_login,
                  password_must_change, update_card_dismissed_at, created_at, status, admin_setup, email_confirmed_at
             FROM identity.users WHERE id = $1"#,
        user
    )
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(None);
    };
    let admin = u.platform_role == "ADMIN";
    let sole_admin = admin
        && u.status == "ACTIVE"
        && sqlx::query_scalar!(
            r#"SELECT NOT EXISTS (SELECT 1 FROM identity.users
                                   WHERE platform_role = 'ADMIN' AND status = 'ACTIVE' AND id <> $1) AS "alone!""#,
            user
        )
        .fetch_one(&mut *conn)
        .await?;
    let setup_required =
        admin && two_factor::admin_needs_setup(conn, two_factor::settings().admins_must(), user).await?;
    let first_started: Option<OffsetDateTime> =
        sqlx::query_scalar!("SELECT first_started_at FROM identity.release_starts WHERE release = $1", CARD_RELEASE)
            .fetch_optional(&mut *conn)
            .await?;
    let update_card_due =
        u.update_card_dismissed_at.is_none() && first_started.is_some_and(|at| now >= at && u.created_at < at);
    // Java's Cutover.sessionEndsAt: the cut-over + 7 days, once it has passed, for a login that started before it
    let session_ends_at = cutover
        .filter(|at| now >= *at && session_started.is_some_and(|started| started < *at))
        .map(|at| at + sessions::CARRY);
    let email_confirmed = u.email.is_some() && u.email_confirmed_at.is_some();
    Ok(Some(MeResponse {
        id: u.id,
        login: u.handle,
        display_name: u.display_name,
        email: u.email,
        avatar_url: u.avatar_url,
        provider: u.auth_provider,
        admin,
        two_factor_setup_required: setup_required,
        welcome_pending: u.welcome_pending,
        forty_two_login: u.ft_login,
        password_change_required: u.password_must_change,
        admin_setup: u.admin_setup.filter(|_| admin),
        sole_admin,
        email_confirmed,
        update_card_due,
        session_ends_at,
    }))
}

/// The start of the Rust session the sign-in check named (`rs:<hash>`), if it is one.
async fn started(state: &AppState, context: Option<&RequestContext>) -> Option<OffsetDateTime> {
    let id = context.and_then(|c| c.session.id.as_deref())?;
    let hash = id.strip_prefix("rs:")?;
    let fields: std::collections::HashMap<String, String> = redis::cmd("HGETALL")
        .arg(crate::revocation::keys::rust_session(hash))
        .query_async(&mut state.redis.clone())
        .await
        .ok()?;
    fields.get("started").and_then(|s| sessions::parse_instant(s))
}

async fn me(
    State(state): State<AppState>,
    MeChangingPassword(me): MeChangingPassword,
    context: Option<axum::Extension<RequestContext>>,
) -> Result<Json<MeResponse>, ApiProblem> {
    let started = started(&state, context.as_deref()).await;
    let mut conn = state.pool.acquire().await?;
    let now = OffsetDateTime::now_utc();
    of(&mut conn, me.0, started, sessions::cutover(), now)
        .await?
        .map(Json)
        .ok_or_else(|| domain::problem::Problem::new(404, "USER_NOT_FOUND", "We couldn't find that person.").into())
}

/// GET /api/me: the profile area for tokens (Java's `ApiScopes`), and allowed on a temporary password.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().get("/api/me", Access::ScopeWhileChangingPassword(Scope::ProfileRead), me).post(
        "/api/me/update-card/dismiss",
        Access::SessionOnly,
        dismiss_update_card_route,
    )
}

/// #1236 RD-5 (AN-3), as Java's `User::dismissUpdateCard`: the "Clubroom has been updated" card's Dismiss, kept once
/// (a second press keeps the first moment). See what's new doesn't dismiss it.
///
/// # Errors
/// The database's.
pub async fn dismiss_update_card(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE identity.users SET update_card_dismissed_at = $2, version = version + 1 WHERE id = $1 AND update_card_dismissed_at IS NULL",
        user,
        now
    )
    .execute(conn)
    .await?;
    Ok(())
}

async fn dismiss_update_card_route(
    State(state): State<AppState>,
    Me(me): Me,
) -> Result<axum::http::StatusCode, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    dismiss_update_card(&mut conn, me.0, OffsetDateTime::now_utc()).await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}
