//! Moderators remove community content (E32-S03, moved from Java in E61-S09c): it stays in its thread as removed, the
//! author hears of it with the reason and note given and a copy of what they posted, never from whom (#1185, MO-3a),
//! and the audit log keeps who did it and why. An admin's post goes to the admins through a report instead (#1215).

use clubs::Actor;
use domain::problem::Problem;
use notify::removal::{Posted, Why};
use platform::db::PgPool;
use serde::Deserialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::reports::words::Done;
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
        crate::reports::close_for_removal(conn, actor, "COMMUNITY_POST", &id.to_string(), Done::Handled, None, now)
            .await?;
        let name = identity::summaries(&mut *conn, &[post.author_id])
            .await?
            .remove(&post.author_id)
            .map_or_else(|| "Its author".to_owned(), |p| p.display_name);
        return Ok(Removal::AlreadyDeleted(name));
    }
    if post.by_admin && !actor.admin {
        return Err(Refusal::AdminsContent.into());
    }
    // #1080: why, kept for the moderators' banner (MO-14) until a restore or the 90-day purge
    sqlx::query!(
        "UPDATE community.posts SET hidden_at = $1, hidden_by = $2, hidden_reason = $4, hidden_note = $5 WHERE id = $3",
        now,
        actor.user,
        id,
        why.reason,
        why.note
    )
    .execute(&mut *conn)
    .await?;
    // #1762: its open reports are decided with it (ACTIONED, its reporters told, the moderators' notice settled), so
    // nothing waits in a queue on a post that's gone, and nothing escalates
    // #1772: the reporters hear of it once its Undo window is over
    let undo_until = Some(now + UNDO);
    crate::reports::close_for_removal(conn, actor, "COMMUNITY_POST", &id.to_string(), Done::Removed, undo_until, now)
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
        now,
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

/// PT-19: how long the moderator who removed something may take it back, without a reason.
pub const UNDO: time::Duration = time::Duration::seconds(10);
/// A removal's words are purged this long after it (`media::retention::KEEP_REMOVED`); after that it can't come back.
pub const RESTORABLE: time::Duration = time::Duration::days(90);
/// An admin's restore says why, for the audit log (Java's `AuditReasons`).
pub const AUDIT_REASON: usize = 500;

