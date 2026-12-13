//! What finishing means (Java's `GoalAchievements`, E36-S03): milestone markers, finished goals (recorded once, so an
//! undo and redo never repeats them), and badges per club:
//! - `FIRST_FINISH`: your first finished goal in the club; `FINISHER`: five;
//! - `EARLY_BIRD`: finishing (your part of) a goal at least 3 days before its last due date;
//! - `STREAK_7`/`_30`/`_100`: a challenge's current streak reaching that many periods.
//!
//! Shared goals credit everyone who ticked one of their items. Runs in the caller's transaction, and raises its events
//! there (the outbox), so they're sent only if the tick is kept.

use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::days;
use crate::events::{self, Finished, MilestoneReached};
use crate::goals::{Goal, Item};

const FINISHER_GOALS: i64 = 5;
const EARLY_DAYS: i64 = 3;
const STREAK_TIERS: [(i32, &str); 3] = [(7, "STREAK_7"), (30, "STREAK_30"), (100, "STREAK_100")];

/// After `by` ticked `item` done.
pub(crate) async fn item_done(
    conn: &mut PgConnection,
    goal: &Goal,
    item: &Item,
    by: Uuid,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let shared = goal.progress == "SHARED";
    if goal.kind == "MILESTONES" {
        let mark_for = if shared { Uuid::nil() } else { by }; // shared: once for the club
        let marked = sqlx::query!(
            "INSERT INTO goals.milestone_marks (item_id, user_id, at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
            item.id,
            mark_for,
            now
        )
        .execute(&mut *conn)
        .await?
        .rows_affected();
        if marked == 1 {
            let event = MilestoneReached {
                club_id: goal.club_id,
                goal_id: goal.id,
                goal_title: goal.title.clone(),
                thread_post_id: goal.thread_post_id,
                item_id: item.id,
                item_title: item.title.clone(),
                by,
                shared,
                at: now,
            };
            events::raise(conn, events::MILESTONE_REACHED, &event).await?;
        }
    }
    let finished = if shared {
        sqlx::query_scalar!("SELECT bool_and(done_at IS NOT NULL) FROM goals.items WHERE goal_id = $1", goal.id)
            .fetch_one(&mut *conn)
            .await?
    } else {
        sqlx::query_scalar!(
            "SELECT count(*) = (SELECT count(*) FROM goals.items WHERE goal_id = $1) FROM goals.progress p
             JOIN goals.items i ON i.id = p.item_id WHERE i.goal_id = $1 AND p.user_id = $2",
            goal.id,
            by
        )
        .fetch_one(&mut *conn)
        .await?
    };
    if finished != Some(true) {
        return Ok(());
    }
    let credited: Vec<Uuid> = if shared {
        sqlx::query_scalar!(
            r#"SELECT DISTINCT done_by AS "done_by!" FROM goals.items WHERE goal_id = $1 AND done_by IS NOT NULL"#,
            goal.id
        )
        .fetch_all(&mut *conn)
        .await?
    } else {
        vec![by]
    };
    let last_due = sqlx::query_scalar!("SELECT max(due_on) FROM goals.items WHERE goal_id = $1", goal.id)
        .fetch_one(&mut *conn)
        .await?;
    let today = days::club_day(now);
    let mut any_new = false;
    for person in credited {
        let added = sqlx::query!(
            "INSERT INTO goals.finishes (goal_id, user_id, finished_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
            goal.id,
            person,
            now
        )
        .execute(&mut *conn)
        .await?
        .rows_affected();
        if added == 0 {
            continue;
        }
        any_new = true;
        let finished_here = sqlx::query_scalar!(
            r#"SELECT count(*) AS "n!" FROM goals.finishes f JOIN goals.goals g ON g.id = f.goal_id
               WHERE f.user_id = $1 AND g.club_id = $2"#,
            person,
            goal.club_id
        )
        .fetch_one(&mut *conn)
        .await?;
        award(conn, person, goal.club_id, "FIRST_FINISH", goal.id, now).await?;
        if finished_here >= FINISHER_GOALS {
            award(conn, person, goal.club_id, "FINISHER", goal.id, now).await?;
        }
        if last_due.is_some_and(|due| days::days_between(today, due) >= EARLY_DAYS) {
            award(conn, person, goal.club_id, "EARLY_BIRD", goal.id, now).await?;
        }
        if goal.announce_finish && !shared && chose_to_announce(conn, goal.id, person).await? {
            announce(conn, goal, person, false, now).await?;
        }
    }
    if goal.announce_finish && shared && any_new && chose_to_announce(conn, goal.id, by).await? {
        announce(conn, goal, by, true, now).await?;
    }
    Ok(())
}

/// #1097 (CG-6): whether this member turned on "Announce my finishes" for the goal. The goal's own switch only allows.
async fn chose_to_announce(conn: &mut PgConnection, goal: Uuid, person: Uuid) -> Result<bool, sqlx::Error> {
    Ok(sqlx::query_scalar!(
        "SELECT announce_finishes FROM goals.joins WHERE goal_id = $1 AND user_id = $2",
        goal,
        person
    )
    .fetch_optional(&mut *conn)
    .await?
    .unwrap_or(false))
}

/// A finish for the club's chat (Java's `GoalChatAnnouncements` posts it once per goal and person).
pub(crate) async fn announce(
    conn: &mut PgConnection,
    goal: &Goal,
    by: Uuid,
    shared: bool,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    events::raise(conn, events::FINISHED, &finished_event(goal, by, shared, now)).await
}

fn finished_event(goal: &Goal, by: Uuid, shared: bool, at: OffsetDateTime) -> Finished {
    Finished { club_id: goal.club_id, goal_id: goal.id, goal_title: goal.title.clone(), by, shared, at }
}

/// After a check-in: the streak badges for the tiers reached.
pub(crate) async fn checked_in(
    conn: &mut PgConnection,
    club: Uuid,
    goal: Uuid,
    person: Uuid,
    current_streak: i32,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    for (tier, kind) in STREAK_TIERS {
        if current_streak >= tier {
            award(conn, person, club, kind, goal, now).await?;
        }
    }
    Ok(())
}

async fn award(
    conn: &mut PgConnection,
    person: Uuid,
    club: Uuid,
    kind: &str,
    goal: Uuid,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "INSERT INTO goals.badges (user_id, club_id, kind, earned_at, goal_id) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT DO NOTHING",
        person,
        club,
        kind,
        now,
        goal
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}
