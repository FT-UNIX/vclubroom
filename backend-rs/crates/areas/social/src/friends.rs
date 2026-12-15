//! Friends (E26-S01, ported in #1320), as Java's `FriendService`. Declining is silent: the request leaves the
//! recipient's list and its sender keeps seeing it as waiting. Asking someone who already asked me accepts their
//! request. I can't ask someone I blocked; asking someone who blocked me looks the same as any waiting request but never
//! reaches them (E25-S01: a block stays silent). Friendships are stored once per pair, the smaller id first as Postgres
//! orders uuids (`least`/`greatest` in SQL). The notices go through the outbox in the same transaction (§8).

use domain::problem::Problem;
use identity::UserSummary;
use platform::outbox::{self, Target};
use serde::Serialize;
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Error;

/// Outgoing requests waiting at once, declined ones included (their senders can't tell).
pub const MAX_WAITING: i64 = 50;

/// Where I stand with someone: `NONE`, `REQUESTED` (I asked), `RECEIVED` (they asked and I haven't declined) or
/// `FRIENDS`; `request_id` for `REQUESTED` and `RECEIVED` (Java's `FriendshipView`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FriendshipView {
    pub status: &'static str,
    pub request_id: Option<Uuid>,
}

impl FriendshipView {
    pub const NONE: Self = Self { status: "NONE", request_id: None };
    pub const FRIENDS: Self = Self { status: "FRIENDS", request_id: None };

    const fn requested(id: Uuid) -> Self {
        Self { status: "REQUESTED", request_id: Some(id) }
    }
}

/// One of my friends.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FriendView {
    pub person: UserSummary,
    #[serde(with = "platform::instant")]
    pub since: OffsetDateTime,
}

/// A friend request I received or sent.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FriendRequestView {
    pub id: Uuid,
    pub person: UserSummary,
    #[serde(with = "platform::instant")]
    pub sent_at: OffsetDateTime,
}

/// Requests waiting on me, and mine waiting on others (declined ones too, silently).
#[derive(Debug, Clone, Serialize)]
pub struct FriendRequestsView {
    pub received: Vec<FriendRequestView>,
    pub sent: Vec<FriendRequestView>,
}

/// `cancelled`: a declined request its sender withdrew. It stays, so a decline isn't undone by asking again.
#[derive(Debug, Clone, Copy)]
struct Request {
    id: Uuid,
    sender: Uuid,
    recipient: Uuid,
    declined: bool,
    cancelled: bool,
}

fn refused(status: u16, code: &str, detail: &str) -> Error {
    Error::refused(Problem::new(status, code, detail))
}

fn gone() -> Error {
    refused(404, "FRIEND_REQUEST_NOT_FOUND", "This friend request doesn't exist any more.")
}

/// As Java stores an instant: whole microseconds.
fn micros(t: OffsetDateTime) -> OffsetDateTime {
    t.replace_nanosecond(t.nanosecond() / 1000 * 1000).unwrap_or(t)
}

/// The code review on #1320: a request, an acceptance and a block between the same two people take turns, so an
/// acceptance can't slip past a block made at the same moment. One lock per pair, the same whichever side asks, held
/// until the transaction ends.
///
/// # Errors
/// The database's.
pub async fn lock_pair(conn: &mut PgConnection, a: Uuid, b: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT 1 AS "locked!" FROM (SELECT pg_advisory_xact_lock(
               hashtextextended('social:' || least($1::uuid, $2::uuid)::text || greatest($1::uuid, $2::uuid)::text, 0))) l"#,
        a,
        b
    )
    .fetch_one(&mut *conn)
    .await?;
    Ok(())
}

async fn has_blocked(conn: &mut PgConnection, by: Uuid, who: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM identity.blocks WHERE blocker_id = $1 AND blocked_id = $2) AS "blocked!""#,
        by,
        who
    )
    .fetch_one(&mut *conn)
    .await
}

async fn exists(conn: &mut PgConnection, user: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(r#"SELECT EXISTS (SELECT 1 FROM identity.users WHERE id = $1) AS "found!""#, user)
        .fetch_one(&mut *conn)
        .await
}

/// Whether two people are friends.
///
/// # Errors
/// The database's.
pub async fn are_friends(conn: &mut PgConnection, a: Uuid, b: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM social.friendships WHERE user_a = least($1::uuid, $2::uuid)
                                                         AND user_b = greatest($1::uuid, $2::uuid)) AS "friends!""#,
        a,
        b
    )
    .fetch_one(&mut *conn)
    .await
}

