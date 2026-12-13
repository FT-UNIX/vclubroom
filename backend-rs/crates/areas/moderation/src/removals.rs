//! Moderators remove community content (E32-S03, moved from Java in E61-S09c): it stays in its thread as removed, the
//! author hears of it with the reason and note given and a copy of what they posted, never from whom (#1185, MO-3a),
//! and the audit log keeps who did it and why. An admin's post goes to the admins through a report instead (#1215).

use clubs::Actor;
use notify::removal::{Posted, Why};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{Error, Refusal, moderators};

/// How much of the removed text the audit log keeps as its label, in characters.
const LABEL: usize = 140;

/// The start of a body, for the audit log's label.
#[must_use]
pub fn label(body: &str) -> String {
    if body.chars().count() <= LABEL {
        body.to_owned()
    } else {
        let mut short: String = body.chars().take(LABEL - 1).collect();
        short.push('…');
        short
    }
}

/// Removes a community post or reply, in the caller's transaction. Removing it again does nothing.
///
/// # Errors
/// [`Refusal::NotAModerator`], [`Refusal::PostNotFound`], [`Refusal::AdminsContent`]; the database's.
pub async fn post(
    conn: &mut PgConnection,
    actor: Actor,
    id: Uuid,
    why: &Why,
    now: OffsetDateTime,
) -> Result<(), Error> {
    if !moderators::is_moderator(&mut *conn, actor).await? {
        return Err(Refusal::NotAModerator.into());
    }
    let post = sqlx::query!(
        r#"SELECT p.author_id, p.body, cardinality(p.media_ids) AS "pictures!", t.name AS topic, p.hidden_at IS NOT NULL AS "removed!",
                  EXISTS (SELECT 1 FROM identity.users u WHERE u.id = p.author_id AND u.platform_role = 'ADMIN')
                      AS "by_admin!"
           FROM community.posts p JOIN community.topics t ON t.id = p.topic_id
           WHERE p.id = $1
           FOR UPDATE OF p"#,
        id
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Error::Refused(Refusal::PostNotFound))?;
    if post.removed {
        return Ok(());
    }
    if post.by_admin && !actor.admin {
        return Err(Refusal::AdminsContent.into());
    }
    sqlx::query!("UPDATE community.posts SET hidden_at = $1, hidden_by = $2 WHERE id = $3", now, actor.user, id)
        .execute(&mut *conn)
        .await?;
    let posted = Posted { text: &post.body, pictures: usize::try_from(post.pictures).unwrap_or(0) };
    tell_author(
        conn,
        post.author_id,
        format!("A moderator removed your Community post in {}", post.topic),
        notify::removal::body(why, posted),
        Kind::Post,
        &id.to_string(),
    )
    .await?;
    let mut details = why.audit();
    details["authorId"] = serde_json::json!(post.author_id);
    admin::audit::record(
        conn,
        admin::audit::Entry {
            actor: actor.user,
            action: "COMMUNITY_POST_REMOVED",
            target_type: "COMMUNITY_POST",
            target_id: id.to_string(),
            label: (!post.body.is_empty()).then(|| label(&post.body)),
            details,
        },
        now,
    )
    .await?;
    Ok(())
}

/// What was removed, for the notice's data (the notice page asks for a review with it).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Post,
    Message,
}

impl Kind {
    fn code(self) -> &'static str {
        match self {
            Self::Post => "POST",
            Self::Message => "MESSAGE",
        }
    }
}

/// The author hears of it through a block too, since it's about their own words; never who did it.
async fn tell_author(
    conn: &mut PgConnection,
    author: Uuid,
    title: String,
    body: String,
    kind: Kind,
    id: &str,
) -> Result<(), sqlx::Error> {
    notify::request(
        conn,
        &notify::Request {
            draft: notify::Draft {
                kind: notify::Type::CommunityContentRemoved,
                title,
                body: Some(body),
                link: Some("/community".to_owned()),
                data: serde_json::json!({ "kind": kind.code(), "contentId": id }),
                dedup_key: format!("COMMUNITY_CONTENT_REMOVED:{}:{id}", kind.code()),
            },
            recipients: vec![author],
            actor_id: None,
            through_busy: false,
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_keep_140_characters() {
        assert_eq!(label("short"), "short");
        let cut = label(&"é".repeat(141));
        assert_eq!(cut.chars().count(), 140);
        assert!(cut.ends_with('…'));
        assert_eq!(label(&"a".repeat(140)), "a".repeat(140));
    }
}
