//! #1125 (admin-phone.md AM-1): notices whose matter is settled. When someone else decided a report first, every
//! staff notice about it is read and says so ("Marta Costa already removed this."), live, never a raw error.

use platform::realtime::{self, Push};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::dispatch::View;

/// The bell's live news of a notice that changed (said again, or settled): `notification.updated` with its id, title,
/// body, link and whether it's read, on the same queue as `notification.created`. Queued in the caller's transaction,
/// so it goes only if that commits.
///
/// # Errors
/// The database's.
pub(crate) async fn updated(conn: &mut PgConnection, recipient: Uuid, view: &View) -> Result<(), sqlx::Error> {
    let payload = json!({
        "id": view.id,
        "title": view.title,
        "body": view.body,
        "link": view.link,
        "read": view.read,
    });
    realtime::queue(conn, &Push::to_user(recipient, "/queue/notifications", "notification.updated", payload)).await?;
    Ok(())
}

/// How long a settled key is kept: well past any outbox retry of a request under it.
const KEEP: time::Duration = time::Duration::days(30);

/// The advisory lock a key's settling and its requests share (`hashtextextended(key, SALT)`), so a request can't be
/// half-way through while its key settles.
pub(crate) const SALT: i64 = 1125;

/// Whether this key's matter is settled: a request under it says nothing (new or again).
pub(crate) async fn is_settled(conn: &mut PgConnection, key: &str) -> Result<bool, sqlx::Error> {
    sqlx::query!("SELECT pg_advisory_xact_lock(hashtextextended($1, $2))", key, SALT).execute(&mut *conn).await?;
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM notification.settled_keys WHERE dedup_key = $1) AS "settled!""#,
        key
    )
    .fetch_one(&mut *conn)
    .await
}

/// #1772: the matter under these keys is open again (a step taken back), so requests under them speak again; the
/// notices themselves keep their settled words until they're said again (`request_rewrite`). How many keys were
/// settled.
///
/// # Errors
/// The database's.
pub async fn unsettle(conn: &mut PgConnection, keys: &[String]) -> Result<u64, sqlx::Error> {
    let mut keys = keys.to_vec();
    keys.sort_unstable(); // one lock order, as `settle`
    keys.dedup();
    for key in &keys {
        sqlx::query!("SELECT pg_advisory_xact_lock(hashtextextended($1, $2))", key, SALT).execute(&mut *conn).await?;
    }
    let gone = sqlx::query!("DELETE FROM notification.settled_keys WHERE dedup_key = ANY($1)", &keys)
        .execute(&mut *conn)
        .await?;
    Ok(gone.rows_affected())
}

/// Settles the notices under these keys, in the caller's transaction: each reads `body` from now on and is read (an
/// email for it that hasn't gone yet doesn't go, as with a conversation that's read). Each recipient's bell hears of
/// it. The keys stay settled: a request under one that comes later says nothing. How many notices there were.
///
/// # Errors
/// The database's.
pub async fn settle(
    conn: &mut PgConnection,
    keys: &[String],
    body: &str,
    now: OffsetDateTime,
) -> Result<usize, sqlx::Error> {
    if keys.is_empty() {
        return Ok(0);
    }
    let mut keys = keys.to_vec();
    keys.sort_unstable(); // one lock order
    keys.dedup();
    for key in &keys {
        sqlx::query!("SELECT pg_advisory_xact_lock(hashtextextended($1, $2))", key, SALT).execute(&mut *conn).await?;
    }
    sqlx::query!(
        "INSERT INTO notification.settled_keys (dedup_key, settled_at) SELECT unnest($1::text[]), $2
         ON CONFLICT (dedup_key) DO NOTHING",
        &keys,
        now
    )
    .execute(&mut *conn)
    .await?;
    let rows = sqlx::query!(
        r#"UPDATE notification.notifications n
           SET body = $2, read_at = coalesce(n.read_at, $3),
               email_requested = n.email_requested AND n.email_sent_at IS NOT NULL
           WHERE n.dedup_key = ANY($1)
           RETURNING n.id, n.recipient_id, n.type, n.title, n.link, n.in_app, n.created_at"#,
        &keys,
        body,
        now
    )
    .fetch_all(&mut *conn)
    .await?;
    for row in rows.iter().filter(|r| r.in_app) {
        let view = View {
            id: row.id,
            kind: row.r#type.clone(),
            title: row.title.clone(),
            body: Some(body.to_owned()),
            link: row.link.clone(),
            read: true,
            created_at: row.created_at,
        };
        updated(conn, row.recipient_id, &view).await?;
    }
    Ok(rows.len())
}

/// Forgets keys settled more than [`KEEP`] ago; how many.
///
/// # Errors
/// The database's.
pub async fn prune(pool: &platform::db::PgPool, now: OffsetDateTime) -> Result<u64, sqlx::Error> {
    let gone = sqlx::query!("DELETE FROM notification.settled_keys WHERE settled_at < $1", now - KEEP)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(gone)
}
