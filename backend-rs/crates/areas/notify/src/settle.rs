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

/// Settles the notices under these keys, in the caller's transaction: each reads `body` from now on and is read (an
/// email for it that hasn't gone yet doesn't go, as with a conversation that's read). Each recipient's bell hears of
/// it. How many there were.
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
    let rows = sqlx::query!(
        r#"UPDATE notification.notifications n
           SET body = $2, read_at = coalesce(n.read_at, $3),
               email_requested = n.email_requested AND n.email_sent_at IS NOT NULL
           WHERE n.dedup_key = ANY($1)
           RETURNING n.id, n.recipient_id, n.type, n.title, n.link, n.in_app, n.created_at"#,
        keys,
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
