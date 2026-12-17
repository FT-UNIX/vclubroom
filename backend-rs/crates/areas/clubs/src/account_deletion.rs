//! #1226: a deleted account's memberships end (Java's membership `AccountDeletionListener`): its roles go, its active
//! memberships become LEFT, and its pending join requests are cancelled. Idempotent.

use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// Ends `user`'s memberships; the clubs they left, for their cards' counts.
///
/// # Errors
/// The database's.
pub async fn account_deleted(
    conn: &mut PgConnection,
    user: Uuid,
    at: OffsetDateTime,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query!(
        "DELETE FROM membership.membership_roles WHERE membership_id IN (
             SELECT id FROM membership.memberships WHERE user_id = $1 AND status = 'ACTIVE')",
        user
    )
    .execute(&mut *conn)
    .await?;
    let left = sqlx::query_scalar!(
        "UPDATE membership.memberships SET status = 'LEFT', ended_at = $2, version = version + 1
         WHERE user_id = $1 AND status = 'ACTIVE'
         RETURNING club_id",
        user,
        at
    )
    .fetch_all(&mut *conn)
    .await?;
    sqlx::query!(
        "UPDATE membership.join_requests SET status = 'CANCELLED', version = version + 1
         WHERE user_id = $1 AND status = 'PENDING'",
        user
    )
    .execute(&mut *conn)
    .await?;
    Ok(left)
}
