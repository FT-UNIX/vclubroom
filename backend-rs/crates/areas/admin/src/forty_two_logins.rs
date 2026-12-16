//! Admin › Settings › "42 logins on profiles" (#597 A; Java's `AdminPlatformSettingsController`, U-15): SHOWN or
//! HIDDEN, with a reason (#496, F384-7, checked before anything changes), audited when the mode changes. The switch's
//! rules are `identity::names`'s.

use axum::Json;
use axum::extract::State;
use domain::problem::Problem;
use identity::names;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, Me};
use serde::{Deserialize, Serialize};
use serde_json::json;
use time::OffsetDateTime;

use crate::audit::{self, Entry};

/// A reason's most UTF-16 units (Java's `AuditReasons.MAX`).
pub const REASON_MAX: usize = 500;

/// These routes: administrators only (`/api/admin/**`).
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().get("/api/admin/settings/forty-two-logins", Access::Admin, get).put(
        "/api/admin/settings/forty-two-logins",
        Access::Admin,
        change,
    )
}

/// Java's `AuditReasons.require`: stripped, present, and at most [`REASON_MAX`] UTF-16 units.
fn required_reason(reason: Option<&str>) -> Result<String, ApiProblem> {
    let Some(reason) = reason.map(domain::text::java_strip).filter(|r| !r.is_empty()) else {
        return Err(Problem::new(400, "REASON_REQUIRED", "Add a reason. It goes in the audit log.").into());
    };
    if domain::text::java_len(reason) > REASON_MAX {
        let words = format!("Use {REASON_MAX} characters or fewer for the reason.");
        return Err(Problem::new(400, "REASON_TOO_LONG", words).into());
    }
    Ok(reason.to_owned())
}

fn problem(e: names::Error) -> ApiProblem {
    match e {
        names::Error::Db(e) => e.into(),
        names::Error::Refused(r) => r.problem().into(),
    }
}

/// toRename: how many get a made-up name if logins are hidden now (for the confirm dialog).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FortyTwoLogins {
    mode: String,
    to_rename: i64,
}

async fn get(State(state): State<AppState>, _admin: Me) -> Result<Json<FortyTwoLogins>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    let mode = names::mode(&mut conn).await?;
    let to_rename = names::to_rename(&mut conn).await?;
    Ok(Json(FortyTwoLogins { mode, to_rename }))
}

#[derive(Debug, Default, Deserialize)]
struct SwitchBody {
    mode: Option<String>,
    reason: Option<String>,
}

#[derive(Debug, Serialize)]
struct Switched {
    mode: String,
    affected: i64,
}

async fn change(
    State(state): State<AppState>,
    Me(admin): Me,
    Body(body): Body<Option<SwitchBody>>,
) -> Result<Json<Switched>, ApiProblem> {
    let body = body.unwrap_or_default();
    let reason = required_reason(body.reason.as_deref())?;
    let now = OffsetDateTime::now_utc();
    let mut tx = state.pool.begin().await?;
    let before = names::mode(&mut tx).await?;
    let (after, affected) = names::switch_to(&mut tx, body.mode.as_deref(), now).await.map_err(problem)?;
    if before != after {
        let entry = Entry {
            actor: admin.0,
            action: if after == names::SHOWN { "FT_LOGINS_SHOWN" } else { "FT_LOGINS_HIDDEN" },
            target_type: "PLATFORM",
            target_id: "ft_logins_on_profiles".to_owned(),
            label: None,
            details: json!({ "reason": reason, "affected": affected.to_string() }),
        };
        audit::record(&mut tx, entry, now).await?;
    }
    tx.commit().await?;
    Ok(Json(Switched { mode: after, affected }))
}