/// #1080 (MO-14): puts a removed post back, with its replies and reactions (which never went). The moderator who removed
/// it may take it back within [`UNDO`] (no reason; the removal notice is taken back while unread); after that only
/// admins restore, saying why, within [`RESTORABLE`]. The author is told it's back, never by whom. An Undo reopens
/// the reports the removal closed (#1772); an admin's restore keeps them decided. In the caller's transaction.
///
/// # Errors
/// [`Refusal::NotAModerator`], [`Refusal::PostNotFound`], [`Refusal::NotRemoved`], [`Refusal::NotAnAdmin`],
/// [`Refusal::ReasonRequired`], [`Refusal::ReasonTooLong`], [`Refusal::RestoreExpired`]; the database's.
pub async fn restore_post(
    conn: &mut PgConnection,
    actor: Actor,
    id: Uuid,
    reason: Option<&str>,
    now: OffsetDateTime,
) -> Result<(), Error> {
    if !moderators::is_moderator(&mut *conn, actor).await? {
        return Err(Refusal::NotAModerator.into());
    }
    let post = sqlx::query!(
        r#"SELECT p.author_id, t.name AS topic, p.hidden_at, p.hidden_by, p.deleted_at IS NOT NULL AS "deleted!", p.root_id,
                  (p.body = '' AND cardinality(p.media_ids) = 0) AS "purged!"
           FROM community.posts p JOIN community.topics t ON t.id = p.topic_id
           WHERE p.id = $1
           FOR UPDATE OF p"#,
        id
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Error::Refused(Refusal::PostNotFound))?;
    let Some(hidden_at) = post.hidden_at.filter(|_| !post.deleted) else {
        return Err(Refusal::NotRemoved.into()); // never removed, put back already, or its author deleted it
    };
    let mut undo = post.hidden_by == Some(actor.user) && now <= hidden_at + UNDO;
    if undo {
        // #1772: by the database's clock too, which the reporters' waiting notices fall due by: an Undo that reopens
        // reports never meets a notice already going. Past it, this is a restore like any other.
        undo =
            sqlx::query_scalar!(r#"SELECT now() <= $1 AS "within!""#, hidden_at + UNDO).fetch_one(&mut *conn).await?;
    }
    let reason = reason.map(str::trim).filter(|r| !r.is_empty());
    if !undo {
        if !actor.admin {
            return Err(Refusal::NotAnAdmin.into());
        }
        if reason.is_none() {
            return Err(Refusal::ReasonRequired.into());
        }
    }
    if reason.is_some_and(|r| r.chars().count() > AUDIT_REASON) {
        return Err(Refusal::ReasonTooLong.into());
    }
    if !undo && (post.purged || now > hidden_at + RESTORABLE) {
        return Err(Refusal::RestoreExpired.into());
    }
    sqlx::query!(
        "UPDATE community.posts SET hidden_at = NULL, hidden_by = NULL, hidden_reason = NULL, hidden_note = NULL
         WHERE id = $1",
        id
    )
    .execute(&mut *conn)
    .await?;
    if let Some(root) = post.root_id {
        // it left its root's count when removed (#1531), so it comes back to it
        sqlx::query!("UPDATE community.posts SET reply_count = reply_count + 1 WHERE id = $1", root)
            .execute(&mut *conn)
            .await?;
    }
    if undo {
        // #1772: "I clicked by mistake": the reports it closed are open again, as they were (an admin's restore keeps them)
        crate::reports::reopen_after_undo(conn, actor.user, "COMMUNITY_POST", &id.to_string(), hidden_at, now).await?;
    }
    let removed_notice = removed_key(Kind::Post, &id.to_string(), hidden_at);
    let taken_back = undo && notify::withdrawn::unsaid(&mut *conn, &removed_notice).await? > 0;
    if !taken_back {
        notify::request(
            &mut *conn,
            &notify::Request {
                draft: notify::Draft {
                    kind: notify::Type::CommunityContentRestored,
                    title: format!("Your Community post in {} is back", post.topic),
                    body: Some("A moderator restored it.".to_owned()),
                    link: Some(format!("/community/posts/{}", post.root_id.unwrap_or(id))),
                    data: serde_json::json!({ "kind": Kind::Post.code(), "contentId": id.to_string() }),
                    dedup_key: format!(
                        "COMMUNITY_CONTENT_RESTORED:{}:{id}:{}",
                        Kind::Post.code(),
                        now.unix_timestamp()
                    ),
                },
                recipients: vec![post.author_id],
                actor_id: None,
                through_busy: false,
            },
        )
        .await?;
    }
    let mut details = serde_json::json!({ "authorId": post.author_id });
    if let Some(r) = reason {
        details["reason"] = serde_json::json!(r);
    }
    if undo {
        details["undo"] = serde_json::json!(true);
    }
    admin::audit::record(
        conn,
        admin::audit::Entry {
            actor: actor.user,
            action: "COMMUNITY_POST_RESTORED",
            target_type: "COMMUNITY_POST",
            target_id: id.to_string(),
            label: Some(post.topic),
            details,
        },
        now,
    )
    .await?;
    Ok(())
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

/// The removal notice's dedup key: one per removal (its time).
fn removed_key(kind: Kind, id: &str, removed_at: OffsetDateTime) -> String {
    format!("COMMUNITY_CONTENT_REMOVED:{}:{id}:{}", kind.code(), removed_at.unix_timestamp())
}

/// The author hears of it through a block too, since it's about their own words; never who did it.
async fn tell_author(
    conn: &mut PgConnection,
    author: Uuid,
    title: String,
    body: String,
    kind: Kind,
    id: &str,
    removed_at: OffsetDateTime,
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
                // the code review on #1080: one per removal, so a removal after a restore is told, and an Undo takes
                // back only its own
                dedup_key: removed_key(kind, id, removed_at),
            },
            recipients: vec![author],
            actor_id: None,
            through_busy: false,
        },
    )
    .await
}

/// #1773: Java's removals of Community things (room messages, while rooms are Java's) hand their open reports to
/// [`content_removed`], in the removal's transaction, so they close as a Rust removal closes them.
pub const CONTENT_REMOVED: &str = "moderation.content_removed";

/// #1773: Java's Undo of such a removal, within its window, reopens the reports it closed ([`content_restored`]).
pub const CONTENT_RESTORED: &str = "moderation.content_restored";

/// What Java removed: `what` is `REMOVED`, or `HANDLED` when its author had deleted it first (#1531).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentRemoved {
    pub target_type: String,
    pub target_id: String,
    pub by: Uuid,
    #[serde(with = "platform::instant")]
    pub at: OffsetDateTime,
    pub what: String,
}

