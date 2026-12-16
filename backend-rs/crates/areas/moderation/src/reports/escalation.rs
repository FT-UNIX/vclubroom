//! #1125 (notifications-cold.md NT-6, admin-phone.md AM-1, SP-1): a club's or the Community's report nobody there
//! acted on for 2 hours goes before the platform admins, once per reported thing: "A report in Robot Lab is waiting".
//! A thing a moderator sent to the admins, or that went to them at once because nobody there could handle it, is
//! already before them. Rust only: Java has no such job.
//!
//! **Once, whoever sends it.** The thing's open reports are claimed with `FOR UPDATE SKIP LOCKED` and marked
//! (`escalated_at`) in the transaction that tells the admins, so two workers never both send it; the notice's key
//! (`REPORT_WAITING:<type>:<target>`) dedupes again.

use std::time::Duration as StdDuration;

use platform::db::PgPool;
use time::OffsetDateTime;

use super::notices::{self, Item};

/// How long a report may wait where it was made.
pub const AFTER: time::Duration = time::Duration::hours(2);
/// How often the job looks.
const EVERY: StdDuration = StdDuration::from_secs(60);
/// How many things one round takes.
const BATCH: i64 = 50;

/// Puts the things whose reports have waited [`AFTER`] before the admins; how many.
///
/// # Errors
/// The database's.
pub async fn escalate_due(pool: &PgPool, now: OffsetDateTime) -> Result<usize, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let due = sqlx::query!(
        r#"SELECT target_type, target_id, club_id, (array_agg(target_author_id))[1] AS "author!"
           FROM report.reports
           WHERE status = 'OPEN' AND (club_id IS NOT NULL OR target_type IN ('COMMUNITY_POST', 'ROOM_MESSAGE'))
           GROUP BY target_type, target_id, club_id
           HAVING min(created_at) <= $1 AND bool_and(escalated_at IS NULL) AND bool_and(sent_to_admins_at IS NULL)
           ORDER BY min(created_at) LIMIT $2"#,
        now - AFTER,
        BATCH
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut sent = 0;
    for d in due {
        let item = Item { target_type: &d.target_type, target_id: &d.target_id };
        // being filed or decided right now: the next round looks again
        let key = format!("{}:{}", d.target_type, d.target_id);
        let free = sqlx::query_scalar!(
            r#"SELECT pg_try_advisory_xact_lock(hashtextextended($1, $2)) AS "free!""#,
            key,
            super::THING
        )
        .fetch_one(&mut *tx)
        .await?;
        if !free {
            continue;
        }
        // another worker has it, or it moved on since
        let claimed = sqlx::query_scalar!(
            "SELECT id FROM report.reports
             WHERE target_type = $1 AND target_id = $2 AND club_id IS NOT DISTINCT FROM $3 AND status = 'OPEN'
               AND escalated_at IS NULL AND sent_to_admins_at IS NULL
             ORDER BY id FOR UPDATE SKIP LOCKED",
            d.target_type,
            d.target_id,
            d.club_id
        )
        .fetch_all(&mut *tx)
        .await?;
        if claimed.is_empty() {
            continue;
        }
        notices::mark_escalated(&mut tx, item, now).await?;
        // #1762, #1773: a Community thing a moderator hid had its reports decided with the removal (close_for_removal,
        // Java's room removals through the outbox); one left open from before that is only marked, not put before the
        // admins. Everything else escalates as usual: a thing its author deleted (deleting is no way out of a report,
        // moderation-system.md:118), one gone with nobody known (an admin dismisses it), and a club's content a
        // moderator deleted (nothing closes those reports).
        let there = super::targets::resolve(&mut tx, &d.target_type, &d.target_id).await?;
        let hidden = matches!(d.target_type.as_str(), "COMMUNITY_POST" | "ROOM_MESSAGE")
            && there.as_ref().is_some_and(|t| t.removed);
        if hidden {
            continue;
        }
        let club = match d.club_id {
            Some(c) => match notices::club(&mut tx, c).await? {
                Some(club) => Some(club),
                None => continue, // the club is gone: nobody to tell about it
            },
            None => None,
        };
        let emoji = if d.target_type == "EMOJI" { there.and_then(|t| t.excerpt) } else { None };
        let Some(summary) = notices::summarize(&mut tx, item, d.author, emoji.as_deref()).await? else { continue };
        notices::waiting(&mut tx, item, club.as_ref(), d.author, &summary).await?;
        sent += 1;
    }
    tx.commit().await?;
    Ok(sent)
}

/// Looks every minute until `stop` resolves.
pub async fn escalate_periodically(pool: PgPool, stop: impl Future<Output = ()>) {
    let mut tick = tokio::time::interval(EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tick.tick().await;
    tokio::pin!(stop);
    loop {
        tokio::select! {
            () = &mut stop => return,
            _ = tick.tick() => {}
        }
        let now = OffsetDateTime::now_utc();
        match escalate_due(&pool, now).await {
            Ok(0) => {}
            Ok(n) => tracing::info!(sent = n, "moderation: reports put before the admins"),
            Err(error) => tracing::error!(?error, "moderation: the report escalation failed"),
        }
        // the settled notices' keys (#1125) are kept a while, then forgotten
        if let Err(error) = notify::settle::prune(&pool, now).await {
            tracing::error!(?error, "moderation: forgetting old settled notice keys failed");
        }
    }
}
