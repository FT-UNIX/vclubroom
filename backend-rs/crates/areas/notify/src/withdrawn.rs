//! #1096 (the code review on S09c): a notice whose source was deleted or removed keeps its place in the inbox but not
//! the words it quoted, as #1482's rewrite does for forum posts; its pushes not sent yet don't go.

use sqlx::PgConnection;

/// The stored notices made from one source (their dedup key, as `COMMUNITY_REPLY:<post>`) now say `body`; their
/// unsent pushes are dropped. The count rewritten.
///
/// # Errors
/// The database's.
pub async fn neutral(conn: &mut PgConnection, dedup_key: &str, body: &str) -> Result<u64, sqlx::Error> {
    let done = sqlx::query!(
        "UPDATE notification.notifications SET body = $2 WHERE dedup_key = $1 AND body IS DISTINCT FROM $2",
        dedup_key,
        body
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!(
        "DELETE FROM notification.push_deliveries
         WHERE sent_at IS NULL AND notification_id IN (SELECT id FROM notification.notifications WHERE dedup_key = $1)",
        dedup_key
    )
    .execute(&mut *conn)
    .await?;
    Ok(done.rows_affected())
}

/// #1080 (MO-14): an Undo takes back the notice it undoes while its reader can't have seen it: a request not delivered
/// yet leaves the outbox, and a stored notice from that source (its exact dedup key) goes only while it's unread, its
/// email neither sent nor being sent, and no push of it sent; then its unsent pushes go too. The count taken back:
/// none means it may have been seen, so the caller says it's back instead.
///
/// # Errors
/// The database's.
pub async fn unsaid(conn: &mut PgConnection, dedup_key: &str) -> Result<u64, sqlx::Error> {
    // first, so a delivery committing meanwhile is waited for, and its notice is then found below
    let queued = sqlx::query!(
        "DELETE FROM outbox.messages WHERE kind = $2 AND delivered_at IS NULL AND payload->'draft'->>'dedupKey' = $1",
        dedup_key,
        crate::dispatch::REQUESTED
    )
    .execute(&mut *conn)
    .await?;
    let unseen = sqlx::query_scalar!(
        "SELECT n.id FROM notification.notifications n
         WHERE n.dedup_key = $1 AND n.read_at IS NULL AND n.email_sent_at IS NULL
           AND (n.email_claimed_until IS NULL OR n.email_claimed_until < now())
           AND NOT EXISTS (SELECT 1 FROM notification.push_deliveries d WHERE d.notification_id = n.id AND d.sent_at IS NOT NULL)
         FOR UPDATE",
        dedup_key
    )
    .fetch_all(&mut *conn)
    .await?;
    sqlx::query!("DELETE FROM notification.push_deliveries WHERE notification_id = ANY($1)", &unseen)
        .execute(&mut *conn)
        .await?;
    let gone =
        sqlx::query!("DELETE FROM notification.notifications WHERE id = ANY($1)", &unseen).execute(&mut *conn).await?;
    Ok(queued.rows_affected() + gone.rows_affected())
}
