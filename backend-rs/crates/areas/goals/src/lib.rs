//! Goals (ARCHITECTURE.md §1): club goals with milestones or checklists, personal or shared progress, challenges with
//! streaks, their calendar and Today strip, leaderboards and badges. Moved from Java in E61-S06.

pub mod achievements;
pub mod badges;
pub mod calendar;
pub mod days;
pub mod events;
pub mod goals;
pub mod http;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use clubs::Actor;
use domain::problem::Problem;
use platform::AppState;
use platform::http::{ApiProblem, ApiRoutes, Body, Me, Params, PathParam, Scope, bad_parameter};
use time::{Date, OffsetDateTime};
use uuid::Uuid;

/// Why goals said no: Java's codes, statuses and words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    GoalNotFound,
    ItemNotFound,
    ClubNotFound,
    MembersOnly,
    ClubNotActive,
    Ended,
    Title,
    KindInvalid,
    CadenceInvalid,
    ProgressInvalid,
    Items,
    ItemTitle,
    Description,
    NotAChallenge,
    JoinFirst,
    LeaderboardChallengesOnly,
    LeaderboardOff,
    NotJoined,
    /// A goal that isn't a challenge (the design lead's words for it).
    GoalNotJoined,
    /// #1097: the goal's managers don't allow finishes in chat: the club's name.
    AnnounceOff(String),
    /// #1097: Share needs a finish to share.
    NotFinished,
}

impl Refusal {
    #[must_use]
    pub fn problem(self) -> Problem {
        let (status, code, detail) = match self {
            Self::GoalNotFound => (404, "GOAL_NOT_FOUND", "This goal isn't available."),
            Self::ItemNotFound => (404, "GOAL_ITEM_NOT_FOUND", "This goal item isn't available."),
            Self::ClubNotFound => (404, "CLUB_NOT_FOUND", "This club isn't available."),
            Self::MembersOnly => (403, "GOALS_MEMBERS_ONLY", "Only the club's members see its goals."),
            Self::ClubNotActive => (422, "CLUB_NOT_ACTIVE", "This club is archived: its goals can't change."),
            Self::Ended => (422, "GOAL_ENDED", "This goal has ended."),
            Self::Title => (400, "GOAL_TITLE", "A goal needs a title of up to 120 characters."),
            Self::KindInvalid => {
                (400, "GOAL_KIND_INVALID", "Pick what kind of goal this is: milestones, a checklist or a challenge.")
            }
            Self::CadenceInvalid => {
                (400, "GOAL_CADENCE_INVALID", "Pick how often people check in: every day or every week.")
            }
            Self::ProgressInvalid => (400, "GOAL_PROGRESS_INVALID", "Progress is personal or shared."),
            Self::Items => (400, "GOAL_ITEMS", "A goal has 1 to 50 items."),
            Self::ItemTitle => (400, "GOAL_ITEM_TITLE", "Each item needs a title of up to 160 characters."),
            Self::Description => (400, "GOAL_DESCRIPTION", "A description has up to 1000 characters."),
            Self::NotAChallenge => (422, "GOAL_NOT_A_CHALLENGE", "Only challenges have check-ins."),
            Self::JoinFirst => (403, "GOAL_JOIN_FIRST", "Join this goal to tick its items."),
            Self::LeaderboardChallengesOnly => {
                (400, "GOAL_LEADERBOARD_CHALLENGES_ONLY", "Only challenges can have a leaderboard.")
            }
            Self::LeaderboardOff => (422, "GOAL_LEADERBOARD_OFF", "This challenge has no leaderboard."),
            Self::NotJoined => (422, "GOAL_NOT_JOINED", "Join this challenge first."),
            Self::GoalNotJoined => (422, "GOAL_NOT_JOINED", "Join this goal first."),
            Self::AnnounceOff(club) => {
                let club = if club.is_empty() { "This club" } else { club.as_str() };
                return Problem::new(
                    422,
                    "GOAL_ANNOUNCE_OFF",
                    format!("{club} doesn't share finishes in chat any more."),
                );
            }
            Self::NotFinished => (422, "GOAL_NOT_FINISHED", "You haven't finished this goal yet."),
        };
        Problem::new(status, code, detail)
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
    /// #1518: the discussion thread isn't one of this club's posts that the manager reads; the club's name.
    ThreadInvalid(String),
    /// 403 `PERMISSION_DENIED` without Manage goals, in the person's words (#1768): the club's name.
    PermissionDenied(String),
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
            Error::PermissionDenied(club) => clubs::denied("GOALS_MANAGE", &club).into(),
            Error::ThreadInvalid(club) => {
                Problem::new(400, "THREAD_INVALID", format!("That post isn't in {club}. Pick one of {club}'s posts."))
                    .into()
            }
        }
    }
}

