//! How to tell people (notification.md §8), Java's `NotificationDispatcher`: someone's blocks, Busy and preferences
//! decide who hears and how, one idempotent insert, a live push to those whose row was really inserted, and a wake-up
//! for the mail role when an email was asked for.
//!
//! Areas ask through the outbox ([`request`], kind [`REQUESTED`]), in the transaction of the change they tell about:
//! the worker runs [`handle`]. Java's dispatcher writes the same rows while its listeners are there (E61-S08), so
//! every notification goes through here.

use std::collections::HashSet;

use platform::outbox::{self, Target};
use platform::realtime::{self, Push};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::preferences::{self, Channels};
use crate::push;
use crate::types::Type;

/// The outbox kind: [`Request`]'s JSON.
pub const REQUESTED: &str = "notify.requested";
/// #1125: the same JSON, for a notice that says something new under the same key ([`request_rewrite`]).
pub const REWRITE: &str = "notify.rewrite";
/// #1730: the same JSON, said again in place with no sound at all ([`request_rewrite_quietly`]).
pub const REWRITE_QUIETLY: &str = "notify.rewrite-quietly";
/// What the mail role listens on for new emails (it also looks every 30 seconds, for retries).
pub const EMAIL_CHANNEL: &str = "notify_email";
/// At most this many recipients per outbox row, so a club-wide notice isn't one giant payload. Each chunk is
/// idempotent on its own (the dedup key), so a chunk that's retried doesn't repeat the others.
pub const CHUNK: usize = 500;

/// What to say (Java's `NotificationDraft`). `link` is an app route (`/posts/<id>`); `dedup_key` makes it
/// idempotent per recipient (`NEW_POST:<postId>`): a redelivery inserts and pushes nothing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    #[serde(rename = "type")]
    pub kind: Type,
    pub title: String,
    pub body: Option<String>,
    pub link: Option<String>,
    #[serde(default = "empty")]
    pub data: Value,
    pub dedup_key: String,
}

fn empty() -> Value {
    json!({})
}

/// A request to tell these people. `actor_id`: who did it; nobody who blocked them hears of it (E25-S01).
/// `through_busy`: emailed even to people who are Busy (U-19), e.g. the reminder of an event they're going to.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub draft: Draft,
    pub recipients: Vec<Uuid>,
    #[serde(default)]
    pub actor_id: Option<Uuid>,
    #[serde(default)]
    pub through_busy: bool,
}

/// Asks the worker to tell people, in the caller's transaction: it happens only if that commits.
///
/// # Errors
/// The outbox insert failed.
pub async fn request(conn: &mut PgConnection, request: &Request) -> Result<(), sqlx::Error> {
    for recipients in request.recipients.chunks(CHUNK) {
        let chunk = Request { recipients: recipients.to_vec(), ..request.clone() };
        let payload = serde_json::to_value(&chunk).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
        outbox::append(conn, Target::Rust, REQUESTED, &payload).await?;
    }
    Ok(())
}

/// #1772: like [`request`], but nothing is said before `due` (the outbox holds the row till then), so a step taken
/// back before it never has a notice to take back: [`crate::withdrawn::unsaid`] drops the row while it waits.
///
/// # Errors
/// The outbox insert failed.
pub async fn request_after(conn: &mut PgConnection, request: &Request, due: OffsetDateTime) -> Result<(), sqlx::Error> {
    for recipients in request.recipients.chunks(CHUNK) {
        let chunk = Request { recipients: recipients.to_vec(), ..request.clone() };
        let payload = serde_json::to_value(&chunk).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
        let id = outbox::append(conn, Target::Rust, REQUESTED, &payload).await?;
        sqlx::query!("UPDATE outbox.messages SET available_at = $2 WHERE id = $1", id, due).execute(&mut *conn).await?;
    }
    Ok(())
}

/// #1125: like [`request`], but a recipient who already has a notice under the draft's key (of the same type) gets it
/// said again: its title, body, link and data replaced, and unread again. No new email; NT-7: a device push again at
/// most once per 10 minutes. An email or push still waiting goes out with the new words. Whoever has none gets it as
/// new.
///
/// # Errors
/// The outbox insert failed.
pub async fn request_rewrite(conn: &mut PgConnection, request: &Request) -> Result<(), sqlx::Error> {
    append(conn, request, REWRITE).await
}

/// #1730: like [`request_rewrite`], but saying it again never sounds: no new device push however long since the last
/// (an email or push still waiting goes with the new words). Whoever has none gets it as new.
///
/// # Errors
/// The outbox insert failed.
pub async fn request_rewrite_quietly(conn: &mut PgConnection, request: &Request) -> Result<(), sqlx::Error> {
    append(conn, request, REWRITE_QUIETLY).await
}