/// Its open reports decided by the moderator who removed it: each reporter told, the round's staff notices settled
/// (as [`post`] does). A removal is decided at its stored time, and its reporters hear only after the Undo window, as
/// a Rust removal's (#1772). One undone already (the Undo's row came first) closes nothing. Idempotent: nothing
/// open, nothing done.
///
/// # Errors
/// The database's.
pub async fn content_removed(pool: &PgPool, e: ContentRemoved) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let actor = Actor { user: e.by, admin: false };
    if e.what == "HANDLED" {
        crate::reports::close_for_removal(&mut tx, actor, &e.target_type, &e.target_id, Done::Handled, None, e.at)
            .await?;
        return tx.commit().await;
    }
    // the stored time, which the Undo names (Java's instant is rounded on the way in)
    let removed_at = sqlx::query_scalar!(
        r#"SELECT hidden_at AS "at!" FROM community.room_messages
           WHERE $1::text = 'ROOM_MESSAGE' AND id::text = $2 AND hidden_by = $3 AND hidden_at IS NOT NULL
           UNION ALL
           SELECT hidden_at FROM community.posts
           WHERE $1::text = 'COMMUNITY_POST' AND id::text = $2 AND hidden_by = $3 AND hidden_at IS NOT NULL"#,
        e.target_type,
        e.target_id,
        e.by
    )
    .fetch_optional(&mut *tx)
    .await?;
    let Some(removed_at) = removed_at else { return Ok(()) }; // put back since, or never removed by them
    let undo_until = Some(removed_at + UNDO);
    crate::reports::close_for_removal(
        &mut tx,
        actor,
        &e.target_type,
        &e.target_id,
        Done::Removed,
        undo_until,
        removed_at,
    )
    .await?;
    tx.commit().await
}

/// Java's Undo of a room message's removal.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentRestored {
    pub target_type: String,
    pub target_id: String,
    pub by: Uuid,
    #[serde(with = "platform::instant")]
    pub removed_at: OffsetDateTime,
    #[serde(with = "platform::instant")]
    pub at: OffsetDateTime,
}

/// The remover's Undo reopens exactly the reports their removal closed, and their reporters' waiting notices never go
/// (as [`restore_post`]'s Undo). Before the removal's own row (out of order): nothing to reopen, and that row then
/// finds the message back and closes nothing. Idempotent.
///
/// # Errors
/// The database's.
pub async fn content_restored(pool: &PgPool, e: ContentRestored) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    crate::reports::reopen_after_undo(&mut tx, e.by, &e.target_type, &e.target_id, e.removed_at, e.at).await?;
    tx.commit().await
}

/// #1215 (MO-4), #1773: "Also remove their posts" in the Community, moved from Java's `CommunityDisabledAccountListener`:
/// the disabled person's posts, replies and room messages since the chosen time are removed by the admin who disabled
/// them (no notice: the account is disabled), and each one's open reports are decided with it. Idempotent: what's
/// removed already is left as it is.
///
/// # Errors
/// The database's.
pub async fn account_disabled(
    pool: &PgPool,
    user: Uuid,
    by: Uuid,
    at: OffsetDateTime,
    since: Option<OffsetDateTime>,
) -> Result<(), sqlx::Error> {
    let Some(since) = since else { return Ok(()) };
    let mut tx = pool.begin().await?;
    let posts = sqlx::query_scalar!(
        "UPDATE community.posts SET hidden_at = $1, hidden_by = $2
         WHERE author_id = $3 AND created_at >= $4 AND hidden_at IS NULL RETURNING id",
        at,
        by,
        user,
        since
    )
    .fetch_all(&mut *tx)
    .await?;
    let messages = sqlx::query_scalar!(
        "UPDATE community.room_messages SET hidden_at = $1, hidden_by = $2
         WHERE author_id = $3 AND created_at >= $4 AND hidden_at IS NULL RETURNING id",
        at,
        by,
        user,
        since
    )
    .fetch_all(&mut *tx)
    .await?;
    let actor = Actor { user: by, admin: true };
    let things = posts
        .iter()
        .map(|id| ("COMMUNITY_POST", id.to_string()))
        .chain(messages.iter().map(|id| ("ROOM_MESSAGE", id.to_string())));
    for (kind, id) in things {
        crate::reports::close_for_removal(&mut tx, actor, kind, &id, Done::Removed, None, at).await?;
    }
    tx.commit().await
}
