//! What a report points at (Java's `ReportService.resolve`, `canRead` and `channelGone`): where it is, who it's about,
//! and what moderators see of it now.

use clubs::Actor;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// Everything Java's `TYPES` holds, in no order.
pub const TYPES: [&str; 9] = [
    "POST",
    "COMMENT",
    "MESSAGE",
    "USER",
    "DIRECT_MESSAGE",
    "COMMUNITY_POST",
    "ROOM_MESSAGE",
    "EMOJI",
    "PROFILE_PICTURE",
];

/// Community content (E32-S03): no club; admins and community moderators handle it.
#[must_use]
pub fn community(kind: &str) -> bool {
    matches!(kind, "COMMUNITY_POST" | "ROOM_MESSAGE")
}

/// A report's target as it is now. `conversation`: a direct message's, which only its participants may report from.
/// `author` is None only for a target that's gone entirely (Java's placeholder in the queues).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Target {
    pub club: Option<Uuid>,
    pub channel: Option<Uuid>,
    pub conversation: Option<Uuid>,
    pub author: Option<Uuid>,
    pub excerpt: Option<String>,
    pub link: Option<String>,
    pub deleted: bool,
    pub text: Option<String>,
    pub media: Vec<Uuid>,
    pub edited_at: Option<OffsetDateTime>,
    pub removed: bool,
}

impl Target {
    /// Java's seven-argument `Target`: no copy, no pictures, never edited or removed.
    fn plain(club: Option<Uuid>, author: Uuid, excerpt: Option<String>, link: Option<String>) -> Self {
        Self { club, author: Some(author), excerpt, link, ..Self::default() }
    }

    /// Gone with its channel (#376): shown as deleted, nothing of it but where it was and who wrote it.
    #[must_use]
    pub fn gone(&self) -> Self {
        Self {
            club: self.club,
            channel: self.channel,
            conversation: self.conversation,
            author: self.author,
            deleted: true,
            ..Self::default()
        }
    }
}

/// The community's excerpt (Java's `ModerationService.excerpt`): 140 UTF-16 units at most, cut to 139 and "…", no
/// flattening.
fn community_excerpt(body: &str) -> String {
    if domain::text::java_len(body) <= 140 {
        return body.to_owned();
    }
    let mut out = String::new();
    let mut units = 0;
    for c in body.chars() {
        if units + c.len_utf16() > 139 {
            break;
        }
        units += c.len_utf16();
        out.push(c);
    }
    out.push('…');
    out
}

/// What `id` names for this type, if it's there; an id that isn't a uuid (or a number, for messages) names nothing.
///
/// # Errors
/// The database's.
pub async fn resolve(conn: &mut PgConnection, kind: &str, id: &str) -> Result<Option<Target>, sqlx::Error> {
    let uuid = || Uuid::parse_str(id).ok();
    let number = || id.parse::<i64>().ok();
    let found = match kind {
        "POST" | "COMMENT" => {
            let Some(id) = uuid() else { return Ok(None) };
            let reported = if kind == "POST" {
                posts::lookups::post(conn, id).await?
            } else {
                posts::lookups::comment(conn, id).await?
            };
            reported.map(|r| Target {
                club: Some(r.club),
                channel: Some(r.channel),
                conversation: None,
                author: Some(r.author),
                excerpt: r.excerpt,
                link: Some(r.link),
                deleted: r.deleted,
                text: r.text,
                media: r.media,
                edited_at: r.edited_at,
                removed: r.removed,
            })
        }
        "MESSAGE" => {
            let Some(id) = number() else { return Ok(None) };
            messages::lookups::chat_message(conn, id).await?.map(|r| Target {
                club: Some(r.club),
                channel: Some(r.channel),
                conversation: None,
                author: Some(r.author),
                excerpt: r.excerpt,
                link: None,
                deleted: r.deleted,
                text: r.text,
                media: r.media,
                edited_at: r.edited_at,
                removed: r.removed,
            })
        }
        "COMMUNITY_POST" | "ROOM_MESSAGE" => community_target(conn, kind, id).await?,
        "EMOJI" => {
            let Some(id) = uuid() else { return Ok(None) };
            emoji::lookups::find(conn, id)
                .await?
                .map(|e| Target::plain(e.club, e.added_by, Some(format!(":{}:", e.name)), None))
        }
        "DIRECT_MESSAGE" => {
            let Some(id) = number() else { return Ok(None) };
            // only its author deletes one, so it's never removed
            messages::lookups::direct_message(conn, id).await?.map(|r| Target {
                conversation: Some(r.conversation),
                author: Some(r.author),
                excerpt: r.excerpt,
                deleted: r.deleted,
                text: r.text,
                media: r.media,
                edited_at: r.edited_at,
                ..Target::default()
            })
        }
        // USER and PROFILE_PICTURE: the person
        _ => {
            let Some(id) = uuid() else { return Ok(None) };
            identity::summaries(&mut *conn, &[id])
                .await?
                .remove(&id)
                .map(|u| Target::plain(None, u.id, None, Some(format!("/u/{}", u.login))))
        }
    };
    Ok(found)
}

