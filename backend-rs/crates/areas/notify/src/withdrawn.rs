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
