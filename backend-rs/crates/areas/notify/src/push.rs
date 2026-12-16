//! Push notifications on phones and computers (E46-S01, specs/push.md): people's devices ([`subscribe`], [`list`],
//! [`remove`]), the push outbox [`queue`] fills when a notification row is inserted, and the sender the `push` role
//! runs ([`send_periodically`]): one row per device and notification, encrypted for that device, signed with our
//! VAPID key, posted to the device's push service, retried like email.
//!
//! Messages don't push from here: they push per conversation from the message events (PU-7, #711, with E61-S09).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use platform::egress::{PushAnswer, PushClient};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::postgres::PgListener;
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use url::Url;
use uuid::Uuid;

use crate::dispatch::Draft;
use crate::email::{MAX_ATTEMPTS, wait_after};
use crate::types::Type;
use crate::webpush::{DeviceKeys, Vapid};

/// What the push role listens on for new pushes (it also looks every [`POLL`], for retries).
pub const CHANNEL: &str = "notify_push";
/// At most this many devices per person; a new one past it replaces the oldest, so a client that subscribes over
/// and over can't fill the table.
pub const MAX_DEVICES: i64 = 20;
/// "Send a test" (PU-4): at most this many per device per hour.
pub const TESTS_PER_HOUR: i64 = 3;
/// The body's length in characters (PU-5: the first 120).
pub const BODY_CHARS: usize = 120;

/// A subscription not seen for longer than a session lasts belongs to a browser nobody is signed in on any more (#1423):
/// no push goes to it, and [`send_due`] deletes it. Sessions are Spring Session's, idle for `spring.session.timeout`
/// (backend/src/main/resources/application.yml, 14d); a test keeps the two the same.
pub const STALE_AFTER: time::Duration = time::Duration::days(14);
/// Rows claimed at a time: each is one POST of at most 10 seconds, so a batch fits well inside its lease.
pub const BATCH: i64 = 20;
const LEASE: Duration = Duration::from_secs(300);
const POLL: Duration = Duration::from_secs(30);
/// How long a push service keeps a push for a device that's offline.
const TTL_SECONDS: u32 = 24 * 60 * 60;
/// Failed rows are kept this long, for the status page's count, then deleted; sent ones an hour, for the test limit.
const KEEP_FAILED_DAYS: i64 = 7;
const KEEP_SENT_HOURS: i64 = 1;

/// A browser's `PushSubscription.toJSON()`, as the app sends it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewSubscription {
    pub endpoint: String,
    pub keys: Keys,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Keys {
    pub p256dh: String,
    pub auth: String,
}

/// A device in the settings' list (PU-4).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: Uuid,
    pub platform: String,
    /// The browser's user agent, for the app to name the device ("Chrome on Android").
    pub user_agent: Option<String>,
    /// This browser's own subscription (the session that asked for it).
    pub this_device: bool,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    #[serde(with = "platform::instant::option")]
    pub last_used_at: Option<OffsetDateTime>,
}

/// Why a subscription was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// Not a push service we send to (`platform::egress::push_allowed`).
    Endpoint,
    /// `p256dh` isn't a P-256 point or `auth` isn't 16 bytes.
    Keys,
}

/// The session's fingerprint stored with a subscription, so signing out removes that device's (Java's logout handler
/// computes the same: SHA-256 of the session id, hex). A Rust session (#597 C1: `rs:<its record's hash>`, as the
/// sign-in check names it) is named by that hash, as Java's revocations name it.
#[must_use]
pub fn session_hash(session_id: &str) -> String {
    if let Some(hash) = session_id.strip_prefix("rs:") {
        return hash.to_owned();
    }
    Sha256::digest(session_id.as_bytes()).iter().fold(String::with_capacity(64), |mut hex, b| {
        use std::fmt::Write as _;
        let _ = write!(hex, "{b:02x}");
        hex
    })
}

