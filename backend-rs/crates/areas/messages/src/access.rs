//! Who may message whom (U-26, #1351's PV-5): never across a block, either way; always friends; otherwise only
//! people who take messages from club members and share an active club with the sender. One query for any number of
//! people, where Java asked several queries per person (deliberate).

use std::collections::HashSet;

use sqlx::PgExecutor;
use uuid::Uuid;

/// Which of `people` `from` may message (never `from` themselves, nor anyone without an account).
pub async fn allowed(db: impl PgExecutor<'_>, from: Uuid, people: &[Uuid]) -> Result<HashSet<Uuid>, sqlx::Error> {
    if people.is_empty() {
        return Ok(HashSet::new());
    }
    let ids = sqlx::query_scalar!(
        r#"SELECT t.id AS "id!" FROM unnest($2::uuid[]) AS t(id)
           JOIN identity.users u ON u.id = t.id
           WHERE t.id <> $1
             AND NOT EXISTS (SELECT 1 FROM identity.blocks b
                             WHERE (b.blocker_id = $1 AND b.blocked_id = t.id) OR (b.blocker_id = t.id AND b.blocked_id = $1))
             AND (EXISTS (SELECT 1 FROM social.friendships f
                          WHERE f.user_a = least($1, t.id) AND f.user_b = greatest($1, t.id))
                  OR (coalesce((SELECT s.from_club_members FROM conversation.settings s WHERE s.user_id = t.id), false)
                      AND EXISTS (SELECT 1 FROM membership.memberships mine
                                  JOIN membership.memberships theirs ON theirs.club_id = mine.club_id
                                  WHERE mine.user_id = $1 AND mine.status = 'ACTIVE'
                                    AND theirs.user_id = t.id AND theirs.status = 'ACTIVE')))"#,
        from,
        people
    )
    .fetch_all(db)
    .await?;
    Ok(ids.into_iter().collect())
}

/// Whether `from` may message `to`.
pub async fn may_message(db: impl PgExecutor<'_>, from: Uuid, to: Uuid) -> Result<bool, sqlx::Error> {
    Ok(allowed(db, from, &[to]).await?.contains(&to))
}

/// Pairs among `people` with a block between them, either way: `(a, b)` where one blocked the other.
pub async fn blocked_pairs(db: impl PgExecutor<'_>, people: &[Uuid]) -> Result<Vec<(Uuid, Uuid)>, sqlx::Error> {
    let rows = sqlx::query!(
        "SELECT blocker_id, blocked_id FROM identity.blocks WHERE blocker_id = ANY($1) AND blocked_id = ANY($1)",
        people
    )
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(|r| (r.blocker_id, r.blocked_id)).collect())
}

/// Whether I take messages from people in my clubs (off unless chosen).
pub async fn settings(db: impl PgExecutor<'_>, me: Uuid) -> Result<crate::http::MessagingSettings, sqlx::Error> {
    let from_club_members =
        sqlx::query_scalar!("SELECT from_club_members FROM conversation.settings WHERE user_id = $1", me)
            .fetch_optional(db)
            .await?
            .unwrap_or(false);
    Ok(crate::http::MessagingSettings { from_club_members })
}

pub async fn save_settings(
    db: impl PgExecutor<'_>,
    me: Uuid,
    new: crate::http::MessagingSettings,
) -> Result<crate::http::MessagingSettings, sqlx::Error> {
    sqlx::query!(
        "INSERT INTO conversation.settings (user_id, from_club_members) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET from_club_members = EXCLUDED.from_club_members",
        me,
        new.from_club_members
    )
    .execute(db)
    .await?;
    Ok(new)
}

/// For a profile's Message button (#1351, PV-5): whether I may message them and, when not, why, when it can be said:
/// `FRIENDS_ONLY` (they take messages from friends only) or `NO_SHARED_CLUB` (also from club members, but we share none).
/// Never a reason across a block, nor for myself.
pub async fn may_message_why(
    conn: &mut sqlx::PgConnection,
    me: Uuid,
    to: Uuid,
) -> Result<crate::http::MayMessage, sqlx::Error> {
    if may_message(&mut *conn, me, to).await? {
        return Ok(crate::http::MayMessage { allowed: true, reason: None });
    }
    let blocked = !blocked_pairs(&mut *conn, &[me, to]).await?.is_empty();
    let reason = if me == to || blocked {
        None
    } else if settings(&mut *conn, to).await?.from_club_members {
        Some("NO_SHARED_CLUB")
    } else {
        Some("FRIENDS_ONLY")
    };
    Ok(crate::http::MayMessage { allowed: false, reason })
}