async fn request(conn: &mut PgConnection, sender: Uuid, recipient: Uuid) -> Result<Option<Request>, sqlx::Error> {
    let found = sqlx::query!(
        r#"SELECT id, sender_id, recipient_id, declined_at IS NOT NULL AS "declined!", cancelled_at IS NOT NULL AS "cancelled!"
           FROM social.friend_requests WHERE sender_id = $1 AND recipient_id = $2"#,
        sender,
        recipient
    )
    .fetch_optional(&mut *conn)
    .await?;
    Ok(found.map(|r| Request {
        id: r.id,
        sender: r.sender_id,
        recipient: r.recipient_id,
        declined: r.declined,
        cancelled: r.cancelled,
    }))
}

async fn by_id(conn: &mut PgConnection, id: Uuid) -> Result<Option<Request>, sqlx::Error> {
    let found = sqlx::query!(
        r#"SELECT id, sender_id, recipient_id, declined_at IS NOT NULL AS "declined!", cancelled_at IS NOT NULL AS "cancelled!"
           FROM social.friend_requests WHERE id = $1"#,
        id
    )
    .fetch_optional(&mut *conn)
    .await?;
    Ok(found.map(|r| Request {
        id: r.id,
        sender: r.sender_id,
        recipient: r.recipient_id,
        declined: r.declined,
        cancelled: r.cancelled,
    }))
}

/// Asks `them` to be friends; where we stand afterwards (`REQUESTED`, or `FRIENDS` when they had asked me).
///
/// # Errors
/// Java's refusals, in its order; the database's.
pub async fn send(conn: &mut PgConnection, me: Uuid, them: Uuid, now: OffsetDateTime) -> Result<FriendshipView, Error> {
    if me == them {
        return Err(refused(400, "CANNOT_FRIEND_YOURSELF", "You can't send a friend request to yourself."));
    }
    if !exists(conn, them).await? {
        return Err(refused(404, "USER_NOT_FOUND", "We couldn't find that person."));
    }
    lock_pair(conn, me, them).await?;
    if has_blocked(conn, me, them).await? {
        // my own block: I know about it
        return Err(refused(
            403,
            "FRIEND_REQUEST_NOT_ALLOWED",
            "You blocked this person. Unblock them to send a friend request.",
        ));
    }
    // Their block stays silent (E25-S01): the request is made, but as if they had declined it at once, so it never
    // reaches them and looks to me exactly like any request waiting for an answer.
    let blocked_by_them = has_blocked(conn, them, me).await?;
    if are_friends(conn, me, them).await? {
        return Ok(FriendshipView::FRIENDS);
    }
    if let Some(theirs) = request(conn, them, me).await?.filter(|r| !r.cancelled && !blocked_by_them) {
        befriend(conn, theirs, me, now).await?;
        return Ok(FriendshipView::FRIENDS);
    }
    let mine = request(conn, me, them).await?;
    if let Some(m) = mine.filter(|m| !m.cancelled) {
        return Ok(FriendshipView::requested(m.id));
    }
    let waiting = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM social.friend_requests WHERE sender_id = $1 AND cancelled_at IS NULL"#,
        me
    )
    .fetch_one(&mut *conn)
    .await?;
    if waiting >= MAX_WAITING {
        return Err(Error::refused(Problem::new(
            409,
            "TOO_MANY_FRIEND_REQUESTS",
            format!("You have {MAX_WAITING} friend requests waiting. Cancel some before sending more."),
        )));
    }
    if let Some(m) = mine {
        // they declined it before: waiting again for me, still declined, nobody told
        sqlx::query!("UPDATE social.friend_requests SET cancelled_at = NULL WHERE id = $1", m.id)
            .execute(&mut *conn)
            .await?;
        return Ok(FriendshipView::requested(m.id));
    }
    let id = Uuid::new_v4();
    let at = micros(now);
    let inserted = sqlx::query!(
        "INSERT INTO social.friend_requests (id, sender_id, recipient_id, created_at, declined_at)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (sender_id, recipient_id) DO NOTHING",
        id,
        me,
        them,
        at,
        blocked_by_them.then_some(at)
    )
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if inserted == 0 {
        // a double click raced us: the first one stands
        let first = request(conn, me, them).await?.map(|r| r.id);
        return Ok(FriendshipView { status: "REQUESTED", request_id: first });
    }
    if !blocked_by_them {
        tell_received(conn, id, me, them).await?;
    }
    Ok(FriendshipView::requested(id))
}