/// This area's routes: the clubs area for tokens, except someone's badges, which Java's first matching rule puts in
/// the profile area.
pub fn routes() -> ApiRoutes<AppState> {
    use Scope::{ClubsRead, ClubsWrite, ProfileRead};
    ApiRoutes::new()
        .get("/api/clubs/{clubId}/goals", ClubsRead, club_goals)
        .post("/api/clubs/{clubId}/goals", ClubsWrite, create_goal)
        .get("/api/goals/{goalId}", ClubsRead, goal)
        .patch("/api/goals/{goalId}", ClubsWrite, change_goal)
        .delete("/api/goals/{goalId}", ClubsWrite, delete_goal)
        .get("/api/goals/{goalId}/leaderboard", ClubsRead, leaderboard)
        .put("/api/goals/{goalId}/leaderboard/hidden", ClubsWrite, hide)
        .delete("/api/goals/{goalId}/leaderboard/hidden", ClubsWrite, show)
        .put("/api/goals/{goalId}/announce-finishes", ClubsWrite, announce_on)
        .delete("/api/goals/{goalId}/announce-finishes", ClubsWrite, announce_off)
        .post("/api/goals/{goalId}/finish/share", ClubsWrite, share_finish)
        .put("/api/goals/{goalId}/checkin", ClubsWrite, check_in)
        .delete("/api/goals/{goalId}/checkin", ClubsWrite, undo_check_in)
        .put("/api/goals/{goalId}/join", ClubsWrite, join)
        .delete("/api/goals/{goalId}/join", ClubsWrite, leave)
        .put("/api/goal-items/{itemId}/done", ClubsWrite, tick)
        .delete("/api/goal-items/{itemId}/done", ClubsWrite, untick)
        .get("/api/clubs/{clubId}/goal-deadlines", ClubsRead, club_deadlines)
        .get("/api/clubs/{clubId}/my-goal-progress", ClubsRead, my_goal_progress)
        .get("/api/me/goal-deadlines", ClubsRead, my_deadlines)
        .get("/api/me/goals/today", ClubsRead, today)
        .get("/api/users/{userId}/badges", ProfileRead, badges_of)
        .put("/api/me/badges/settings", ClubsWrite, badge_settings)
}

type Answer<T> = Result<Json<T>, ApiProblem>;

/// Spring's boolean parameter: true/false, on/off, yes/no, 1/0, any case.
fn flag(value: Option<&str>, name: &str) -> Result<bool, ApiProblem> {
    match value.map(str::to_ascii_lowercase).as_deref() {
        Some("true" | "on" | "yes" | "1") => Ok(true),
        None | Some("" | "false" | "off" | "no" | "0") => Ok(false),
        Some(other) => Err(bad_parameter(format!("{name}: {other:?} is not true or false."))),
    }
}

fn range(r: &http::Range) -> Result<(Date, Date), ApiProblem> {
    let parse = |name: &str, v: &str| {
        http::date::parse(v).ok_or_else(|| bad_parameter(format!("{name}: {v:?} is not a date.")))
    };
    Ok((parse("from", &r.from)?, parse("to", &r.to)?))
}

async fn club_goals(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Params(p): Params<http::Archived>,
) -> Answer<Vec<http::GoalView>> {
    let archived = flag(p.archived.as_deref(), "archived")?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(goals::of_club(&mut conn, actor, club, archived, OffsetDateTime::now_utc()).await?))
}

async fn create_goal(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Body(new): Body<Option<http::NewGoal>>,
) -> Result<(StatusCode, Json<http::GoalView>), ApiProblem> {
    let mut tx = state.pool.begin().await?;
    let view = goals::create(&mut tx, actor, club, new.unwrap_or_default(), OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view)))
}

async fn goal(State(state): State<AppState>, actor: Actor, PathParam(id): PathParam<Uuid>) -> Answer<http::GoalView> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(goals::get(&mut conn, actor, id, OffsetDateTime::now_utc()).await?))
}

