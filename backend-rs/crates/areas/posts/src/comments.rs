//! Comments and replies (forum.md §4, BR-15, BR-17): one level of replies, to top-level comments of the same post.
//! New comments are pushed to the channel's feed (the counter) and the open thread; edits and deletions to the open
//! thread (E09-S04). A row Clubroom wrote (`system_kind`, E36-S03: a goal's milestone) is never edited or replied to,
//! and only moderators delete it; Java writes those still (`GoalThreadMarkers`).

use clubs::Actor;
use clubs::spaces::ChannelAccess;
use domain::text::java_strip;
use platform::realtime::{self, Push};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::bridge::{self, CommentAdded};
use crate::cursor::Cursor;
use crate::http::{CommentResponse, Page};
use crate::posts::{Post, load_for_update, micros};
use crate::reactions::{self, Target};
use crate::{Can, Error, Refusal, excerpt};

#[derive(Debug, Clone)]
struct Comment {
    id: Uuid,
    post_id: Uuid,
    parent_id: Option<Uuid>,
    author_id: Uuid,
    body: String,
    created_at: OffsetDateTime,
    edited_at: Option<OffsetDateTime>,
    deleted_at: Option<OffsetDateTime>,
    deleted_by: Option<Uuid>,
    system_kind: Option<String>,
}

impl Comment {
    fn is_deleted(&self) -> bool {
        self.deleted_at.is_some()
    }
}

async fn find(conn: &mut PgConnection, id: Uuid) -> Result<Option<Comment>, sqlx::Error> {
    sqlx::query_as!(
        Comment,
        "SELECT id, post_id, parent_id, author_id, body, created_at, edited_at, deleted_at, deleted_by, system_kind
         FROM forum.comments WHERE id = $1",
        id
    )
    .fetch_optional(conn)
    .await
}

/// The comment and its post, locked for the change; `COMMENT_NOT_FOUND`. The post is locked first and the comment
/// read again under that lock (#1078): two deletes at once can't both see it alive and both say so.
async fn load(conn: &mut PgConnection, id: Uuid) -> Result<(Comment, Post), Error> {
    let post_id = find(conn, id).await?.ok_or(Refusal::CommentNotFound)?.post_id;
    let post = load_for_update(conn, post_id).await?.ok_or(Refusal::PostNotFound)?;
    let comment = find(conn, id).await?.ok_or(Refusal::CommentNotFound)?;
    Ok((comment, post))
}

fn current_era(access: &ChannelAccess, post: &Post) -> Result<(), Error> {
    if access.is_current_era(post.era) { Ok(()) } else { Err(Refusal::HistoryReadOnly.into()) }
}

async fn views(
    conn: &mut PgConnection,
    page: Vec<Comment>,
    post: &Post,
    access: &ChannelAccess,
    viewer: Uuid,
) -> Result<Vec<CommentResponse>, Error> {
    let mut authors: Vec<Uuid> = page.iter().map(|c| c.author_id).collect();
    authors.sort_unstable();
    authors.dedup();
    let people = identity::summaries(&mut *conn, &authors).await?;
    let ids: Vec<Uuid> = page.iter().map(|c| c.id).collect();
    let reacted = reactions::of(conn, Target::Comment, &ids, viewer).await?;
    Ok(page
        .into_iter()
        .map(|c| {
            let deleted = c.is_deleted();
            let can = Can::of(access, post.era, c.author_id, viewer, deleted);
            let system = c.system_kind.is_some();
            let (reaction_counts, my_reactions) = reactions::split(reacted.get(&c.id));
            CommentResponse {
                id: c.id,
                post_id: c.post_id,
                parent_id: c.parent_id,
                author: people.get(&c.author_id).cloned(),
                body: if deleted { None } else { Some(c.body) },
                reaction_counts,
                my_reactions,
                deleted,
                deleted_by_moderator: deleted && c.deleted_by != Some(c.author_id),
                can_edit: can.edit && !system,
                can_delete: if system { can.moderate } else { can.delete },
                created_at: c.created_at,
                edited_at: c.edited_at,
                system_kind: c.system_kind,
            }
        })
        .collect())
}