async fn append(conn: &mut PgConnection, request: &Request, kind: &str) -> Result<(), sqlx::Error> {
    for recipients in request.recipients.chunks(CHUNK) {
        let chunk = Request { recipients: recipients.to_vec(), ..request.clone() };
        let payload = serde_json::to_value(&chunk).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
        outbox::append(conn, Target::Rust, kind, &payload).await?;
    }
    Ok(())
}

/// A notification in the inbox, and the payload of its live push (Java's `NotificationView`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: Uuid,
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub body: Option<String>,
    pub link: Option<String>,
    pub read: bool,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
}

/// How many rows were really inserted, for tests and the log.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Told {
    pub inserted: usize,
    /// #1125: notices said again under the same key ([`handle_rewrite`]).
    pub rewritten: usize,
    /// Live pushes to open apps (the inbox's), not device pushes.
    pub pushed: usize,
    pub emails: usize,
    /// Device pushes queued (one per device).
    pub device_pushes: usize,
}

/// Whether Busy holds this kind back (focus-and-catch-up FC-3, #1178's R4D-14). Through: security notices and the
/// locked types; things waiting on your decision or answering your own request (an ownership invitation is locked;
/// a join request decided, a club you asked for rejected); a Help & feedback reply and the confirmation of a request
/// just sent (not every status update); and what the sender says must get through (reminders and cancellations of
/// events you're going to, U-19).
#[must_use]
pub fn held_by_busy(kind: Type, through_busy: bool) -> bool {
    let answers_you = matches!(
        kind,
        Type::JoinRequestDecided | Type::ClubRejected | Type::SupportTicketReplied | Type::SupportTicketReceived
    );
    !through_busy && !answers_you && !kind.security() && !kind.locked()
}

/// What reaches someone, from their choices (push.md PU-3's precedence, one rule for email and push):
/// - security notices and the locked types ignore Busy, and locked types push whatever was stored, except the quiet
///   ones, which never push (#407);
/// - Busy holds email and push back, never the inbox ([`held_by_busy`]); what's held isn't kept for later;
/// - email-only types never push, and messages don't push from rows (PU-7, #711);
/// - otherwise the person's choice, or the type's default.
///
/// Mute and mentions (CM-3, CM-7) come with S09, before this, through [`not_told`].
#[must_use]
pub fn decide(kind: Type, chosen: Channels, busy: bool, through_busy: bool) -> Channels {
    let held = busy && held_by_busy(kind, through_busy);
    Channels {
        in_app: chosen.in_app,
        email: chosen.email && !held,
        push: kind.pushes_from_rows() && !kind.quiet() && (chosen.push || kind.locked()) && !held,
    }
}

/// Who isn't told at all, whatever their choices: whoever blocked the actor. Muting a conversation, channel or room
/// (E58-S07 #620, #679; specs/conversation-menu.md) joins here in S09, as one more set: the request will then say
/// where it happened, and a mention can still get through `mute_mentions`.
async fn not_told(
    tx: &mut sqlx::PgConnection,
    request: &Request,
    recipients: &[Uuid],
) -> Result<HashSet<Uuid>, sqlx::Error> {
    // #1178 (R4D-16): a disabled account collects nothing (it would face a stale pile, admin queues too), except that
    // its accounts were merged, or (#1070, LM-5) that it was disabled: the notices about the account itself.
    let mut out: HashSet<Uuid> = if matches!(request.draft.kind, Type::AccountMerged | Type::AccountDisabled) {
        HashSet::new()
    } else {
        sqlx::query_scalar!("SELECT id FROM identity.users WHERE id = ANY($1) AND status <> 'ACTIVE'", recipients)
            .fetch_all(&mut *tx)
            .await?
            .into_iter()
            .collect()
    };
    let Some(actor) = request.actor_id else { return Ok(out) };
    out.extend(
        sqlx::query_scalar!(
            "SELECT blocker_id FROM identity.blocks WHERE blocked_id = $1 AND blocker_id = ANY($2)",
            actor,
            recipients
        )
        .fetch_all(tx)
        .await?,
    );
    Ok(out)
}

/// The worker's handler for [`REQUESTED`]: one transaction, idempotent.
///
/// # Errors
/// A database error: the outbox tries again later, and what was inserted before stays (the dedup key).
pub async fn handle(pool: &PgPool, request: &Request, now: OffsetDateTime) -> Result<Told, sqlx::Error> {
    handle_as(pool, request, now, Mode::New).await
}