/// Adds this browser's subscription, or moves it to me when the endpoint is known (someone else signed in on the same
/// browser). Past [`MAX_DEVICES`], my oldest go. The page sends it again on each load (#1423): that marks it seen and
/// binds it to this session, so after signing in again it follows the new session without a word.
///
/// # Errors
/// [`Refused`] for a bad subscription; a database error.
pub async fn subscribe(
    conn: &mut PgConnection,
    me: Uuid,
    session: Option<&str>,
    new: &NewSubscription,
    user_agent: Option<&str>,
    now: OffsetDateTime,
) -> Result<Result<Device, Refused>, sqlx::Error> {
    if !Url::parse(&new.endpoint).is_ok_and(|u| platform::egress::push_allowed(&u)) || new.endpoint.len() > 1024 {
        return Ok(Err(Refused::Endpoint));
    }
    if new.keys.p256dh.len() > 128
        || new.keys.auth.len() > 64
        || DeviceKeys::parse(&new.keys.p256dh, &new.keys.auth).is_none()
    {
        return Ok(Err(Refused::Keys));
    }
    let agent = user_agent.map(|a| a.chars().take(255).collect::<String>());
    let hash = session.map(session_hash);
    let row = sqlx::query!(
        // #541: a browser that moves to another account takes none of the last one's waiting pushes with it, and
        // every subscribe marks the subscription seen (#1423: web devices not seen for a while are forgotten).
        r#"WITH moved AS (
               DELETE FROM notification.push_deliveries d USING notification.push_subscriptions s
               WHERE d.subscription_id = s.id AND s.endpoint = $3 AND s.user_id <> $2
           )
           INSERT INTO notification.push_subscriptions
               (id, user_id, platform, endpoint, p256dh, auth, user_agent, session_hash, created_at, seen_at)
           VALUES ($1, $2, 'web', $3, $4, $5, $6, $7, $8, $8)
           ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh,
               auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent, session_hash = EXCLUDED.session_hash,
               seen_at = EXCLUDED.seen_at
           RETURNING id, platform, user_agent, created_at, last_used_at"#,
        Uuid::now_v7(),
        me,
        new.endpoint,
        new.keys.p256dh,
        new.keys.auth,
        agent,
        hash,
        now
    )
    .fetch_one(&mut *conn)
    .await?;
    sqlx::query!(
        "DELETE FROM notification.push_subscriptions WHERE id IN (
             SELECT id FROM notification.push_subscriptions WHERE user_id = $1
             ORDER BY created_at DESC, id DESC OFFSET $2)",
        me,
        MAX_DEVICES
    )
    .execute(&mut *conn)
    .await?;
    Ok(Ok(Device {
        id: row.id,
        platform: row.platform,
        user_agent: row.user_agent,
        this_device: true,
        created_at: row.created_at,
        last_used_at: row.last_used_at,
    }))
}

/// My devices, newest first.
///
/// # Errors
/// A database error.
pub async fn list(conn: &mut PgConnection, me: Uuid, session: Option<&str>) -> Result<Vec<Device>, sqlx::Error> {
    let hash = session.map(session_hash);
    let rows = sqlx::query!(
        "SELECT id, platform, user_agent, session_hash, created_at, last_used_at FROM notification.push_subscriptions
         WHERE user_id = $1 ORDER BY created_at DESC, id DESC",
        me
    )
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| Device {
            id: r.id,
            platform: r.platform,
            user_agent: r.user_agent,
            this_device: hash.is_some() && r.session_hash == hash,
            created_at: r.created_at,
            last_used_at: r.last_used_at,
        })
        .collect())
}

/// Removes one of my devices; someone else's id changes nothing. Whether one was removed.
///
/// # Errors
/// A database error.
pub async fn remove(conn: &mut PgConnection, me: Uuid, id: Uuid) -> Result<bool, sqlx::Error> {
    let done = sqlx::query!("DELETE FROM notification.push_subscriptions WHERE id = $1 AND user_id = $2", id, me)
        .execute(conn)
        .await?;
    Ok(done.rows_affected() > 0)
}

/// Java's `identity.signed_out`: a browser signed out, or all of someone's browsers but one (or all of them) were.
pub const SIGNED_OUT: &str = "identity.signed_out";

/// [`SIGNED_OUT`]'s payload: `sessionHash` for one browser; otherwise every device but `keptSessionHash`'s.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedOut {
    pub user_id: Uuid,
    pub session_hash: Option<String>,
    pub kept_session_hash: Option<String>,
}

/// A signed-out browser gets no more pushes: its subscription goes (and its queued pushes with it). Returns how many
/// went.
///
/// # Errors
/// A database error.
pub async fn signed_out(pool: &PgPool, event: &SignedOut) -> Result<u64, sqlx::Error> {
    let done = match &event.session_hash {
        Some(hash) => {
            sqlx::query!(
                "DELETE FROM notification.push_subscriptions WHERE user_id = $1 AND session_hash = $2",
                event.user_id,
                hash
            )
            .execute(pool)
            .await?
        }
        None => {
            sqlx::query!(
                "DELETE FROM notification.push_subscriptions
                 WHERE user_id = $1 AND session_hash IS DISTINCT FROM $2",
                event.user_id,
                event.kept_session_hash
            )
            .execute(pool)
            .await?
        }
    };
    Ok(done.rows_affected())
}