async fn view_one(
    conn: &mut PgConnection,
    comment: Comment,
    post: &Post,
    access: &ChannelAccess,
    viewer: Uuid,
) -> Result<CommentResponse, Error> {
    views(conn, vec![comment], post, access, viewer).await?.pop().ok_or(Error::Refused(Refusal::CommentNotFound))
}

/// A post's comments, oldest first, replies among them by time: a reply is always younger than its parent, so the
/// parent comes on the same page or an earlier one.
///
/// # Errors
/// `POST_NOT_FOUND`, `CHANNEL_READ_DENIED`.
pub async fn list(
    conn: &mut PgConnection,
    actor: Actor,
    post: Uuid,
    after: Cursor,
    limit: i64,
) -> Result<Page<CommentResponse>, Error> {
    let post = sqlx::query_as!(
        Post,
        "SELECT id, channel_id, space_id, club_id, author_id, era, title, body, pinned, status, comment_count,
                created_at, edited_at, deleted_by
         FROM forum.posts WHERE id = $1",
        post
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Refusal::PostNotFound)?;
    let access = crate::readable(crate::channel(conn, post.channel_id, actor).await?)?;
    let mut rows = sqlx::query_as!(
        Comment,
        "SELECT id, post_id, parent_id, author_id, body, created_at, edited_at, deleted_at, deleted_by, system_kind
         FROM forum.comments
         WHERE post_id = $1 AND (created_at > $2 OR (created_at = $2 AND id > $3))
         ORDER BY created_at, id LIMIT $4",
        post.id,
        after.at,
        after.id,
        limit + 1
    )
    .fetch_all(&mut *conn)
    .await?;
    let more = i64::try_from(rows.len()).unwrap_or(i64::MAX) > limit;
    rows.truncate(usize::try_from(limit).unwrap_or(usize::MAX));
    let next_cursor = more.then(|| rows.last().map(|c| Cursor { at: c.created_at, id: c.id }.encode())).flatten();
    Ok(Page { items: views(conn, rows, &post, &access, actor.user).await?, next_cursor })
}

/// A comment, or a reply to a top-level comment of the same post (BR-17); raises `CommentAdded` and tells the feed
/// and the open thread.
///
/// # Errors
/// In Java's order: `POST_NOT_FOUND` (a deleted one too), `CHANNEL_WRITE_DENIED`, `HISTORY_READ_ONLY`, then
/// `INVALID_PARENT` for a parent that doesn't exist, is Clubroom's, is on another post or is a reply.
pub async fn add(
    conn: &mut PgConnection,
    actor: Actor,
    post: Uuid,
    body: &str,
    parent: Option<Uuid>,
    now: OffsetDateTime,
) -> Result<CommentResponse, Error> {
    let post = load_for_update(conn, post).await?.filter(|p| !p.is_deleted()).ok_or(Refusal::PostNotFound)?;
    let access = crate::writable(crate::channel(conn, post.channel_id, actor).await?)?;
    current_era(&access, &post)?;
    let parent = match parent {
        None => None,
        Some(id) => Some(find(conn, id).await?.ok_or(Refusal::NoSuchParent)?),
    };
    if let Some(p) = &parent {
        if p.system_kind.is_some() {
            return Err(Refusal::ParentIsSystem.into());
        }
        if p.post_id != post.id || p.parent_id.is_some() {
            return Err(Refusal::InvalidParent.into());
        }
    }
    let id = Uuid::new_v4();
    let text = java_strip(body).to_owned();
    let at = micros(now);
    sqlx::query!(
        "INSERT INTO forum.comments (id, post_id, parent_id, author_id, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
        id,
        post.id,
        parent.as_ref().map(|p| p.id),
        actor.user,
        text,
        at
    )
    .execute(&mut *conn)
    .await?;
    let count = sqlx::query_scalar!(
        "UPDATE forum.posts SET comment_count = comment_count + 1, last_activity_at = $2, version = version + 1
         WHERE id = $1 RETURNING comment_count",
        post.id,
        at
    )
    .fetch_one(&mut *conn)
    .await?;
    let event = CommentAdded {
        comment_id: id,
        post_id: post.id,
        parent_id: parent.as_ref().map(|p| p.id),
        club_id: post.club_id,
        space_id: post.space_id,
        author_id: actor.user,
        post_author_id: post.author_id,
        parent_author_id: parent.as_ref().map(|p| p.author_id),
        excerpt: excerpt(&text),
        occurred_at: now,
        post_title: post.title.clone(),
    };
    bridge::raise(conn, bridge::COMMENT_ADDED, &event).await?;
    // A value, not "+1": a repeat is harmless.
    let pushed = json!({ "postId": post.id, "commentId": id, "parentId": event.parent_id, "commentCount": count });
    let feed = format!("/topic/channels/{}/posts", post.channel_id);
    realtime::queue(conn, &Push::to_topic(feed, "comment.created", pushed.clone())).await?;
    realtime::queue(conn, &Push::to_topic(format!("/topic/posts/{}", post.id), "comment.created", pushed)).await?;
    let comment = find(conn, id).await?.ok_or(Refusal::CommentNotFound)?;
    view_one(conn, comment, &post, &access, actor.user).await
}

