//! Blocking (E25-S01, ported in #1320), as Java's `BlockService`: one-way and silent, the blocked person isn't told.
//! A new block ends everything between the two, both ways, in the same transaction: the friendship, waiting friend
//! requests and follows (Java's `BlockListener`, which ran after the commit). Nothing caches blocks: every check
//! reads `identity.blocks`.

use domain::problem::Problem;
use identity::UserSummary;
use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{Error, follows, friends};

/// Someone I blocked (Java's `BlockedPerson`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockedPerson {
    pub person: UserSummary,
    #[serde(with = "platform::instant")]
    pub blocked_at: OffsetDateTime,
}

/// I block `them`; idempotent: blocking twice changes nothing more.
///
/// # Errors
/// 400 `CANNOT_BLOCK_YOURSELF`, 404 `USER_NOT_FOUND`; the database's.
pub async fn block(conn: &mut PgConnection, me: Uuid, them: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    if me == them {
        return Err(Error::refused(Problem::new(400, "CANNOT_BLOCK_YOURSELF", "You can't block yourself.")));
    }
    let found = sqlx::query_scalar!(r#"SELECT EXISTS (SELECT 1 FROM identity.users WHERE id = $1) AS "found!""#, them)
        .fetch_one(&mut *conn)
        .await?;
    if !found {
        return Err(Error::refused(Problem::new(404, "USER_NOT_FOUND", "We couldn't find that person.")));
    }
    friends::lock_pair(conn, me, them).await?; // the code review on #1320: never past an acceptance under way
    let at = now.replace_nanosecond(now.nanosecond() / 1000 * 1000).unwrap_or(now);
    let inserted = sqlx::query!(
        "INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        me,
        them,
        at
    )
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if inserted > 0 {
        friends::separate(conn, me, them).await?;
        follows::separate(conn, me, them).await?;
    }
    Ok(())
}

/// # Errors
/// The database's.
pub async fn unblock(conn: &mut PgConnection, me: Uuid, them: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM identity.blocks WHERE blocker_id = $1 AND blocked_id = $2", me, them)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// The people I blocked, newest first.
///
/// # Errors
/// The database's.
pub async fn list(conn: &mut PgConnection, me: Uuid) -> Result<Vec<BlockedPerson>, sqlx::Error> {
    let rows = sqlx::query!(
        "SELECT blocked_id, created_at FROM identity.blocks WHERE blocker_id = $1 ORDER BY created_at DESC",
        me
    )
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = rows.iter().map(|r| r.blocked_id).collect();
    let people = identity::summaries(&mut *conn, &ids).await?;
    Ok(rows
        .into_iter()
        .filter_map(|r| {
            people.get(&r.blocked_id).map(|p| BlockedPerson { person: p.clone(), blocked_at: r.created_at })
        })
        .collect())
}