/// #597 C1's `identity.session_converted`: a browser's login moved from Java's session to a Rust one.
pub const SESSION_CONVERTED: &str = "identity.session_converted";

/// [`SESSION_CONVERTED`]'s payload: the push devices' old session hash and their new one.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionConverted {
    pub user_id: Uuid,
    pub from: String,
    pub to: String,
}

/// The browser's push devices follow its login, so a later logout of the Rust session stops them. How many moved.
///
/// # Errors
/// A database error.
pub async fn session_converted(pool: &PgPool, event: &SessionConverted) -> Result<u64, sqlx::Error> {
    let done = sqlx::query!(
        "UPDATE notification.push_subscriptions SET session_hash = $3 WHERE user_id = $1 AND session_hash = $2",
        event.user_id,
        event.from,
        event.to
    )
    .execute(pool)
    .await?;
    Ok(done.rows_affected())
}

/// Settings that aren't per type (U-39).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub show_message_text: bool,
}

/// # Errors
/// A database error.
pub async fn settings(conn: &mut PgConnection, me: Uuid) -> Result<Settings, sqlx::Error> {
    let show = sqlx::query_scalar!("SELECT show_message_text FROM notification.settings WHERE user_id = $1", me)
        .fetch_optional(conn)
        .await?;
    Ok(Settings { show_message_text: show.unwrap_or(true) })
}

/// # Errors
/// A database error.
pub async fn save_settings(conn: &mut PgConnection, me: Uuid, new: Settings) -> Result<Settings, sqlx::Error> {
    sqlx::query!(
        "INSERT INTO notification.settings (user_id, show_message_text) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET show_message_text = EXCLUDED.show_message_text",
        me,
        new.show_message_text
    )
    .execute(conn)
    .await?;
    Ok(new)
}

/// The grouping tag (PU-5): a new push with the same tag replaces the old one on the device.
fn tag(kind: Type, data: &Value, notification: Uuid) -> String {
    let id = |key: &str| data.get(key).and_then(Value::as_str).map(str::to_owned);
    if matches!(kind, Type::FriendRequestReceived | Type::FriendRequestAccepted) {
        // #1070 (NM-7): one tag per person, so a second person's request doesn't replace the first's
        id("userId").map_or_else(|| "friend".to_owned(), |person| format!("friend:{person}"))
    } else if let Some(conversation) = id("conversationId") {
        // #1378: a conversation's pushes replace each other, and opening it clears them (the app's clear-on-open)
        format!("dm:{conversation}")
    } else if let Some(event) = id("eventId") {
        format!("event:{event}")
    } else if let Some(post) = id("postId") {
        format!("post:{post}")
    } else {
        format!("n:{notification}")
    }
}

/// #1257: an event's reminder, change, cancellation or new host replaces the push before it under the same tag (the tray
/// stays tidy) but still sounds, so a same-day "Moved" or "Cancelled" isn't silent.
const fn renotify(kind: Type) -> bool {
    matches!(kind, Type::EventReminder | Type::EventUpdated | Type::EventCancelled | Type::EventHostChanged)
}

/// The first [`BODY_CHARS`] characters, with an ellipsis when cut.
fn first_chars(text: &str) -> String {
    let mut out: String = text.chars().take(BODY_CHARS).collect();
    if text.chars().nth(BODY_CHARS).is_some() {
        out.pop();
        out.push('…');
    }
    out
}

/// HR-8 (#598 F2): an answer's or a question's push shows the request's title, never their words (#1148).
const fn shows_request_title(kind: Type) -> bool {
    matches!(kind, Type::SupportTicketReplied | Type::SupportTicketUpdated)
}

/// The request's title (the notice's `requestTitle`), and nothing with "Show message text in push" off.
fn request_title(draft: &Draft, hide: bool) -> Option<String> {
    let title = draft.data.get("requestTitle").and_then(serde_json::Value::as_str)?;
    (!hide).then(|| first_chars(title))
}

/// #541: the push body with "Show message text in push" off: Clubroom's own words stay, an event's and a help
/// reply's go (the title says enough), any other says to open Clubroom.
fn hidden_body(draft: &Draft) -> Option<String> {
    let body = draft.body.as_deref()?;
    if crate::hidden::drops_body(draft.kind) {
        None
    } else if draft.kind.body_is_ours() {
        Some(first_chars(body))
    } else {
        Some("Open Clubroom to read it.".to_owned())
    }
}

