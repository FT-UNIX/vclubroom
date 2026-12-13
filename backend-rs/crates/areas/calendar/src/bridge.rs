//! Calendar's events between the backends (ARCHITECTURE.md §8).
//!
//! Raised for Java while its listeners stay there (notifications, and the activity feed): Java's `CalendarBridge` turns
//! each row back into the Spring event they take, so the payloads are those records' JSON.
//!
//! Taken from Java while clubs and memberships are there, each safe to run twice, as Java's own listeners for them
//! still run during the release both backends do:
//! - `membership.member_left` (raised by Java's `GoalsBridge` for goals, and read here too): someone who left a club
//!   no longer comes to its upcoming events, so their answers go;
//! - `club.archived`: an archived club's future events won't happen, so they're cancelled, each announced like a
//!   cancellation by hand. One `UPDATE … WHERE status = 'SCHEDULED' RETURNING` per club: whichever backend cancels an
//!   event announces it, the other finds it cancelled already.

use platform::db::PgPool;
use platform::outbox::{self, Target};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::events::micros;

/// Java's `EventScheduled`.
pub const SCHEDULED: &str = "calendar.event_scheduled";
/// Java's `EventUpdated`.
pub const UPDATED: &str = "calendar.event_updated";
/// Java's `EventCancelled`.
pub const CANCELLED: &str = "calendar.event_cancelled";
/// Java's `EventReminderDue`.
pub const REMINDER_DUE: &str = "calendar.event_reminder_due";
/// Java's `MemberLeft`, raised by Java for this service.
pub const MEMBER_LEFT: &str = "membership.member_left";
/// Java's `ClubArchived`, raised by Java for this service.
pub const CLUB_ARCHIVED: &str = "club.archived";

/// The reason an archival gives its cancelled events, as Java's.
pub const ARCHIVED_REASON: &str = "The club was archived.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scheduled {
    pub event_id: Uuid,
    pub club_id: Uuid,
    pub space_id: Uuid,
    pub title: String,
    #[serde(with = "platform::instant")]
    pub starts_at: OffsetDateTime,
    #[serde(with = "platform::instant")]
    pub ends_at: OffsetDateTime,
    pub created_by: Uuid,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Updated {
    pub event_id: Uuid,
    pub club_id: Uuid,
    pub space_id: Uuid,
    pub title: String,
    #[serde(with = "platform::instant")]
    pub starts_at: OffsetDateTime,
    #[serde(with = "platform::instant")]
    pub ends_at: OffsetDateTime,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cancelled {
    pub event_id: Uuid,
    pub club_id: Uuid,
    pub space_id: Uuid,
    pub title: String,
    #[serde(with = "platform::instant")]
    pub starts_at: OffsetDateTime,
    pub reason: Option<String>,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderDue {
    pub event_id: Uuid,
    pub club_id: Uuid,
    pub space_id: Uuid,
    pub title: String,
    #[serde(with = "platform::instant")]
    pub starts_at: OffsetDateTime,
    /// `DAY_BEFORE` or `HOUR_BEFORE`.
    pub kind: String,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
    /// Where, for the reminder's text (#1019); an older row has neither.
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub online: bool,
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

/// Someone who left a club, or was removed, no longer comes to its events that haven't started: their answers go, so
/// they leave the attendee lists and get no reminders. Past answers stay as history. Idempotent.
pub async fn member_left(pool: &PgPool, left: MemberLeft, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "DELETE FROM calendar.rsvps WHERE user_id = $2 AND event_id IN
           (SELECT id FROM calendar.events WHERE club_id = $1 AND starts_at > $3)",
        left.club_id,
        left.user_id,
        now
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// What `club.archived` carries that this service needs.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClubArchived {
    pub club_id: Uuid,
}

/// Cancels an archived club's events that are still scheduled and haven't started (R-10), announcing each. Past
/// events stay as history. Idempotent: a second delivery finds nothing scheduled.
pub async fn club_archived(pool: &PgPool, archived: ClubArchived, now: OffsetDateTime) -> Result<usize, sqlx::Error> {
    let now = micros(now);
    let mut tx = pool.begin().await?;
    let cancelled = sqlx::query!(
        "UPDATE calendar.events SET status = 'CANCELLED', cancel_reason = $3, updated_at = $2, version = version + 1
         WHERE club_id = $1 AND status = 'SCHEDULED' AND starts_at > $2
         RETURNING id, club_id, space_id, title, starts_at",
        archived.club_id,
        now,
        ARCHIVED_REASON
    )
    .fetch_all(&mut *tx)
    .await?;
    for e in &cancelled {
        let event = Cancelled {
            event_id: e.id,
            club_id: e.club_id,
            space_id: e.space_id,
            title: e.title.clone(),
            starts_at: e.starts_at,
            reason: Some(ARCHIVED_REASON.to_owned()),
            occurred_at: now,
        };
        raise(&mut tx, CANCELLED, &event).await?;
    }
    tx.commit().await?;
    Ok(cancelled.len())
}

/// Java's `AccountDisabled` (#1215, MO-4), raised by its identity bridge.
pub const ACCOUNT_DISABLED: &str = "identity.account_disabled";

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountDisabled {
    pub user_id: Uuid,
}

/// A disabled account's upcoming events go to their club's longest-standing owner who can still sign in; with no such
/// owner the event stays as it is (an admin sees the club as ownerless). Idempotent.
pub async fn account_disabled(pool: &PgPool, e: AccountDisabled, now: OffsetDateTime) -> Result<u64, sqlx::Error> {
    let done = sqlx::query!(
        "UPDATE calendar.events ev SET created_by = o.user_id, updated_at = $2, version = ev.version + 1
         FROM (SELECT DISTINCT ON (m.club_id) m.club_id, m.user_id
               FROM membership.memberships m
               JOIN membership.membership_roles mr ON mr.membership_id = m.id
               JOIN membership.club_roles r ON r.id = mr.role_id AND r.system_role = 'OWNER'
               WHERE m.status = 'ACTIVE' AND m.user_id <> $1
                 AND m.user_id NOT IN (SELECT user_id FROM membership.disabled_accounts)
               ORDER BY m.club_id, m.joined_at) o
         WHERE ev.club_id = o.club_id AND ev.created_by = $1 AND ev.status = 'SCHEDULED' AND ev.starts_at > $2",
        e.user_id,
        micros(now)
    )
    .execute(pool)
    .await?;
    Ok(done.rows_affected())
}
