//! Goals across time (Java's `GoalCalendar`, E36-S02): deadlines for the club and personal calendars, my Today strip,
//! and the reminder on the morning an item is due (09:00 Lisbon, NT-T6), to joiners who haven't finished it.

use std::collections::HashMap;
use std::future::Future;

use clubs::{Actor, Club};
use platform::db::PgPool;
use sqlx::PgConnection;
use time::{Date, Duration, OffsetDateTime};
use uuid::Uuid;

use crate::Error;
use crate::days::{self, Cadence};
use crate::goals;
use crate::http::{Deadline, TodayEntry};

/// How far ahead the Today strip looks for items.
const TODAY_AHEAD: i64 = 14;
/// When the reminder goes out, Lisbon time.
/// The design lead (NT-T6): the whole day to check in, clear of GO-4's 20:00 check-in reminder.
const REMIND_AT_HOUR: i8 = 9;

struct Row {
    goal_id: Uuid,
    goal_title: String,
    club_id: Uuid,
    item_id: Uuid,
    title: String,
    due_on: Option<Date>,
}

/// Every dated item of a club's current goals, for its members.
pub async fn of_club(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    from: Date,
    to: Date,
) -> Result<Vec<Deadline>, Error> {
    goals::require_member(conn, actor, club).await?;
    let rows = sqlx::query_as!(
        Row,
        "SELECT g.id AS goal_id, g.title AS goal_title, g.club_id, i.id AS item_id, i.title, i.due_on
         FROM goals.items i JOIN goals.goals g ON g.id = i.goal_id
         WHERE g.archived_at IS NULL AND i.due_on BETWEEN $2 AND $3 AND g.club_id = $1
         ORDER BY i.due_on, i.position",
        club,
        from,
        to
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(deadlines(conn, rows).await?)
}

/// Dated items of the goals I joined, in the clubs I'm still in (even before the cleanup ran).
pub async fn mine(conn: &mut PgConnection, me: Uuid, from: Date, to: Date) -> Result<Vec<Deadline>, Error> {
    let my_clubs: Vec<Uuid> = clubs::club_ids_of(&mut *conn, me).await?.into_iter().collect();
    if my_clubs.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query_as!(
        Row,
        "SELECT g.id AS goal_id, g.title AS goal_title, g.club_id, i.id AS item_id, i.title, i.due_on
         FROM goals.items i JOIN goals.goals g ON g.id = i.goal_id
         WHERE g.archived_at IS NULL AND i.due_on BETWEEN $3 AND $4 AND g.club_id = ANY($1)
           AND EXISTS (SELECT 1 FROM goals.joins j WHERE j.goal_id = g.id AND j.user_id = $2)
         ORDER BY i.due_on, i.position",
        &my_clubs,
        me,
        from,
        to
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(deadlines(conn, rows).await?)
}

async fn deadlines(conn: &mut PgConnection, rows: Vec<Row>) -> Result<Vec<Deadline>, sqlx::Error> {
    let mut club_ids: Vec<Uuid> = rows.iter().map(|r| r.club_id).collect();
    club_ids.sort_unstable();
    club_ids.dedup();
    let clubs = clubs::find_many(&mut *conn, &club_ids).await?;
    Ok(rows
        .into_iter()
        .filter_map(|r| {
            let club = clubs.get(&r.club_id)?;
            Some(Deadline {
                goal_id: r.goal_id,
                item_id: r.item_id,
                goal_title: r.goal_title,
                item_title: r.title,
                due_on: r.due_on?,
                club_id: club.id,
                club_slug: club.slug.clone(),
                club_name: club.name.clone(),
            })
        })
        .collect())
}

/// My Today strip: challenges first (not checked in before checked in), then items due within two weeks.
pub async fn today(conn: &mut PgConnection, me: Uuid, now: OffsetDateTime) -> Result<Vec<TodayEntry>, Error> {
    let club_day = days::club_day(now);
    let my_clubs = clubs::club_ids_of(&mut *conn, me).await?;
    let joined: Vec<_> = sqlx::query!(
        "SELECT g.id, g.title, g.club_id, g.kind, g.cadence FROM goals.goals g JOIN goals.joins j ON j.goal_id = g.id
         WHERE j.user_id = $1 AND g.archived_at IS NULL",
        me
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .filter(|g| my_clubs.contains(&g.club_id))
    .collect();
    let mut club_ids: Vec<Uuid> = joined.iter().map(|g| g.club_id).collect();
    club_ids.sort_unstable();
    club_ids.dedup();
    let clubs: HashMap<Uuid, Club> = clubs::find_many(&mut *conn, &club_ids).await?;
    let mut entries = Vec::new();
    for g in joined {
        let Some(club) = clubs.get(&g.club_id).filter(|c| c.is_active()) else { continue };
        if g.kind == "CHALLENGE" {
            let cadence = Cadence::of(g.cadence.as_deref());
            let mine = goals::check_ins(conn, g.id, me).await?;
            let streak = days::summarize(&mine, club_day, cadence, 1).current;
            entries.push(TodayEntry {
                goal_id: g.id,
                goal_title: g.title,
                club_id: club.id,
                club_slug: club.slug.clone(),
                club_name: club.name.clone(),
                kind: g.kind,
                checked_in: mine.contains(&cadence.period_of(club_day)),
                current_streak: streak,
                item_id: None,
                item_title: None,
                due_on: None,
            });
        } else if let Some(next) = sqlx::query!(
            r#"SELECT i.id, i.title, i.due_on AS "due_on!" FROM goals.items i
               WHERE i.goal_id = $1 AND i.due_on BETWEEN $3 AND $4
                 AND NOT EXISTS (SELECT 1 FROM goals.progress p WHERE p.item_id = i.id AND p.user_id = $2)
                 AND i.done_at IS NULL
               ORDER BY i.due_on, i.position LIMIT 1"#,
            g.id,
            me,
            club_day,
            club_day + Duration::days(TODAY_AHEAD)
        )
        .fetch_optional(&mut *conn)
        .await?
        {
            entries.push(TodayEntry {
                goal_id: g.id,
                goal_title: g.title,
                club_id: club.id,
                club_slug: club.slug.clone(),
                club_name: club.name.clone(),
                kind: g.kind,
                checked_in: false,
                current_streak: 0,
                item_id: Some(next.id),
                item_title: Some(next.title),
                due_on: Some(next.due_on),
            });
        }
    }
    // Java's order, a stable sort: challenges, then not checked in, then by due date.
    entries.sort_by_key(|e| (e.item_id.is_some(), e.checked_in, e.due_on.unwrap_or(Date::MAX)));
    Ok(entries)
}

/// The reminders for items due on `due` (a club day: today, NT-T6), in personal goals of active clubs, to the joiners
/// still in the club who haven't finished them: one event per item. Notification's dedup key keeps it once per item
/// and person, even when this runs twice (two workers, or Java's own job while both backends run). How many it
/// raised.
pub async fn remind(pool: &PgPool, due: Date) -> Result<usize, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let items = sqlx::query!(
        "SELECT i.id, i.title, g.id AS goal_id, g.title AS goal_title, g.club_id
         FROM goals.items i JOIN goals.goals g ON g.id = i.goal_id
         WHERE i.due_on = $1 AND g.progress = 'PERSONAL' AND g.archived_at IS NULL",
        due
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut raised = 0;
    for item in items {
        let Some(club) = clubs::find(&mut *tx, item.club_id).await?.filter(Club::is_active) else { continue };
        let still_members = clubs::active_member_ids(&mut *tx, club.id).await?;
        let mut recipients: Vec<Uuid> = sqlx::query_scalar!(
            "SELECT j.user_id FROM goals.joins j WHERE j.goal_id = $1
               AND NOT EXISTS (SELECT 1 FROM goals.progress p WHERE p.item_id = $2 AND p.user_id = j.user_id)",
            item.goal_id,
            item.id
        )
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .filter(|u| still_members.contains(u))
        .collect();
        if recipients.is_empty() {
            continue;
        }
        recipients.sort_unstable();
        // Told through notify (E61-S08): Java's listener only ever turned this into a notification.
        let draft = notify::Draft {
            kind: notify::Type::GoalDueSoon,
            // NT-1 (NT-T6): the goal and its club, sent on the day; stored words never say "tomorrow"
            title: format!("{} in {}: check in today", item.goal_title, club.name),
            body: Some(item.title.clone()),
            link: Some(format!("/c/{}/goals/{}", club.slug, item.goal_id)),
            data: serde_json::json!({ "goalId": item.goal_id, "itemId": item.id }),
            dedup_key: format!("GOAL_DUE_SOON:{}", item.id),
        };
        let request = notify::Request { draft, recipients, actor_id: None, through_busy: false };
        notify::request(&mut tx, &request).await?;
        raised += 1;
    }
    tx.commit().await?;
    Ok(raised)
}

/// The next 09:00 in Lisbon after `now`.
///
/// # Panics
/// Never: the time zone database is built in, and a test proves it has Lisbon.
#[must_use]
pub fn next_reminder(now: OffsetDateTime) -> OffsetDateTime {
    let lisbon = jiff::tz::TimeZone::get("Europe/Lisbon").expect("the bundled time zone database has Lisbon");
    let Ok(at) = jiff::Timestamp::from_nanosecond(now.unix_timestamp_nanos()) else { return now + Duration::DAY };
    let today = at.to_zoned(lisbon.clone()).date();
    let hour = |d: jiff::civil::Date| d.at(REMIND_AT_HOUR, 0, 0, 0).to_zoned(lisbon.clone()).map(|z| z.timestamp());
    let next = match hour(today) {
        Ok(t) if t > at => Ok(t),
        _ => today.tomorrow().and_then(hour),
    };
    next.ok()
        .and_then(|t| OffsetDateTime::from_unix_timestamp_nanos(t.as_nanosecond()).ok())
        .unwrap_or(now + Duration::DAY)
}

/// The worker's job: at 09:00 Lisbon, the reminders for items due today (a club day; NT-T6). Until `stop`.
pub async fn remind_periodically(pool: PgPool, stop: impl Future<Output = ()>) {
    tokio::pin!(stop);
    loop {
        let now = OffsetDateTime::now_utc();
        let wait = (next_reminder(now) - now).try_into().unwrap_or(std::time::Duration::from_secs(60));
        tokio::select! {
            () = &mut stop => return,
            () = tokio::time::sleep(wait) => {}
        }
        let due = days::club_day(OffsetDateTime::now_utc());
        match remind(&pool, due).await {
            Ok(n) => tracing::info!(raised = n, %due, "goals: reminders for items due today"),
            Err(error) => tracing::error!(%error, "goals: the reminders failed"),
        }
    }
}

#[cfg(test)]
mod tests {
    use time::macros::datetime;

    use super::*;

    #[test]
    fn reminders_go_out_at_nine_in_lisbon() {
        assert_eq!(next_reminder(datetime!(2026-12-08 06:00 UTC)), datetime!(2026-12-08 09:00 UTC)); // winter: UTC
        assert_eq!(next_reminder(datetime!(2026-12-08 09:00 UTC)), datetime!(2026-12-09 09:00 UTC));
        assert_eq!(next_reminder(datetime!(2026-07-08 07:59 UTC)), datetime!(2026-07-08 08:00 UTC)); // summer: UTC+1
    }
}