/// Queues a push to every device of these recipients, for their freshly inserted rows (`(notification id,
/// recipient)`), in the dispatcher's transaction. With "Show message text in push" off, a comment or reply pushes its
/// title only (U-39). Returns how many were queued.
///
/// # Errors
/// A database error.
pub async fn queue(
    conn: &mut PgConnection,
    rows: &[(Uuid, Uuid)],
    draft: &Draft,
    actor: Option<Uuid>,
    now: OffsetDateTime,
) -> Result<usize, sqlx::Error> {
    if rows.is_empty() {
        return Ok(0);
    }
    let recipients: Vec<Uuid> = rows.iter().map(|(_, r)| *r).collect();
    let devices = sqlx::query!(
        "SELECT id, user_id FROM notification.push_subscriptions
         WHERE user_id = ANY($1) AND platform = 'web' AND seen_at >= $2",
        &recipients,
        now - STALE_AFTER
    )
    .fetch_all(&mut *conn)
    .await?;
    if devices.is_empty() {
        return Ok(0);
    }
    // #541: with "Show message text in push" off, only Clubroom's own words reach the lock screen
    let hidden: Vec<Uuid> = sqlx::query_scalar!(
        "SELECT user_id FROM notification.settings WHERE user_id = ANY($1) AND NOT show_message_text",
        &recipients
    )
    .fetch_all(&mut *conn)
    .await?;
    // A post, comment, event or goal deleted before the push goes sends none (the design lead, the code review)
    if crate::hidden::gone(conn, draft.kind, &draft.data, &draft.dedup_key).await? {
        return Ok(0);
    }
    let Some(said) = payloads_of(conn, rows, draft, actor, &hidden).await? else { return Ok(0) };
    let urgency = if draft.kind.security() || draft.kind.locked() { "high" } else { "normal" };
    let (mut ids, mut subscriptions, mut notifications, mut payloads) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for ((notification, recipient), payload) in rows.iter().zip(said) {
        for device in devices.iter().filter(|d| d.user_id == *recipient) {
            ids.push(Uuid::now_v7());
            subscriptions.push(device.id);
            notifications.push(*notification);
            payloads.push(payload.clone());
        }
    }
    sqlx::query!(
        "INSERT INTO notification.push_deliveries (id, subscription_id, notification_id, payload, urgency, next_attempt_at, created_at)
         SELECT u.id, u.subscription, u.notification, u.payload, $5, $6, $6
         FROM UNNEST($1::uuid[], $2::uuid[], $3::uuid[], $4::jsonb[]) AS u(id, subscription, notification, payload)",
        &ids,
        &subscriptions,
        &notifications,
        &payloads,
        urgency,
        now
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!("SELECT pg_notify($1, '')", CHANNEL).execute(&mut *conn).await?;
    Ok(ids.len())
}

/// Each row's push payload (`rows`' order), as its recipient's lock screen may show it; none when the thing it's about
/// is gone (nothing is pushed).
async fn payloads_of(
    conn: &mut PgConnection,
    rows: &[(Uuid, Uuid)],
    draft: &Draft,
    actor: Option<Uuid>,
    hidden: &[Uuid],
) -> Result<Option<Vec<serde_json::Value>>, sqlx::Error> {
    let neutral_title = match crate::hidden::title(conn, draft, actor).await? {
        crate::hidden::Said::Gone => return Ok(None),
        crate::hidden::Said::Title(title) => Some(title),
        crate::hidden::Said::Keep => None,
    };
    let icon = match actor {
        Some(actor) => sqlx::query_scalar!("SELECT avatar_url FROM identity.users WHERE id = $1", actor)
            .fetch_optional(&mut *conn)
            .await?
            .flatten(),
        None => None,
    };
    let mut payloads = Vec::with_capacity(rows.len());
    for (notification, recipient) in rows {
        let hide = hidden.contains(recipient);
        let body = if shows_request_title(draft.kind) {
            request_title(draft, hide)
        } else if crate::hidden::never_body(draft.kind) {
            None
        } else if hide {
            hidden_body(draft)
        } else {
            draft.body.as_deref().map(first_chars)
        };
        let title = match &neutral_title {
            Some(neutral) if hide || crate::hidden::always_quiet(draft.kind) => neutral.as_str(), // HR-8
            _ => draft.title.as_str(),
        };
        payloads.push(json!({
            "title": title,
            "body": body,
            "link": draft.link,
            "tag": tag(draft.kind, &draft.data, *notification),
            "icon": icon,
            "renotify": renotify(draft.kind),
            "type": draft.kind.name(),
            "notificationId": notification,
        }));
    }
    Ok(Some(payloads))
}

/// #1730: the pushes still waiting for these notices (said again in place: `(notification id, recipient)`) go with
/// these words: the one alert isn't lost, and never says an old count. How many were changed.
///
/// # Errors
/// A database error.
pub async fn retitle_waiting(
    conn: &mut PgConnection,
    rows: &[(Uuid, Uuid)],
    draft: &Draft,
    actor: Option<Uuid>,
) -> Result<u64, sqlx::Error> {
    let ids: Vec<Uuid> = rows.iter().map(|(n, _)| *n).collect();
    let waiting = sqlx::query_scalar!(
        "SELECT EXISTS (SELECT 1 FROM notification.push_deliveries
                         WHERE notification_id = ANY($1) AND sent_at IS NULL AND failed_at IS NULL) AS \"waiting!\"",
        &ids
    )
    .fetch_one(&mut *conn)
    .await?;
    // a thing deleted since sends none (as `queue`); the sender drops what waits for it
    if !waiting || crate::hidden::gone(conn, draft.kind, &draft.data, &draft.dedup_key).await? {
        return Ok(0);
    }
    let recipients: Vec<Uuid> = rows.iter().map(|(_, r)| *r).collect();
    let hidden: Vec<Uuid> = sqlx::query_scalar!(
        "SELECT user_id FROM notification.settings WHERE user_id = ANY($1) AND NOT show_message_text",
        &recipients
    )
    .fetch_all(&mut *conn)
    .await?;
    let Some(payloads) = payloads_of(conn, rows, draft, actor, &hidden).await? else { return Ok(0) };
    let done = sqlx::query!(
        "UPDATE notification.push_deliveries d SET payload = u.payload
         FROM UNNEST($1::uuid[], $2::jsonb[]) AS u(notification, payload)
         WHERE d.notification_id = u.notification AND d.sent_at IS NULL AND d.failed_at IS NULL",
        &ids,
        &payloads
    )
    .execute(&mut *conn)
    .await?;
    Ok(done.rows_affected())
}