/// The Community's content (E32-S03), read directly: hidden by a moderator counts as removed.
async fn community_target(conn: &mut PgConnection, kind: &str, id: &str) -> Result<Option<Target>, sqlx::Error> {
    let uuid = || Uuid::parse_str(id).ok();
    let number = || id.parse::<i64>().ok();
    let found = match kind {
        "COMMUNITY_POST" => {
            let Some(id) = uuid() else { return Ok(None) };
            sqlx::query!(
                r#"SELECT author_id, body, media_ids, root_id, deleted_at IS NOT NULL AS "deleted!",
                          hidden_at IS NOT NULL AS "hidden!"
                   FROM community.posts WHERE id = $1"#,
                id
            )
            .fetch_optional(&mut *conn)
            .await?
            .map(|r| Target {
                author: Some(r.author_id),
                excerpt: Some(community_excerpt(&r.body)),
                link: Some(format!("/community/posts/{}", r.root_id.unwrap_or(id))),
                deleted: r.deleted || r.hidden,
                text: Some(r.body),
                media: r.media_ids,
                removed: r.hidden,
                ..Target::default()
            })
        }
        "ROOM_MESSAGE" => {
            let Some(id) = number() else { return Ok(None) };
            sqlx::query!(
                r#"SELECT author_id, body, media_ids, edited_at, deleted_at IS NOT NULL AS "deleted!",
                          hidden_at IS NOT NULL AS "hidden!"
                   FROM community.room_messages WHERE id = $1"#,
                id
            )
            .fetch_optional(&mut *conn)
            .await?
            .map(|r| Target {
                author: Some(r.author_id),
                excerpt: Some(community_excerpt(&r.body)),
                deleted: r.deleted || r.hidden,
                text: Some(r.body),
                media: r.media_ids,
                edited_at: r.edited_at,
                removed: r.hidden,
                ..Target::default()
            })
        }
        _ => None,
    };
    Ok(found)
}

/// Whether the channel is gone (Java's `channelExists`, the row only).
///
/// # Errors
/// The database's.
pub async fn channel_gone(conn: &mut PgConnection, target: &Target) -> Result<bool, sqlx::Error> {
    let Some(channel) = target.channel else { return Ok(false) };
    let exists =
        sqlx::query_scalar!(r#"SELECT EXISTS (SELECT 1 FROM space.channels WHERE id = $1) AS "exists!""#, channel)
            .fetch_one(conn)
            .await?;
    Ok(!exists)
}

/// People have no channel; content needs read access to its channel (a deleted channel: nobody); a direct message
/// its conversation's participants.
///
/// # Errors
/// The database's.
pub async fn can_read(conn: &mut PgConnection, actor: Actor, target: &Target) -> Result<bool, sqlx::Error> {
    if let Some(conversation) = target.conversation {
        return messages::lookups::is_participant(conn, conversation, actor.user).await;
    }
    let Some(channel) = target.channel else { return Ok(true) };
    Ok(clubs::spaces::channel(conn, channel, actor).await?.is_some_and(|c| c.can_read))
}

#[cfg(test)]
mod tests {
    use super::community_excerpt;

    #[test]
    fn community_excerpts_keep_their_lines() {
        assert_eq!(community_excerpt("a\n\nb"), "a\n\nb");
        assert_eq!(community_excerpt(&"x".repeat(141)), format!("{}…", "x".repeat(139)));
    }
}
