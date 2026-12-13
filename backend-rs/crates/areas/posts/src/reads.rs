//! Unread markers for forum channels (E24-S02): when each person last opened each channel. Posts of the current era
//! by someone else after that are unread; before a first visit, the last 7 days count (the forum can't see when
//! someone joined). Counts stop at 100: the app shows "99+".

use clubs::Actor;
use clubs::spaces::ChannelKind;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::http::ChannelUnread;
use crate::{Error, Refusal};

const CAP: i64 = 100;

/// Opening a channel: everything in it so far is read. Never moves backwards.
///
/// # Errors
/// `CHANNEL_NOT_FOUND`, `WRONG_CHANNEL_TYPE`, `CHANNEL_READ_DENIED`.
pub async fn mark_read(conn: &mut PgConnection, actor: Actor, channel: Uuid) -> Result<(), Error> {
    crate::readable(crate::forum(crate::channel(conn, channel, actor).await?)?)?;
    sqlx::query!(
        "INSERT INTO forum.read_positions (user_id, channel_id, read_at) VALUES ($1, $2, now())
         ON CONFLICT (user_id, channel_id)
         DO UPDATE SET read_at = greatest(forum.read_positions.read_at, excluded.read_at)",
        actor.user,
        channel
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// Every forum channel of the club the person can read, with its unread count (0 included).
///
/// # Errors
/// `CLUB_NOT_FOUND` when the club has readable channels but no row (it can't), or the database's.
pub async fn unread(conn: &mut PgConnection, actor: Actor, club: Uuid) -> Result<Vec<ChannelUnread>, Error> {
    let readable: Vec<Uuid> =
        clubs::spaces::readable_channels(conn, club, actor, ChannelKind::Forum).await?.into_iter().collect();
    if readable.is_empty() {
        return Ok(Vec::new());
    }
    let era = clubs::current_era(&mut *conn, club).await?.ok_or(Refusal::ClubNotFound)?;
    let rows = sqlx::query!(
        r#"SELECT c.id AS "channel_id!",
                  (SELECT count(*) FROM (
                       SELECT 1 FROM forum.posts p
                       WHERE p.channel_id = c.id AND p.era = $1 AND p.status = 'PUBLISHED' AND p.author_id <> $2
                         AND p.created_at > coalesce(
                             (SELECT r.read_at FROM forum.read_positions r WHERE r.user_id = $2 AND r.channel_id = c.id),
                             now() - interval '7 days')
                       LIMIT $3) unread_posts) AS "unread!"
           FROM unnest($4::uuid[]) AS c(id)"#,
        era,
        actor.user,
        CAP,
        &readable
    )
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| ChannelUnread { channel_id: r.channel_id, unread: i32::try_from(r.unread).unwrap_or(i32::MAX) })
        .collect())
}