/// Why a test wasn't queued.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TestRefused {
    NotMine,
    /// Three already this hour: the next one may go at this moment.
    TooMany(OffsetDateTime),
}

/// "Send a test" (PU-4) to one of my devices, at most [`TESTS_PER_HOUR`] an hour. #1315 (TP-1): a test always
/// arrives: it's queued straight to the device, never through `dispatch`, so Busy, per-type choices and quiet hours
/// (which hold notification rows) never apply to it. Keep it that way when quiet hours come to the sender.
///
/// # Errors
/// [`TestRefused`]; a database error.
pub async fn queue_test(
    conn: &mut PgConnection,
    me: Uuid,
    device: Uuid,
    now: OffsetDateTime,
) -> Result<Result<(), TestRefused>, sqlx::Error> {
    let mine = sqlx::query_scalar!(
        "SELECT id FROM notification.push_subscriptions WHERE id = $1 AND user_id = $2 FOR UPDATE",
        device,
        me
    )
    .fetch_optional(&mut *conn)
    .await?;
    if mine.is_none() {
        return Ok(Err(TestRefused::NotMine));
    }
    let recent = sqlx::query_scalar!(
        "SELECT created_at FROM notification.push_deliveries
         WHERE subscription_id = $1 AND payload->>'type' = 'TEST' AND created_at > $2 ORDER BY created_at",
        device,
        now - time::Duration::hours(1)
    )
    .fetch_all(&mut *conn)
    .await?;
    if i64::try_from(recent.len()).unwrap_or(i64::MAX) >= TESTS_PER_HOUR {
        // TP-2: the oldest of this hour's tests leaves the hour first.
        return Ok(Err(TestRefused::TooMany(recent[0] + time::Duration::hours(1))));
    }
    let payload = json!({
        "title": "Notifications are on",
        "body": "You'll get messages, mentions and reminders here.",
        "link": "/settings/notifications",
        "tag": "test",
        "icon": null,
        "renotify": false,
        "type": "TEST",
    });
    sqlx::query!(
        "INSERT INTO notification.push_deliveries (id, subscription_id, payload, urgency, next_attempt_at, created_at)
         VALUES ($1, $2, $3, 'high', $4, $4)",
        Uuid::now_v7(),
        device,
        payload,
        now
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!("SELECT pg_notify($1, '')", CHANNEL).execute(&mut *conn).await?;
    Ok(Ok(()))
}

/// What sends: the guarded push client, or, in tests, a recorder whose answers are scripted.
#[derive(Clone)]
pub enum Sender {
    Http(PushClient),
    Memory(Arc<Mutex<Memory>>),
}

/// One recorded push: the endpoint, the headers, the encrypted body.
pub type Recorded = (String, Vec<(String, String)>, Vec<u8>);

/// The recorder's state: what it was sent (endpoint, headers, body) and the status it answers per endpoint (201 when
/// none is set).
#[derive(Debug, Default)]
pub struct Memory {
    pub sent: Vec<Recorded>,
    pub answers: std::collections::HashMap<String, PushAnswer>,
    pub failing: Option<String>,
}

impl Sender {
    /// # Errors
    /// The TLS configuration can't be built.
    pub fn http() -> Result<Self, String> {
        Ok(Self::Http(PushClient::new("Clubroom push")?))
    }

    #[must_use]
    pub fn memory() -> (Self, Arc<Mutex<Memory>>) {
        let memory = Arc::new(Mutex::new(Memory::default()));
        (Self::Memory(memory.clone()), memory)
    }

    async fn post(&self, url: &Url, headers: &[(&str, String)], body: Vec<u8>) -> Result<PushAnswer, String> {
        match self {
            Self::Http(client) => client.post(url, headers, body).await,
            Self::Memory(memory) => {
                let mut m = memory.lock().map_err(|_| "poisoned".to_owned())?;
                if let Some(failing) = &m.failing {
                    return Err(failing.clone());
                }
                let headers = headers.iter().map(|(k, v)| ((*k).to_owned(), v.clone())).collect();
                m.sent.push((url.to_string(), headers, body));
                Ok(m.answers.get(url.as_str()).copied().unwrap_or(PushAnswer { status: 201, retry_after: None }))
            }
        }
    }
}

/// What happened to one push.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Sent,
    /// 404 or 410: the device unsubscribed; its subscription is gone.
    Gone,
    /// Tried again later (429, 5xx, no answer).
    Retry,
    /// Given up: another 4xx, or the last attempt.
    Failed,
    /// Not sent: what it's about went in the meantime (#541).
    Dropped,
}

