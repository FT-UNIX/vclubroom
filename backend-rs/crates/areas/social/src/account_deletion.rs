//! #1226: a deleted account's social life goes (Java's social `AccountDeletionListener`): friendships and requests,
//! follows both ways, its settings, status, look and follow privacy, and the activities it did. Idempotent.

use sqlx::PgConnection;
use uuid::Uuid;

/// Removes `user`'s social records.
///
/// # Errors
/// The database's.
pub async fn account_deleted(conn: &mut PgConnection, user: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM social.friendships WHERE user_a = $1 OR user_b = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM social.friend_requests WHERE sender_id = $1 OR recipient_id = $1", user)
        .execute(&mut *conn)
        .await?;
    sqlx::query!("DELETE FROM social.follows WHERE follower_id = $1 OR followee_id = $1", user)
        .execute(&mut *conn)
        .await?;
    sqlx::query!("DELETE FROM social.settings WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM social.statuses WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM social.profile_looks WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM social.follow_privacy WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM social.activities WHERE actor_id = $1", user).execute(&mut *conn).await?;
    Ok(())
}
