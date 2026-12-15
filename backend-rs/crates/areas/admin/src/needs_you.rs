//! #1251 (AC-14 AR-1, AR-2): what's waiting for an admin, one count per kind, in AR-1's order. Moved from Java's
//! `NeedsYouService` in #598 F1, with its queries: read straight from each area's tables, as a count needs no area's
//! rules. The rail, Overview, phones and the bell's admin notices all read these, so they never disagree.

use axum::Json;
use axum::extract::State;
use platform::AppState;
use platform::db::PgPool;
use platform::http::{Access, ApiProblem, ApiRoutes, Me};
use serde::Serialize;
use time::OffsetDateTime;
use uuid::Uuid;

/// U-182 A: "We usually answer within 2 days"; a request waiting longer than this needs an admin.
pub const WAITING: time::Duration = time::Duration::days(1);

/// The api role's: admins only, as Java's /api/admin/**.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().get("/api/admin/needs-you", Access::Admin, route)
}

/// Java's `NeedsYou`, its fields in its order. A kind with nothing waiting is 0.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NeedsYou {
    /// Open reports, one per reported thing (MO-13), leaving out MO-9's rows about the viewer.
    pub reports: i64,
    /// Reviews of moderation decisions (MO-11): 0 until they exist (#1216).
    pub reviews: i64,
    pub club_approvals: i64,
    pub revivals: i64,
    /// Active clubs with no enabled owner.
    pub no_owner: i64,
    /// "Offer to run" requests for those clubs: 0 until they exist (U-245, U-246).
    pub offers: i64,
    /// Open "Can't log in" requests from people who lost access to 42 (UXW-35): shown at once.
    pub locked_out: i64,
    /// Help requests waiting for an answer over a day (U-182 A), never the locked-out ones.
    pub help_waiting: i64,
    /// Accounts marked for deletion due within 7 days: 0 until the marker exists (AW-9).
    pub deletions_due: i64,
}

/// The counts for `viewer`, as of `now`.
///
/// # Errors
/// The database's.
pub async fn of(pool: &PgPool, viewer: Uuid, now: OffsetDateTime) -> Result<NeedsYou, sqlx::Error> {
    let mut tx = pool.begin().await?;
    // MO-9: never your own; Community has moderators.
    let reports = sqlx::query_scalar!(
        r#"SELECT count(DISTINCT (target_type, target_id)) AS "n!" FROM report.reports
           WHERE status = 'OPEN' AND target_type NOT IN ('COMMUNITY_POST', 'ROOM_MESSAGE')
             AND target_author_id IS DISTINCT FROM $1"#,
        viewer,
    )
    .fetch_one(&mut *tx)
    .await?;
    let club_approvals =
        sqlx::query_scalar!(r#"SELECT count(*) AS "n!" FROM club.clubs WHERE status = 'PENDING_APPROVAL'"#)
            .fetch_one(&mut *tx)
            .await?;
    let revivals =
        sqlx::query_scalar!(r#"SELECT count(*) AS "n!" FROM club.revival_requests WHERE status = 'PENDING'"#)
            .fetch_one(&mut *tx)
            .await?;
    // As Java's ClubOwnerDirectory.
    let no_owner = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM club.clubs c WHERE c.status = 'ACTIVE' AND NOT EXISTS (
               SELECT 1 FROM membership.club_roles r
               JOIN membership.membership_roles mr ON mr.role_id = r.id
               JOIN membership.memberships m ON m.id = mr.membership_id AND m.status = 'ACTIVE'
               WHERE r.club_id = c.id AND r.system_role = 'OWNER'
                 AND m.user_id NOT IN (SELECT user_id FROM membership.disabled_accounts))"#
    )
    .fetch_one(&mut *tx)
    .await?;
    let locked_out = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM support.tickets WHERE type = 'CANT_LOG_IN' AND cant_log_in_reason = 'LOST_42'
             AND status NOT IN ('RESOLVED', 'DECLINED', 'DUPLICATE')"#
    )
    .fetch_one(&mut *tx)
    .await?;
    // A locked-out request counts once, there.
    let help_waiting = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM support.tickets WHERE status IN ('RECEIVED', 'OPEN') AND updated_at < $1
             AND NOT (type = 'CANT_LOG_IN' AND cant_log_in_reason IS NOT DISTINCT FROM 'LOST_42')"#,
        now - WAITING,
    )
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(NeedsYou { reports, club_approvals, revivals, no_owner, locked_out, help_waiting, ..NeedsYou::default() })
}

async fn route(State(state): State<AppState>, Me(me): Me) -> Result<Json<NeedsYou>, ApiProblem> {
    Ok(Json(of(&state.pool, me.0, OffsetDateTime::now_utc()).await?))
}