/// The worker's handler for [`REWRITE`] (#1125): as [`handle`], saying again what a notice under the same key said.
///
/// # Errors
/// A database error: the outbox tries again later.
pub async fn handle_rewrite(pool: &PgPool, request: &Request, now: OffsetDateTime) -> Result<Told, sqlx::Error> {
    handle_as(pool, request, now, Mode::Rewrite).await
}

/// The worker's handler for [`REWRITE_QUIETLY`] (#1730): as [`handle_rewrite`], with no new sound for a notice said
/// again.
///
/// # Errors
/// A database error: the outbox tries again later.
pub async fn handle_rewrite_quietly(
    pool: &PgPool,
    request: &Request,
    now: OffsetDateTime,
) -> Result<Told, sqlx::Error> {
    handle_as(pool, request, now, Mode::Quietly).await
}

/// How a request treats a notice already under its key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    /// Leaves it as it is (a redelivery).
    New,
    /// Says it again, and sounds at most once per [`GROUP_SOUND_EVERY`].
    Rewrite,
    /// Says it again, never sounding.
    Quietly,
}

/// NT-7: a grouped notice, said again in place, sounds on devices at most this often (sent pushes are kept an hour).
const GROUP_SOUND_EVERY: time::Duration = time::Duration::minutes(10);

