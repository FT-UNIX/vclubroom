//! Reactions on posts and comments (forum.md §8.3): one emoji each, any one (E32-S04), or one of the club's custom
//! emoji (E39-S02). Adding and removing are idempotent, so the app can toggle optimistically and retry (BR-18).

use std::collections::{BTreeMap, BTreeSet, HashMap};

use clubs::Actor;
use platform::realtime::{self, Push};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::http::ReactionsResponse;
use crate::{Error, Refusal};

/// The quick picks shown first, in Java's order (`app.forum.reactions`); their codes, the old fixed set (D-26), still
/// work for older clients.
pub const QUICK: [(&str, &str); 6] =
    [("thumbs_up", "👍"), ("heart", "❤️"), ("laugh", "😂"), ("party", "🎉"), ("wow", "😮"), ("sad", "😢")];

/// What a reaction is on (Java's `ReactionTarget`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Post,
    Comment,
}

impl Target {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Post => "POST",
            Self::Comment => "COMMENT",
        }
    }
}

/// The emoji a reaction stands for (an old code or the emoji itself, or a `:name:`), or None when it isn't one
/// (Java's `ForumProperties.toEmoji`).
#[must_use]
pub fn to_emoji(code: &str) -> Option<String> {
    if let Some((_, emoji)) = QUICK.iter().find(|(c, _)| *c == code) {
        return Some((*emoji).to_owned());
    }
    (domain::emoji::is_single(code) || emoji::token_name(code).is_some()).then(|| code.to_owned())
}

/// Counts and the viewer's own for many targets, in two queries whatever the page size (Java's `ReactionSummary`).
///
/// # Errors
/// The database's.
pub async fn of(
    conn: &mut PgConnection,
    target: Target,
    ids: &[Uuid],
    viewer: Uuid,
) -> Result<HashMap<Uuid, ReactionsResponse>, sqlx::Error> {
    let mut found: HashMap<Uuid, ReactionsResponse> = HashMap::new();
    if ids.is_empty() {
        return Ok(found);
    }
    let counts = sqlx::query!(
        r#"SELECT target_id, emoji, count(*) AS "total!" FROM forum.reactions
           WHERE target_type = $1 AND target_id = ANY($2) GROUP BY target_id, emoji"#,
        target.as_str(),
        ids
    )
    .fetch_all(&mut *conn)
    .await?;
    for r in counts {
        found.entry(r.target_id).or_default().counts.insert(r.emoji, r.total);
    }
    let mine = sqlx::query!(
        "SELECT target_id, emoji FROM forum.reactions WHERE target_type = $1 AND target_id = ANY($2) AND user_id = $3",
        target.as_str(),
        ids,
        viewer
    )
    .fetch_all(&mut *conn)
    .await?;
    for r in mine {
        found.entry(r.target_id).or_default().mine.insert(r.emoji);
    }
    Ok(found)
}

/// Adds or removes the viewer's reaction, and answers the target's reactions afterwards. Same access as commenting:
/// writing in the post's channel, in the current era. The new counts are pushed: a post's to its channel's feed, a
/// comment's to its post's thread.
///
/// # Errors
/// Java's refusals, in its order: `UNKNOWN_REACTION`, `COMMENT_NOT_FOUND`, `POST_NOT_FOUND` (a deleted one too),
/// `CHANNEL_WRITE_DENIED`, `HISTORY_READ_ONLY`, then an unknown custom emoji (only when adding).
pub async fn react(
    conn: &mut PgConnection,
    actor: Actor,
    target: Target,
    id: Uuid,
    code: &str,
    add: bool,
    now: OffsetDateTime,
) -> Result<ReactionsResponse, Error> {
    let emoji = to_emoji(code).ok_or(Refusal::UnknownReaction)?;
    let post_id = match target {
        Target::Post => id,
        Target::Comment => {
            sqlx::query_scalar!("SELECT post_id FROM forum.comments WHERE id = $1 AND deleted_at IS NULL", id)
                .fetch_optional(&mut *conn)
                .await?
                .ok_or(Refusal::CommentNotFound)?
        }
    };
    let post = sqlx::query!("SELECT channel_id, era FROM forum.posts WHERE id = $1 AND status = 'PUBLISHED'", post_id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(Refusal::PostNotFound)?;
    let access = crate::writable(crate::channel(conn, post.channel_id, actor).await?)?;
    if !access.is_current_era(post.era) {
        return Err(Refusal::HistoryReadOnly.into());
    }
    if add && emoji::token_name(&emoji).is_some() && !emoji::exists(conn, Some(access.club), &emoji).await? {
        return Err(Error::NoSuchEmoji(emoji));
    }
    if add {
        sqlx::query!(
            "INSERT INTO forum.reactions (id, target_type, target_id, user_id, emoji, created_at)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (target_type, target_id, user_id, emoji) DO NOTHING",
            Uuid::new_v4(),
            target.as_str(),
            id,
            actor.user,
            emoji,
            now
        )
        .execute(&mut *conn)
        .await?;
    } else {
        sqlx::query!(
            "DELETE FROM forum.reactions WHERE target_type = $1 AND target_id = $2 AND user_id = $3 AND emoji = $4",
            target.as_str(),
            id,
            actor.user,
            emoji
        )
        .execute(&mut *conn)
        .await?;
    }
    let after = of(conn, target, &[id], actor.user).await?.remove(&id).unwrap_or_default();
    let topic = match target {
        Target::Post => format!("/topic/channels/{}/posts", post.channel_id),
        Target::Comment => format!("/topic/posts/{post_id}"),
    };
    let payload = json!({ "targetType": target.as_str(), "targetId": id, "counts": after.counts });
    realtime::queue(conn, &Push::to_topic(topic, "reactions.changed", payload)).await?;
    Ok(after)
}

/// Counts and mine for one target, empty when it has none.
pub(crate) fn split(r: Option<&ReactionsResponse>) -> (BTreeMap<String, i64>, BTreeSet<String>) {
    r.map_or_else(Default::default, |r| (r.counts.clone(), r.mine.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_emoji_and_tokens() {
        assert_eq!(to_emoji("party").as_deref(), Some("🎉"));
        assert_eq!(to_emoji("🦀").as_deref(), Some("🦀"));
        assert_eq!(to_emoji(":party_parrot:").as_deref(), Some(":party_parrot:"));
        assert_eq!(to_emoji("nope"), None);
        assert_eq!(to_emoji("🦀🦀"), None);
    }
}