#[derive(Debug)]
struct Due {
    id: Uuid,
    subscription: Uuid,
    user_id: Uuid,
    endpoint: String,
    p256dh: String,
    auth: String,
    payload: Value,
    urgency: String,
    attempts: i32,
    notification_id: Option<Uuid>,
}

/// Sends the pushes that are due, one claimed batch.
///
/// # Errors
/// A database error.
pub async fn send_due(
    pool: &PgPool,
    sender: &Sender,
    vapid: &Vapid,
    now: OffsetDateTime,
) -> Result<Vec<Outcome>, sqlx::Error> {
    let lease = now + LEASE;
    // #1423: a browser not seen for a session's length goes, with whatever was still queued for it.
    sqlx::query!(
        "DELETE FROM notification.push_subscriptions WHERE platform = 'web' AND seen_at < $1",
        now - STALE_AFTER
    )
    .execute(pool)
    .await?;
    let due = sqlx::query_as!(
        Due,
        r#"WITH claimed AS (
               SELECT d.id FROM notification.push_deliveries d
               WHERE d.failed_at IS NULL AND d.sent_at IS NULL AND d.next_attempt_at <= $1 AND (d.claimed_until IS NULL OR d.claimed_until <= $1)
               ORDER BY d.next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED)
           UPDATE notification.push_deliveries d SET claimed_until = $3
           FROM claimed, notification.push_subscriptions s
           WHERE d.id = claimed.id AND s.id = d.subscription_id
           RETURNING d.id, d.subscription_id AS subscription, s.user_id, s.endpoint, s.p256dh, s.auth, d.payload,
                     d.urgency, d.attempts, d.notification_id"#,
        now,
        BATCH,
        lease
    )
    .fetch_all(pool)
    .await?;
    let mut outcomes = Vec::with_capacity(due.len());
    for row in due {
        let outcome = send_one(pool, sender, vapid, &row, now).await;
        outcomes.push(outcome.0);
        mark(pool, &row, outcome, now).await?;
    }
    sqlx::query!(
        "DELETE FROM notification.push_deliveries WHERE failed_at < $1 OR sent_at < $2",
        now - time::Duration::days(KEEP_FAILED_DAYS),
        now - time::Duration::hours(KEEP_SENT_HOURS)
    )
    .execute(pool)
    .await?;
    Ok(outcomes)
}

