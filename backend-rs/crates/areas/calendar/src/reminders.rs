//! Sending due reminders (Java's `ReminderScheduler`, calendar.md §8.3), every minute.
//!
//! **Once, whoever sends it.** During the release where both backends run, Java's scheduler and this one work the same
//! table. A reminder row is claimed with `FOR UPDATE SKIP LOCKED`, and its `sent_at` is set in the transaction that
//! raises it, so one of them takes each row and the other skips it: the row's id is the key. Java's notifications
//! dedupe again on `EVENT_REMINDER:<event>:<kind>:<start>`. A reminder of an event that no longer takes place
//! (cancelled, or ended) is marked sent without a word.

use std::time::Duration as StdDuration;

use platform::db::PgPool;
use time::OffsetDateTime;

use crate::bridge::{self, ReminderDue};
use crate::events::{load, micros};

/// How many reminders one round takes, as Java.
const BATCH: i64 = 100;
/// How often, as Java's `app.calendar.reminder-interval`.
const EVERY: StdDuration = StdDuration::from_secs(60);
/// #1257 (R9E): a reminder this far past its moment (the backends were down) is skipped, not sent late. Java's too.
pub const LATE: time::Duration = time::Duration::minutes(10);

/// Sends the reminders due at `now`; how many went out.
pub async fn send_due(pool: &PgPool, now: OffsetDateTime) -> Result<usize, crate::Error> {
    let mut tx = pool.begin().await?;
    let due = sqlx::query!(
        "SELECT id, event_id, kind, remind_at FROM calendar.event_reminders
         WHERE sent_at IS NULL AND remind_at <= $1
         ORDER BY remind_at LIMIT $2
         FOR UPDATE SKIP LOCKED",
        now,
        BATCH
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut sent = 0;
    for r in due {
        let event = load(&mut tx, r.event_id, false).await?;
        if event.accepts_answers(now) && r.remind_at > now - LATE {
            let reminder = ReminderDue {
                event_id: event.id,
                club_id: event.club_id,
                space_id: event.space_id,
                title: event.title.clone(),
                starts_at: event.starts_at,
                kind: r.kind,
                occurred_at: micros(now),
                location: event.location.clone(),
                online: event.online_url.is_some(),
            };
            bridge::raise(&mut tx, bridge::REMINDER_DUE, &reminder).await?;
            sent += 1;
        }
        sqlx::query!("UPDATE calendar.event_reminders SET sent_at = $2 WHERE id = $1", r.id, micros(now))
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(sent)
}

/// Sends due reminders every minute until `stop` resolves.
pub async fn remind_periodically(pool: PgPool, stop: impl Future<Output = ()>) {
    let mut tick = tokio::time::interval(EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tick.tick().await; // the first tick is at once; Java waits one interval too
    tokio::pin!(stop);
    loop {
        tokio::select! {
            () = &mut stop => return,
            _ = tick.tick() => {}
        }
        match send_due(&pool, OffsetDateTime::now_utc()).await {
            Ok(0) => {}
            Ok(n) => tracing::info!(sent = n, "calendar: reminders sent"),
            Err(error) => tracing::error!(?error, "calendar: the reminders failed"),
        }
    }
}