#[allow(clippy::too_many_lines)] // one transaction, read top to bottom
async fn handle_as(pool: &PgPool, request: &Request, now: OffsetDateTime, mode: Mode) -> Result<Told, sqlx::Error> {
    let rewrite = mode != Mode::New;
    // The database keeps microseconds: the push says what the inbox will.
    let now = now.replace_nanosecond(now.nanosecond() / 1000 * 1000).unwrap_or(now);
    let mut recipients: Vec<Uuid> = request.recipients.clone();
    recipients.sort_unstable();
    recipients.dedup();
    let mut tx = pool.begin().await?;
    // #1125 (AM-1): a settled matter's notice is never said, new or again, by a request that comes after it settled
    if crate::settle::is_settled(&mut tx, &request.draft.dedup_key).await? {
        return Ok(Told::default());
    }
    let left_out = not_told(&mut tx, request, &recipients).await?;
    recipients.retain(|r| !left_out.contains(r));
    if recipients.is_empty() {
        return Ok(Told::default());
    }
    let kind = request.draft.kind;
    // Busy (E32-S06; design audit 2026-12-08, "Busy and push"): looked up only when it could hold something back.
    let busy: HashSet<Uuid> = if held_by_busy(kind, request.through_busy) {
        social::status::of_people(&mut *tx, &recipients, now)
            .await?
            .into_iter()
            .filter(|(_, s)| s.mode == social::status::Mode::Busy)
            .map(|(id, _)| id)
            .collect()
    } else {
        HashSet::new()
    };
    let choices = preferences::effective(&mut tx, &recipients, kind).await?;
    let (mut ids, mut who, mut in_app, mut email) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut pushes: HashSet<Uuid> = HashSet::new();
    for recipient in &recipients {
        let chosen = choices.get(recipient).copied().unwrap_or(Channels::defaults(kind));
        let reach = decide(kind, chosen, busy.contains(recipient), request.through_busy);
        if !reach.in_app && !reach.email && !reach.push {
            continue; // this person muted the type (or Busy held back all of it)
        }
        if reach.push {
            pushes.insert(*recipient);
        }
        ids.push(Uuid::now_v7());
        who.push(*recipient);
        in_app.push(reach.in_app);
        email.push(reach.email);
    }
    let draft = &request.draft;
    let rows = sqlx::query!(
        r#"INSERT INTO notification.notifications
               (id, recipient_id, type, title, body, link, data, dedup_key, in_app, email_requested, created_at)
           SELECT u.id, u.recipient, $5, $6, $7, $8, $9, $10, u.in_app, u.email, $11
           FROM UNNEST($1::uuid[], $2::uuid[], $3::bool[], $4::bool[]) AS u(id, recipient, in_app, email)
           ON CONFLICT (recipient_id, dedup_key) DO UPDATE
               SET title = EXCLUDED.title, body = EXCLUDED.body, link = EXCLUDED.link, data = EXCLUDED.data, read_at = NULL
               WHERE $12 AND notification.notifications.type = EXCLUDED.type
           RETURNING id, recipient_id, in_app, email_requested, created_at, (xmax = 0) AS "inserted!""#,
        &ids,
        &who,
        &in_app,
        &email,
        kind.name(),
        draft.title,
        draft.body,
        draft.link,
        draft.data,
        draft.dedup_key,
        now,
        rewrite
    )
    .fetch_all(&mut *tx)
    .await?;
    // #1125: a rewritten row is said again live, never emailed again; NT-7: its devices sound again at most once per
    // group (the row) per 10 minutes, with the newest words. A new round is a new row: it pushes at once.
    let (rows, rewritten): (Vec<_>, Vec<_>) = rows.into_iter().partition(|r| r.inserted);
    // #1730: a push of a rewritten notice still waiting (backing off) goes with the newest words, never dropped: it's
    // the one alert
    let said_again: Vec<(Uuid, Uuid)> = rewritten.iter().map(|r| (r.id, r.recipient_id)).collect();
    push::retitle_waiting(&mut tx, &said_again, draft, request.actor_id).await?;
    let may_sound: Vec<Uuid> = if mode == Mode::Rewrite {
        rewritten.iter().filter(|r| pushes.contains(&r.recipient_id)).map(|r| r.id).collect()
    } else {
        Vec::new()
    };
    let sounded_lately: HashSet<Uuid> = if may_sound.is_empty() {
        HashSet::new()
    } else {
        sqlx::query_scalar!(
            r#"SELECT DISTINCT notification_id AS "id!" FROM notification.push_deliveries
               WHERE notification_id = ANY($1) AND created_at > $2"#,
            &may_sound,
            now - GROUP_SOUND_EVERY
        )
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .collect()
    };
    let again: Vec<(Uuid, Uuid)> = rewritten
        .iter()
        .filter(|r| may_sound.contains(&r.id) && !sounded_lately.contains(&r.id))
        .map(|r| (r.id, r.recipient_id))
        .collect();
    for row in rewritten.iter().filter(|r| r.in_app) {
        let view = View {
            id: row.id,
            kind: kind.name(),
            title: draft.title.clone(),
            body: draft.body.clone(),
            link: draft.link.clone(),
            read: false,
            created_at: row.created_at,
        };
        crate::settle::updated(&mut tx, row.recipient_id, &view).await?;
    }
    let mut told = Told { inserted: rows.len(), rewritten: rewritten.len(), ..Told::default() };
    for row in rows.iter().filter(|r| r.in_app) {
        let view = View {
            id: row.id,
            kind: kind.name(),
            title: draft.title.clone(),
            body: draft.body.clone(),
            link: draft.link.clone(),
            read: false,
            created_at: now,
        };
        let payload = serde_json::to_value(&view).unwrap_or(Value::Null);
        realtime::queue(
            &mut tx,
            &Push::to_user(row.recipient_id, "/queue/notifications", "notification.created", payload),
        )
        .await?;
        told.pushed += 1;
    }
    told.emails = rows.iter().filter(|r| r.email_requested).count();
    // Device pushes only for rows really inserted: a redelivery pushes nothing again.
    let mut for_devices: Vec<(Uuid, Uuid)> =
        rows.iter().filter(|r| pushes.contains(&r.recipient_id)).map(|r| (r.id, r.recipient_id)).collect();
    for_devices.extend(again);
    told.device_pushes = push::queue(&mut tx, &for_devices, draft, request.actor_id, now).await?;
    if told.emails > 0 {
        sqlx::query!("SELECT pg_notify($1, '')", EMAIL_CHANNEL).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(told)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `social` writes its friend notices' outbox rows itself (it can't depend on this crate, which reads its
    /// statuses): the row must read back as a [`Request`], and name the kind this worker takes.
    #[test]
    fn socials_notices_are_requests() {
        assert_eq!(social::friends::NOTIFY_REQUESTED, REQUESTED);
        let (to, from) = (Uuid::now_v7(), Uuid::now_v7());
        let json = social::friends::notice(
            "FRIEND_REQUEST_RECEIVED",
            "Ana sent you a friend request",
            "Accept or decline it in People.",
            "/people/requests",
            &json!({ "userId": from }),
            "FRIEND_REQUEST_RECEIVED:x",
            to,
            from,
        );
        let request: Request = serde_json::from_value(json).unwrap();
        assert_eq!(request.draft.kind, crate::Type::FriendRequestReceived);
        assert_eq!(request.draft.body.as_deref(), Some("Accept or decline it in People."));
        assert_eq!((request.recipients, request.actor_id, request.through_busy), (vec![to], Some(from), false));
        let accepted = social::friends::notice("FRIEND_REQUEST_ACCEPTED", "", "", "", &json!({}), "", to, from);
        assert_eq!(serde_json::from_value::<Request>(accepted).unwrap().draft.kind, crate::Type::FriendRequestAccepted);
    }
}
