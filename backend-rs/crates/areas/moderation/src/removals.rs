//! Moderators remove community content (E32-S03, moved from Java in E61-S09c): it stays in its thread as removed, the
//! author hears of it with the reason and note given and a copy of what they posted, never from whom (#1185, MO-3a),
//! and the audit log keeps who did it and why. An admin's post goes to the admins through a report instead (#1215).

use clubs::Actor;
use domain::problem::Problem;
use notify::removal::{Posted, Why};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{Error, Refusal, moderators};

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
) -> Result<Removal, Error> {
    if !moderators::is_moderator(&mut *conn, actor).await? {
        return Err(Refusal::NotAModerator.into());
    }
    let post = sqlx::query!(
        r#"SELECT p.author_id, p.body, cardinality(p.media_ids) AS "pictures!", t.name AS topic, p.hidden_at IS NOT NULL AS "removed!",
                  p.deleted_at IS NOT NULL AS "deleted!", p.root_id,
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
        return Ok(Removal::Done);
    }
    if post.deleted {
        // #1531: its author deleted it already: nothing to remove, nobody to tell; its open reports are decided
        close_reports(conn, actor, id, now).await?;
        let name = identity::summaries(&mut *conn, &[post.author_id])
            .await?
            .remove(&post.author_id)
            .map_or_else(|| "Its author".to_owned(), |p| p.display_name);
        return Ok(Removal::AlreadyDeleted(name));
    }
    if post.by_admin && !actor.admin {
        return Err(Refusal::AdminsContent.into());
    }
    sqlx::query!("UPDATE community.posts SET hidden_at = $1, hidden_by = $2 WHERE id = $3", now, actor.user, id)
        .execute(&mut *conn)
        .await?;
    // the code review on S09c: notices about it stop quoting it (as posts' community::unsay)
    for kind in ["REPLY", "QUOTE"] {
        notify::withdrawn::neutral(&mut *conn, &format!("COMMUNITY_{kind}:{id}"), "This reply isn't available.")
            .await?;
    }
    if let Some(root) = post.root_id {
        // #1531: once only: a reply its author deleted was taken off the count then (and isn't removed again)
        sqlx::query!("UPDATE community.posts SET reply_count = greatest(reply_count - 1, 0) WHERE id = $1", root)
            .execute(&mut *conn)
            .await?;
    }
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
            // #1482 (the coordinator's call): the topic only; the id is the target, and no removed text is kept
            label: Some(post.topic.clone()),
            details,
        },
        now,
    )
    .await?;
    Ok(Removal::Done)
}

/// What a moderator's removal of a Community post came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Removal {
    Done,
    /// #1531: its author had deleted it already (their name): 409 `ALREADY_DELETED`, after the reports' decisions commit.
    AlreadyDeleted(String),
}

impl Removal {
    /// The 409 for [`Removal::AlreadyDeleted`].
    #[must_use]
    pub fn problem(&self) -> Option<Problem> {
        match self {
            Self::Done => None,
            Self::AlreadyDeleted(name) => Some(Problem::new(
                409,
                "ALREADY_DELETED",
                format!("{name} already deleted this, so there's nothing to remove."),
            )),
        }
    }
}

/// #1531: every open report about a Community post is decided ACTIONED, by this moderator, and each reporter hears
/// "Your report was handled" as from Java's `ReportHandled` listener.
async fn close_reports(conn: &mut PgConnection, actor: Actor, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let decided = sqlx::query!(
        "UPDATE report.reports SET status = 'ACTIONED', decided_by = $1, decided_at = $2
         WHERE target_type = 'COMMUNITY_POST' AND target_id = $3 AND status = 'OPEN'
         RETURNING id, reporter_id",
        actor.user,
        now,
        id.to_string()
    )
    .fetch_all(&mut *conn)
    .await?;
    for each in decided {
        let draft = notify::Draft {
            kind: notify::Type::ReportHandled,
            title: "Your report was handled".into(),
            body: Some("Thanks for telling us. The people who look after this have dealt with it.".into()),
            link: None,
            data: serde_json::json!({}),
            dedup_key: format!("REPORT_HANDLED:{}", each.id),
        };
        let request =
            notify::Request { draft, recipients: vec![each.reporter_id], actor_id: None, through_busy: false };
        notify::request(conn, &request).await?;
    }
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
                link: None, // #1070 (NM-5): its notice page, as a club removal's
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
