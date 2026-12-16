//! Goals' events (ARCHITECTURE.md §8). Raised for the Java backend while its listeners stay there: chat's announcement
//! of a finished goal and forum's marker in the goal's thread. The reminder of an item due tomorrow goes to notify
//! (E61-S08). Java's `GoalsBridge` turns each
//! row back into the Spring event those listeners take, so the payloads are those records' JSON.
//!
//! Taken from Java: `membership.member_left` (someone left a club, or was removed), which ends their part in its goals.

use platform::outbox::{self, Target};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use uuid::Uuid;

/// Java's `GoalMilestoneReached`.
pub const MILESTONE_REACHED: &str = "goals.milestone_reached";
/// Java's `GoalFinished`.
pub const FINISHED: &str = "goals.finished";
/// Java's `MemberLeft`, raised by Java for this service.
pub const MEMBER_LEFT: &str = "membership.member_left";

/// Someone finished a milestone (personal goals), or the club did (shared goals; `by` ticked it).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MilestoneReached {
    pub club_id: Uuid,
    pub goal_id: Uuid,
    pub goal_title: String,
    pub thread_post_id: Option<Uuid>,
    pub item_id: Uuid,
    pub item_title: String,
    pub by: Uuid,
    pub shared: bool,
    #[serde(with = "platform::instant")]
    pub at: OffsetDateTime,
}

/// Someone finished a goal (personal), or the club finished a shared goal (`by` ticked the last item).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finished {
    pub club_id: Uuid,
    pub goal_id: Uuid,
    pub goal_title: String,
    pub by: Uuid,
    pub shared: bool,
    #[serde(with = "platform::instant")]
    pub at: OffsetDateTime,
}

pub(crate) async fn raise<T: Serialize>(conn: &mut PgConnection, kind: &str, event: &T) -> Result<(), sqlx::Error> {
    let payload = serde_json::to_value(event).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
    outbox::append(conn, Target::Java, kind, &payload).await?;
    Ok(())
}

/// What `membership.member_left` carries that this service needs.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberLeft {
    pub club_id: Uuid,
    pub user_id: Uuid,
}

/// #1226: a deleted account's joins go (Java's goals `AccountDeletionListener`); its ticks, finishes and badges stay,
/// shown as "Deleted account". Idempotent.
///
/// # Errors
/// The database's.
pub async fn account_deleted(conn: &mut PgConnection, user: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM goals.joins WHERE user_id = $1", user).execute(conn).await?;
    Ok(())
}

/// Someone who left a club, or was removed, leaves its goals as if they had pressed Leave: their joins, ticks and
/// check-ins go. Shared items they ticked stay ticked, and so do finishes and badges. Idempotent.
pub async fn member_left(pool: &PgPool, left: MemberLeft) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query!(
        "DELETE FROM goals.progress WHERE user_id = $2 AND item_id IN
           (SELECT i.id FROM goals.items i JOIN goals.goals g ON g.id = i.goal_id WHERE g.club_id = $1)",
        left.club_id,
        left.user_id
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "DELETE FROM goals.checkins WHERE user_id = $2 AND goal_id IN (SELECT id FROM goals.goals WHERE club_id = $1)",
        left.club_id,
        left.user_id
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "DELETE FROM goals.joins WHERE user_id = $2 AND goal_id IN (SELECT id FROM goals.goals WHERE club_id = $1)",
        left.club_id,
        left.user_id
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

/// How many of the first goals [`progress_in_club`] lists.
pub const FIRST: i64 = 3;

/// The club's goals where I have something [`member_left`] removes: ticked items of my own, check-ins, or a join.
/// Archived goals too, as leaving removes theirs as well. Newest first.
///
/// # Errors
/// The database's.
pub async fn progress_in_club(
    conn: &mut PgConnection,
    user: Uuid,
    club: Uuid,
) -> Result<crate::http::MyGoalProgress, sqlx::Error> {
    let rows = sqlx::query!(
        r#"SELECT g.id, g.title, count(*) OVER () AS "total!" FROM goals.goals g
           WHERE g.club_id = $2 AND (
                 EXISTS (SELECT 1 FROM goals.progress p JOIN goals.items i ON i.id = p.item_id
                         WHERE i.goal_id = g.id AND p.user_id = $1)
              OR EXISTS (SELECT 1 FROM goals.checkins c WHERE c.goal_id = g.id AND c.user_id = $1)
              OR EXISTS (SELECT 1 FROM goals.joins j WHERE j.goal_id = g.id AND j.user_id = $1))
           ORDER BY g.created_at DESC, g.id
           LIMIT $3"#,
        user,
        club,
        FIRST
    )
    .fetch_all(conn)
    .await?;
    let count = rows.first().map_or(0, |r| r.total);
    let first = rows.into_iter().map(|r| crate::http::GoalRef { goal_id: r.id, title: r.title }).collect();
    Ok(crate::http::MyGoalProgress { count, first })
}
