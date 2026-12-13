//! "{goal} ended. See where everyone got to." (#1391): in the bell only, to whoever joined, when a manager ends the
//! goal or once its end date's club day is over (#1375). Without it, goals end silently overnight. The link opens the
//! goal's page (its Results come with #1395).

use std::future::Future;

use clubs::Club;
use sqlx::{PgConnection, PgPool};
use time::{Date, Duration, OffsetDateTime};
use uuid::Uuid;

use crate::days;

/// Tell the goal's joiners still in its club, but not `ended_by` (the manager who pressed End goal). Once per goal
/// (GL-1): the goal remembers its notice went, so ending it again after a reopen, an end by date after an End goal, a
/// rerun or a second worker (the row is locked) tells no one.
pub async fn tell(conn: &mut PgConnection, goal_id: Uuid, ended_by: Option<Uuid>) -> Result<bool, sqlx::Error> {
    let Some(goal) = sqlx::query!(
        "SELECT title, club_id FROM goals.goals WHERE id = $1 AND ended_notice_sent_at IS NULL FOR UPDATE",
        goal_id
    )
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(false);
    };
    let Some(club) = clubs::find(&mut *conn, goal.club_id).await?.filter(Club::is_active) else { return Ok(false) };
    let still_members = clubs::active_member_ids(&mut *conn, club.id).await?;
    let mut recipients: Vec<Uuid> = sqlx::query_scalar!("SELECT user_id FROM goals.joins WHERE goal_id = $1", goal_id)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .filter(|u| still_members.contains(u) && Some(*u) != ended_by)
        .collect();
    if recipients.is_empty() {
        return Ok(false);
    }
    recipients.sort_unstable();
    sqlx::query!("UPDATE goals.goals SET ended_notice_sent_at = now() WHERE id = $1", goal_id)
        .execute(&mut *conn)
        .await?;
    let draft = notify::Draft {
        kind: notify::Type::GoalEnded,
        title: format!("{} ended. See where everyone got to.", goal.title),
        body: None,
        link: Some(format!("/c/{}/goals/{goal_id}", club.slug)),
        data: serde_json::json!({ "goalId": goal_id }),
        dedup_key: format!("GOAL_ENDED:{goal_id}"),
    };
    notify::request(conn, &notify::Request { draft, recipients, actor_id: ended_by, through_busy: false }).await?;
    Ok(true)
}

/// The goals whose end date was one of the last `DAYS_BACK` club days before `today`, not ended by hand (those were
/// told then), told now. The window covers a worker that was down for a day. How many goals were told.
pub async fn tell_ended_by_date(pool: &PgPool, today: Date) -> Result<usize, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let goals = sqlx::query_scalar!(
        "SELECT id FROM goals.goals WHERE archived_at IS NULL AND ends_on < $1 AND ends_on >= $2",
        today,
        today - Duration::days(DAYS_BACK)
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut told = 0;
    for goal in goals {
        told += usize::from(tell(&mut tx, goal, None).await?);
    }
    tx.commit().await?;
    Ok(told)
}

const DAYS_BACK: i64 = 3;

/// The worker's job: a few minutes after each club day starts (04:00 Lisbon), the goals that just ended by date.
/// Until `stop`.
pub async fn tell_periodically(pool: PgPool, stop: impl Future<Output = ()>) {
    tokio::pin!(stop);
    loop {
        let now = OffsetDateTime::now_utc();
        let wait = (days::next_day_start(now) + Duration::minutes(5) - now)
            .try_into()
            .unwrap_or(std::time::Duration::from_secs(60));
        tokio::select! {
            () = &mut stop => return,
            () = tokio::time::sleep(wait) => {}
        }
        let today = days::club_day(OffsetDateTime::now_utc());
        match tell_ended_by_date(&pool, today).await {
            Ok(n) => tracing::info!(told = n, %today, "goals: goals ended by their end date"),
            Err(error) => tracing::error!(%error, "goals: telling ended goals failed"),
        }
    }
}