async fn change_goal(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
    Body(change): Body<Option<http::GoalChange>>,
) -> Answer<http::GoalView> {
    let mut tx = state.pool.begin().await?;
    let view = goals::change(&mut tx, actor, id, change.unwrap_or_default(), OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn delete_goal(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    goals::delete(&mut tx, actor, id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn leaderboard(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Answer<http::Leaderboard> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(goals::leaderboard(&mut conn, actor, id, OffsetDateTime::now_utc()).await?))
}

async fn hide_or_show(state: &AppState, actor: Actor, id: Uuid, hide: bool) -> Answer<http::Leaderboard> {
    let mut tx = state.pool.begin().await?;
    let board = goals::hide_from_leaderboard(&mut tx, actor, id, hide, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(board))
}

async fn hide(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Answer<http::Leaderboard> {
    hide_or_show(&state, actor, id, true).await
}

async fn show(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Answer<http::Leaderboard> {
    hide_or_show(&state, actor, id, false).await
}

/// #1097 (CG-6): "Announce my finishes" on this goal, on or off; answers with the goal.
async fn announce(state: &AppState, actor: Actor, id: Uuid, on: bool) -> Answer<http::GoalView> {
    let mut tx = state.pool.begin().await?;
    let view = goals::announce_finishes(&mut tx, actor, id, on, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn announce_on(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Answer<http::GoalView> {
    announce(&state, actor, id, true).await
}

async fn announce_off(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Answer<http::GoalView> {
    announce(&state, actor, id, false).await
}

/// #1097 (CG-6): Share my finish of this goal in the club's chat, once (sharing again changes nothing).
async fn share_finish(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    goals::share_finish(&mut tx, actor, id, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// One of the toggles that answer with the goal: check in, join, tick.
#[derive(Clone, Copy)]
enum Toggle {
    CheckIn,
    Join,
    Tick,
}

async fn toggle(state: &AppState, actor: Actor, id: Uuid, which: Toggle, on: bool) -> Answer<http::GoalView> {
    let now = OffsetDateTime::now_utc();
    let mut tx = state.pool.begin().await?;
    let view = match which {
        Toggle::CheckIn => goals::check_in(&mut tx, actor, id, on, now).await?,
        Toggle::Join => goals::join(&mut tx, actor, id, on, now).await?,
        Toggle::Tick => goals::tick(&mut tx, actor, id, on, now).await?,
    };
    tx.commit().await?;
    Ok(Json(view))
}

async fn check_in(State(s): State<AppState>, actor: Actor, PathParam(id): PathParam<Uuid>) -> Answer<http::GoalView> {
    toggle(&s, actor, id, Toggle::CheckIn, true).await
}

async fn undo_check_in(
    State(s): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Answer<http::GoalView> {
    toggle(&s, actor, id, Toggle::CheckIn, false).await
}

async fn join(State(s): State<AppState>, actor: Actor, PathParam(id): PathParam<Uuid>) -> Answer<http::GoalView> {
    toggle(&s, actor, id, Toggle::Join, true).await
}

async fn leave(State(s): State<AppState>, actor: Actor, PathParam(id): PathParam<Uuid>) -> Answer<http::GoalView> {
    toggle(&s, actor, id, Toggle::Join, false).await
}

async fn tick(State(s): State<AppState>, actor: Actor, PathParam(id): PathParam<Uuid>) -> Answer<http::GoalView> {
    toggle(&s, actor, id, Toggle::Tick, true).await
}

async fn untick(State(s): State<AppState>, actor: Actor, PathParam(id): PathParam<Uuid>) -> Answer<http::GoalView> {
    toggle(&s, actor, id, Toggle::Tick, false).await
}

async fn club_deadlines(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Params(r): Params<http::Range>,
) -> Answer<Vec<http::Deadline>> {
    let (from, to) = range(&r)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(calendar::of_club(&mut conn, actor, club, from, to).await?))
}

async fn my_deadlines(
    State(state): State<AppState>,
    Me(me): Me,
    Params(r): Params<http::Range>,
) -> Answer<Vec<http::Deadline>> {
    let (from, to) = range(&r)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(calendar::mine(&mut conn, me.0, from, to).await?))
}

/// What leaving the club would remove from my goals (#985): zero for a club I have nothing in, or none at all.
async fn my_goal_progress(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(club): PathParam<Uuid>,
) -> Answer<http::MyGoalProgress> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(events::progress_in_club(&mut conn, me.0, club).await?))
}

async fn today(State(state): State<AppState>, Me(me): Me) -> Answer<Vec<http::TodayEntry>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(calendar::today(&mut conn, me.0, OffsetDateTime::now_utc()).await?))
}

async fn badges_of(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(user): PathParam<Uuid>,
) -> Answer<http::Badges> {
    let mut conn = state.pool.acquire().await?;
    // #1630 (PF-1): missing or merged away answer alike; a block doesn't hide a profile (U-152 A)
    if identity::profile_unavailable(&mut *conn, me.0, user).await? {
        return Err(Problem::new(404, "USER_NOT_FOUND", "This profile isn't available.").into());
    }
    Ok(Json(badges::of(&mut conn, me.0, user).await?))
}

async fn badge_settings(
    State(state): State<AppState>,
    Me(me): Me,
    Body(settings): Body<http::BadgeSettings>,
) -> Answer<http::Badges> {
    let mut tx = state.pool.begin().await?;
    let badges = badges::show(&mut tx, me.0, settings.shown.unwrap_or(false)).await?;
    tx.commit().await?;
    Ok(Json(badges))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn booleans_as_spring_reads_them() {
        assert!(flag(Some("TRUE"), "a").unwrap() && flag(Some("on"), "a").unwrap() && flag(Some("1"), "a").unwrap());
        assert!(!flag(None, "a").unwrap() && !flag(Some("no"), "a").unwrap());
        assert_eq!(flag(Some("maybe"), "a").unwrap_err().0.code, "INVALID_PARAMETER");
    }

    /// #1750: `GOAL_ANNOUNCE_OFF` names the club, or says "This club" when it has no name to give.
    #[test]
    fn announce_off_names_the_club_or_this_club() {
        let words = |club: &str| Refusal::AnnounceOff(club.to_owned()).problem().detail;
        assert_eq!(words("Robot Lab").as_deref(), Some("Robot Lab doesn't share finishes in chat any more."));
        assert_eq!(words("").as_deref(), Some("This club doesn't share finishes in chat any more."));
    }
}