/// The author, who can still write in the channel, in the current era.
///
/// # Errors
/// In Java's order: `COMMENT_NOT_FOUND`, `CHANNEL_READ_DENIED`, `NOT_AUTHOR`, `HISTORY_READ_ONLY`,
/// `CHANNEL_WRITE_DENIED`, `COMMENT_DELETED`, `CANNOT_EDIT_SYSTEM`.
pub async fn edit(
    conn: &mut PgConnection,
    actor: Actor,
    id: Uuid,
    body: &str,
    now: OffsetDateTime,
) -> Result<CommentResponse, Error> {
    let (comment, post) = load(conn, id).await?;
    let access = crate::readable(crate::channel(conn, post.channel_id, actor).await?)?;
    if comment.author_id != actor.user {
        return Err(Refusal::NotCommentAuthor.into());
    }
    current_era(&access, &post)?;
    let access = crate::writable(access)?;
    if comment.is_deleted() {
        return Err(Refusal::CommentDeleted.into());
    }
    if comment.system_kind.is_some() {
        return Err(Refusal::CannotEditSystem.into());
    }
    sqlx::query!(
        "UPDATE forum.comments SET body = $2, edited_at = $3 WHERE id = $1",
        id,
        java_strip(body),
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    crate::echoes::comment_edited(conn, id, java_strip(body)).await?;
    push_change(conn, &post, id, "comment.updated").await?;
    let comment = find(conn, id).await?.ok_or(Refusal::CommentNotFound)?;
    view_one(conn, comment, &post, &access, actor.user).await
}

/// The author as for editing, or a moderator; a tombstone stays in its place, and its replies stay (BR-16).
///
/// # Errors
/// `COMMENT_NOT_FOUND`, `CHANNEL_READ_DENIED`, `CANNOT_DELETE`, `HISTORY_READ_ONLY`, `COMMENT_DELETED`.
pub async fn delete(conn: &mut PgConnection, actor: Actor, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let (comment, post) = load(conn, id).await?;
    let access = crate::readable(crate::channel(conn, post.channel_id, actor).await?)?;
    let author = comment.author_id == actor.user && access.can_write && comment.system_kind.is_none();
    if !author && !access.can_moderate {
        return Err(Refusal::CannotDeleteComment.into());
    }
    current_era(&access, &post)?;
    if comment.is_deleted() {
        return Err(Refusal::CommentDeleted.into());
    }
    sqlx::query!(
        "UPDATE forum.comments SET deleted_by = $2, deleted_at = $3 WHERE id = $1",
        id,
        actor.user,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    crate::echoes::comments_deleted(conn, &[id]).await?;
    push_change(conn, &post, id, "comment.deleted").await
}

/// Ids only: each open thread reloads what its viewer may see.
async fn push_change(conn: &mut PgConnection, post: &Post, comment: Uuid, kind: &str) -> Result<(), Error> {
    let payload = json!({ "postId": post.id, "commentId": comment });
    realtime::queue(conn, &Push::to_topic(format!("/topic/posts/{}", post.id), kind, payload)).await?;
    Ok(())
}