/// I accept a request sent to me.
///
/// # Errors
/// 404 `FRIEND_REQUEST_NOT_FOUND`, 403 `FRIEND_REQUEST_NOT_ALLOWED` across a block; the database's.
pub async fn accept(conn: &mut PgConnection, me: Uuid, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let request = by_id(conn, id).await?.filter(|r| r.recipient == me && !r.cancelled).ok_or_else(gone)?;
    lock_pair(conn, me, request.sender).await?;
    let request = by_id(conn, id).await?.filter(|r| r.recipient == me && !r.cancelled).ok_or_else(gone)?;
    if has_blocked(conn, me, request.sender).await? || has_blocked(conn, request.sender, me).await? {
        return Err(refused(403, "FRIEND_REQUEST_NOT_ALLOWED", "You can't accept this friend request."));
    }
    befriend(conn, request, me, now).await?;
    Ok(())
}

/// Silent: the sender isn't told and keeps seeing the request as waiting.
///
/// # Errors
/// 404 `FRIEND_REQUEST_NOT_FOUND`; the database's.
pub async fn decline(conn: &mut PgConnection, me: Uuid, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let updated = sqlx::query!(
        "UPDATE social.friend_requests SET declined_at = coalesce(declined_at, $1) WHERE id = $2 AND recipient_id = $3",
        micros(now),
        id,
        me
    )
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if updated == 0 { Err(gone()) } else { Ok(()) }
}

/// I withdraw my request. A declined one is only hidden from me: deleting it would let me ask (and reach them) again.
///
/// # Errors
/// 404 `FRIEND_REQUEST_NOT_FOUND`; the database's.
pub async fn cancel(conn: &mut PgConnection, me: Uuid, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let kept = sqlx::query!(
        "UPDATE social.friend_requests SET cancelled_at = $1
         WHERE id = $2 AND sender_id = $3 AND declined_at IS NOT NULL AND cancelled_at IS NULL",
        micros(now),
        id,
        me
    )
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if kept > 0 {
        return Ok(());
    }
    let deleted = sqlx::query!(
        "DELETE FROM social.friend_requests WHERE id = $1 AND sender_id = $2 AND declined_at IS NULL",
        id,
        me
    )
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if deleted == 0 { Err(gone()) } else { Ok(()) }
}