/// The outcome, with the error to keep (the step and the status, never a body) and the server's wait.
async fn send_one(
    pool: &PgPool,
    sender: &Sender,
    vapid: &Vapid,
    row: &Due,
    now: OffsetDateTime,
) -> (Outcome, Option<String>, Option<u64>) {
    let (Ok(endpoint), Some(keys)) = (Url::parse(&row.endpoint), DeviceKeys::parse(&row.p256dh, &row.auth)) else {
        return (Outcome::Failed, Some("the subscription isn't valid".to_owned()), None);
    };
    if let Some(notification) = row.notification_id {
        match still_there(pool, notification, row.user_id).await {
            Ok(false) => return (Outcome::Dropped, None, None),
            Ok(true) => {}
            Err(_) => return (Outcome::Retry, Some("checking the notice".to_owned()), None),
        }
    }
    let mut payload = row.payload.clone();
    if payload["type"] != "TEST" {
        let unread = sqlx::query_scalar!(
            r#"SELECT count(*) AS "n!" FROM notification.notifications WHERE recipient_id = $1 AND in_app AND read_at IS NULL"#,
            row.user_id
        )
        .fetch_one(pool)
        .await
        .unwrap_or(0);
        payload["unread"] = json!(unread);
    }
    let Ok(body) = keys.encrypt(payload.to_string().as_bytes()) else {
        return (Outcome::Failed, Some("couldn't encrypt".to_owned()), None);
    };
    let headers = [
        ("authorization", vapid.authorization(&endpoint, now)),
        ("content-encoding", "aes128gcm".to_owned()),
        ("content-type", "application/octet-stream".to_owned()),
        ("ttl", TTL_SECONDS.to_string()),
        ("urgency", row.urgency.clone()),
    ];
    match sender.post(&endpoint, &headers, body).await {
        Ok(PushAnswer { status: 200..=202, .. }) => (Outcome::Sent, None, None),
        Ok(PushAnswer { status: 404 | 410, .. }) => (Outcome::Gone, None, None),
        Ok(PushAnswer { status: status @ (429 | 500..=599), retry_after }) => {
            (Outcome::Retry, Some(format!("the push service answered {status}")), retry_after)
        }
        Ok(PushAnswer { status, .. }) => (Outcome::Failed, Some(format!("the push service answered {status}")), None),
        Err(error) => (Outcome::Retry, Some(format!("posting: {error}")), None),
    }
}

/// The code review on #541: what the notice is about is looked at again just before sending, since a push can wait.
/// #1482: and whether its person may still read where it happened (a reminder for an event they can no longer see
/// isn't sent).
async fn still_there(pool: &PgPool, notification: Uuid, person: Uuid) -> Result<bool, sqlx::Error> {
    let Some(n) =
        sqlx::query!("SELECT type, data, dedup_key FROM notification.notifications WHERE id = $1", notification)
            .fetch_optional(pool)
            .await?
    else {
        return Ok(true); // read and cleaned up, say: nothing says it's gone
    };
    let Some(kind) = Type::parse(&n.r#type) else {
        return Ok(true);
    };
    let mut conn = pool.acquire().await?;
    if crate::hidden::gone(&mut conn, kind, &n.data, &n.dedup_key).await? {
        return Ok(false);
    }
    // the id the notice names, when it's one (a test's or an old row's may not be)
    let id = |key: &str| n.data.get(key).and_then(Value::as_str).and_then(|s| Uuid::parse_str(s).ok());
    let space = match n.r#type.as_str() {
        "NEW_POST" | "NEW_COMMENT" | "NEW_REPLY" => match id("postId") {
            Some(post) => {
                sqlx::query_scalar!("SELECT space_id FROM forum.posts WHERE id = $1", post)
                    .fetch_optional(&mut *conn)
                    .await?
            }
            None => None,
        },
        kind if kind.starts_with("EVENT_") => match id("eventId") {
            Some(event) => {
                sqlx::query_scalar!("SELECT space_id FROM calendar.events WHERE id = $1", event)
                    .fetch_optional(&mut *conn)
                    .await?
            }
            None => None,
        },
        _ => None,
    };
    let Some(space) = space else { return Ok(true) };
    let readable = clubs::spaces::readable(&mut conn, &[space], clubs::Actor { user: person, admin: false }).await?;
    Ok(readable.contains(&space))
}

