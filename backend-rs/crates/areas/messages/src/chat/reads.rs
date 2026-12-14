//! Where each person has read to in each chat channel, and how many messages wait in a club's channels.

use clubs::Actor;
use clubs::spaces::ChannelKind;
use sqlx::PgConnection;
use uuid::Uuid;

use super::http::ChannelUnread;
use super::{Refusal, UNREAD_CAP};
use crate::Error;

/// I read up to `last_seen` (or everything): never backwards, never past the channel's latest message.
pub async fn mark(conn: &mut PgConnection, actor: Actor, channel: Uuid, last_seen: Option<i64>) -> Result<(), Error> {
    let access = super::messages::access(conn, channel, actor).await?;
    if !access.is(ChannelKind::Chat) {
        return Err(Refusal::WrongChannelType.into());
    }
    if !access.can_read {
        return Err(Refusal::ReadDenied.into());
    }
    sqlx::query!(
        "INSERT INTO chat.read_positions (user_id, channel_id, last_read_message_id)
         VALUES ($1, $2, (SELECT coalesce(least($3::bigint, max(id)), max(id), 0) FROM chat.messages WHERE channel_id = $2))
         ON CONFLICT (user_id, channel_id) DO UPDATE
         SET last_read_message_id = greatest(chat.read_positions.last_read_message_id, EXCLUDED.last_read_message_id)",
        actor.user,
        channel,
        last_seen
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Each chat channel of the club I may read, with what waits there: this era's messages by others, not deleted, not
/// from people I blocked; before a first visit, the last 7 days'. Counts stop at 100.
pub async fn unread(conn: &mut PgConnection, actor: Actor, club: Uuid) -> Result<Vec<ChannelUnread>, Error> {
    let Some(era) = sqlx::query_scalar!("SELECT current_era FROM club.clubs WHERE id = $1", club)
        .fetch_optional(&mut *conn)
        .await?
    else {
        return Err(Refusal::ClubNotFound.into());
    };
    let channels: Vec<Uuid> =
        clubs::spaces::readable_channels(&mut *conn, club, actor, ChannelKind::Chat).await?.into_iter().collect();
    if channels.is_empty() {
        return Ok(Vec::new());
    }
    let blocked: Vec<Uuid> =
        sqlx::query_scalar!("SELECT blocked_id FROM identity.blocks WHERE blocker_id = $1", actor.user)
            .fetch_all(&mut *conn)
            .await?;
    let rows = sqlx::query!(
        r#"SELECT c.id AS "channel_id!", r.last_read_message_id AS "last_read?",
                  (SELECT count(*) FROM (
                       SELECT 1 FROM chat.messages m
                       WHERE m.channel_id = c.id AND m.era = $3 AND m.deleted_at IS NULL AND m.author_id <> $2
                         AND NOT (m.author_id = ANY($4))
                         AND (m.id > r.last_read_message_id
                              OR (r.last_read_message_id IS NULL AND m.created_at > now() - interval '7 days'))
                       LIMIT $5) u) AS "unread!"
           FROM unnest($1::uuid[]) AS c(id)
           LEFT JOIN chat.read_positions r ON r.user_id = $2 AND r.channel_id = c.id
           ORDER BY c.id"#,
        &channels,
        actor.user,
        era,
        &blocked,
        UNREAD_CAP
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| ChannelUnread {
            channel_id: r.channel_id,
            unread: i32::try_from(r.unread).unwrap_or(i32::MAX),
            last_read_message_id: r.last_read,
        })
        .collect())
}