/// Idempotent and silent.
///
/// # Errors
/// The database's.
pub async fn unfriend(conn: &mut PgConnection, me: Uuid, them: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "DELETE FROM social.friendships WHERE user_a = least($1::uuid, $2::uuid) AND user_b = greatest($1::uuid, $2::uuid)",
        me,
        them
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Ends everything between two people, both ways (a block).
///
/// # Errors
/// The database's.
pub async fn separate(conn: &mut PgConnection, a: Uuid, b: Uuid) -> Result<(), sqlx::Error> {
    unfriend(conn, a, b).await?;
    sqlx::query!(
        "DELETE FROM social.friend_requests
         WHERE (sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1)",
        a,
        b
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// My requests, both ways, newest first; people gone are left out.
///
/// # Errors
/// The database's.
pub async fn requests(conn: &mut PgConnection, me: Uuid) -> Result<FriendRequestsView, sqlx::Error> {
    let received = sqlx::query!(
        "SELECT id, sender_id AS person, created_at FROM social.friend_requests
         WHERE recipient_id = $1 AND declined_at IS NULL ORDER BY created_at DESC",
        me
    )
    .fetch_all(&mut *conn)
    .await?;
    let sent = sqlx::query!(
        "SELECT id, recipient_id AS person, created_at FROM social.friend_requests
         WHERE sender_id = $1 AND cancelled_at IS NULL ORDER BY created_at DESC",
        me
    )
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = received.iter().map(|r| r.person).chain(sent.iter().map(|r| r.person)).collect();
    let people = identity::summaries(&mut *conn, &ids).await?;
    let view = |id: Uuid, person: Uuid, at: OffsetDateTime| {
        people.get(&person).map(|p| FriendRequestView { id, person: p.clone(), sent_at: at })
    };
    Ok(FriendRequestsView {
        received: received.iter().filter_map(|r| view(r.id, r.person, r.created_at)).collect(),
        sent: sent.iter().filter_map(|r| view(r.id, r.person, r.created_at)).collect(),
    })
}

/// My friends, newest friendship first.
///
/// # Errors
/// The database's.
pub async fn friends(conn: &mut PgConnection, me: Uuid) -> Result<Vec<FriendView>, sqlx::Error> {
    let rows = sqlx::query!(
        r#"SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS "person!", since
           FROM social.friendships WHERE user_a = $1 OR user_b = $1 ORDER BY since DESC"#,
        me
    )
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = rows.iter().map(|r| r.person).collect();
    let people = identity::summaries(&mut *conn, &ids).await?;
    Ok(rows
        .into_iter()
        .filter_map(|r| people.get(&r.person).map(|p| FriendView { person: p.clone(), since: r.since }))
        .collect())
}

/// Where I stand with `them`, as Java's `FriendService.friendship` (U-152 A): a block ends a friendship and its
/// requests, and a request to someone who blocked me reads REQUESTED, as if it were waiting (E25-S01).
///
/// # Errors
/// The database's.
pub async fn friendship(conn: &mut PgConnection, me: Uuid, them: Uuid) -> Result<FriendshipView, sqlx::Error> {
    if are_friends(conn, me, them).await? {
        return Ok(FriendshipView::FRIENDS);
    }
    if let Some(mine) = request(conn, me, them).await?.filter(|r| !r.cancelled) {
        return Ok(FriendshipView::requested(mine.id));
    }
    Ok(match request(conn, them, me).await?.filter(|r| !r.declined) {
        Some(theirs) => FriendshipView { status: "RECEIVED", request_id: Some(theirs.id) },
        None => FriendshipView::NONE,
    })
}

async fn befriend(
    conn: &mut PgConnection,
    request: Request,
    accepted_by: Uuid,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let (a, b) = (request.sender, request.recipient);
    sqlx::query!(
        "INSERT INTO social.friendships (user_a, user_b, since) VALUES (least($1::uuid, $2::uuid), greatest($1::uuid, $2::uuid), $3)
         ON CONFLICT DO NOTHING",
        a,
        b,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!(
        "DELETE FROM social.friend_requests
         WHERE (sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1)",
        a,
        b
    )
    .execute(&mut *conn)
    .await?;
    tell_accepted(conn, request.id, request.sender, accepted_by).await?;
    Ok(())
}

/// Java's way of naming someone in a notice: their name, else their login.
fn name(person: &UserSummary) -> &str {
    if person.display_name.trim().is_empty() { &person.login } else { &person.display_name }
}

/// `FRIEND_REQUEST_RECEIVED`, as Java's `FriendNotificationListener` says it (NT-1: no full stop).
async fn tell_received(conn: &mut PgConnection, id: Uuid, sender: Uuid, recipient: Uuid) -> Result<(), sqlx::Error> {
    let Some(from) = identity::summaries(&mut *conn, &[sender]).await?.remove(&sender) else { return Ok(()) };
    let request = notice(
        "FRIEND_REQUEST_RECEIVED",
        &format!("{} sent you a friend request", name(&from)),
        "Accept or decline it in People.",
        "/people/requests",
        &json!({ "requestId": id, "userId": from.id }),
        &format!("FRIEND_REQUEST_RECEIVED:{id}"),
        recipient,
        sender,
    );
    outbox::append(conn, Target::Rust, NOTIFY_REQUESTED, &request).await.map(|_| ())
}

/// `FRIEND_REQUEST_ACCEPTED`, to the request's sender.
async fn tell_accepted(conn: &mut PgConnection, id: Uuid, sender: Uuid, accepted_by: Uuid) -> Result<(), sqlx::Error> {
    let Some(friend) = identity::summaries(&mut *conn, &[accepted_by]).await?.remove(&accepted_by) else {
        return Ok(());
    };
    let request = notice(
        "FRIEND_REQUEST_ACCEPTED",
        &format!("{} accepted your friend request", name(&friend)),
        "You're friends now.",
        &format!("/u/{}", friend.login),
        &json!({ "userId": friend.id }),
        &format!("FRIEND_REQUEST_ACCEPTED:{id}"),
        sender,
        accepted_by,
    );
    outbox::append(conn, Target::Rust, NOTIFY_REQUESTED, &request).await.map(|_| ())
}

/// The outbox kind `notify` reads (`notify::dispatch::REQUESTED`): this crate can't depend on `notify`, which reads
/// statuses from here, so it writes the row itself (ARCHITECTURE.md §8: areas feed `notify` through the outbox). A
/// test in `notify` reads [`notice`]'s JSON back as its `Request`.
pub const NOTIFY_REQUESTED: &str = "notify.requested";

/// A `notify::Request`'s JSON: one recipient, from `actor` (so nobody who blocked them hears of it).
#[must_use]
#[allow(clippy::too_many_arguments)] // a notice's parts, as notify::Draft names them
pub fn notice(
    kind: &str,
    title: &str,
    body: &str,
    link: &str,
    data: &serde_json::Value,
    dedup_key: &str,
    recipient: Uuid,
    actor: Uuid,
) -> serde_json::Value {
    json!({
        "draft": { "type": kind, "title": title, "body": body, "link": link, "data": data, "dedupKey": dedup_key },
        "recipients": [recipient],
        "actorId": actor,
        "throughBusy": false,
    })
}