async fn mark(
    pool: &PgPool,
    row: &Due,
    (outcome, error, retry_after): (Outcome, Option<String>, Option<u64>),
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    match outcome {
        Outcome::Sent => {
            sqlx::query!(
                "UPDATE notification.push_deliveries SET sent_at = $2, claimed_until = NULL WHERE id = $1",
                row.id,
                now
            )
            .execute(pool)
            .await?;
            sqlx::query!(
                "UPDATE notification.push_subscriptions SET last_used_at = $2 WHERE id = $1",
                row.subscription,
                now
            )
            .execute(pool)
            .await?;
        }
        Outcome::Dropped => {
            sqlx::query!("DELETE FROM notification.push_deliveries WHERE id = $1", row.id).execute(pool).await?;
        }
        Outcome::Gone => {
            // Its other pushes go with it (ON DELETE CASCADE).
            sqlx::query!("DELETE FROM notification.push_subscriptions WHERE id = $1", row.subscription)
                .execute(pool)
                .await?;
        }
        Outcome::Retry | Outcome::Failed => {
            let attempts = row.attempts + 1;
            let given_up = outcome == Outcome::Failed || attempts >= MAX_ATTEMPTS;
            let wait = retry_after
                .map(|s| time::Duration::seconds(i64::try_from(s.min(3600)).unwrap_or(3600)))
                .map_or_else(|| wait_after(attempts), |asked| asked.max(wait_after(attempts)));
            sqlx::query!(
                "UPDATE notification.push_deliveries
                 SET attempts = $2, last_error = $3, claimed_until = NULL, next_attempt_at = $4,
                     failed_at = CASE WHEN $5 THEN $6::timestamptz ELSE NULL END
                 WHERE id = $1",
                row.id,
                attempts,
                error.map(|e| e.chars().take(120).collect::<String>()),
                now + wait,
                given_up,
                now
            )
            .execute(pool)
            .await?;
        }
    }
    Ok(())
}

/// Pushes that gave up in the last hour, for the status page.
///
/// # Errors
/// A database error.
pub async fn failed_last_hour(pool: &PgPool, now: OffsetDateTime) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM notification.push_deliveries WHERE failed_at > $1"#,
        now - time::Duration::hours(1)
    )
    .fetch_one(pool)
    .await
}

/// Sends until `shutdown` completes: at once when a push is queued ([`CHANNEL`]), and every [`POLL`] for retries.
/// The `push` role runs it; several at once share the rows.
pub async fn send_periodically(pool: PgPool, sender: Sender, vapid: Vapid, shutdown: impl Future<Output = ()>) {
    tokio::pin!(shutdown);
    let mut listener: Option<PgListener> = None;
    loop {
        if listener.is_none() {
            listener = listen(&pool).await;
        }
        let full = match send_due(&pool, &sender, &vapid, OffsetDateTime::now_utc()).await {
            Ok(outcomes) => i64::try_from(outcomes.len()).unwrap_or(i64::MAX) >= BATCH,
            Err(error) => {
                tracing::warn!(%error, "push: couldn't send");
                false
            }
        };
        if full {
            continue;
        }
        let woken = async {
            match listener.as_mut() {
                Some(l) => l.recv().await.map(|_| ()),
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = &mut shutdown => return,
            result = woken => if let Err(error) = result {
                tracing::warn!(%error, "push: lost LISTEN, polling until it's back");
                listener = None;
                tokio::time::sleep(POLL).await;
            },
            () = tokio::time::sleep(POLL) => {}
        }
    }
}

async fn listen(pool: &PgPool) -> Option<PgListener> {
    let mut listener = PgListener::connect_with(pool).await.ok()?;
    listener.listen(CHANNEL).await.ok()?;
    Some(listener)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_group_what_belongs_together() {
        let n = Uuid::nil();
        assert_eq!(tag(Type::EventReminder, &json!({"eventId": "e1"}), n), "event:e1");
        assert_eq!(tag(Type::NewComment, &json!({"postId": "p1"}), n), "post:p1");
        assert_eq!(tag(Type::FriendRequestReceived, &json!({}), n), "friend");
        assert_eq!(tag(Type::FriendRequestReceived, &json!({"userId": "u1"}), n), "friend:u1"); // NM-7: per person
        assert_eq!(tag(Type::FriendRequestAccepted, &json!({"userId": "u2"}), n), "friend:u2");
        assert_eq!(tag(Type::NewDirectMessage, &json!({"conversationId": "c1"}), n), "dm:c1");
        assert_eq!(tag(Type::ClubApproved, &json!({"clubId": "c"}), n), format!("n:{n}"));
    }

    #[test]
    fn event_changes_replace_the_last_push_with_a_sound() {
        for kind in [Type::EventReminder, Type::EventUpdated, Type::EventCancelled, Type::EventHostChanged] {
            assert!(renotify(kind), "{kind:?}");
        }
        assert!(
            !renotify(Type::NewComment) && !renotify(Type::EventScheduled) && !renotify(Type::FriendRequestReceived)
        );
    }

    #[test]
    fn bodies_keep_the_first_120_characters() {
        assert_eq!(first_chars("short"), "short");
        let long = "é".repeat(130);
        let cut = first_chars(&long);
        assert_eq!(cut.chars().count(), 120);
        assert!(cut.ends_with('…'));
        assert_eq!(first_chars(&"a".repeat(120)), "a".repeat(120));
    }

    #[test]
    fn a_session_s_fingerprint_is_sha_256_hex() {
        assert_eq!(session_hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
