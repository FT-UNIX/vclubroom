//! Posts (forum.md §8.1, §8.2): reading a channel, the club feed and the pinned ones in keyset pages, and writing,
//! editing, deleting and pinning. Pages are decorated in batches: one query each for the authors, the attachments and
//! the reactions, whatever the page size.

use std::collections::HashMap;

use clubs::Actor;
use clubs::spaces::{ChannelAccess, ChannelKind};
use domain::text::java_strip;
use platform::AppState;
use platform::realtime::{self, Push};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::bridge::{self, PostPublished};
use crate::cursor::Cursor;
use crate::http::{NewPost, Page, PostChange, PostResponse};
use crate::reactions::{self, Target};
use crate::{Can, Error, Refusal, excerpt};

/// A post as stored.
#[derive(Debug, Clone)]
pub struct Post {
    pub id: Uuid,
    pub channel_id: Uuid,
    pub space_id: Uuid,
    pub club_id: Uuid,
    pub author_id: Uuid,
    pub era: i32,
    pub title: Option<String>,
    pub body: String,
    pub pinned: bool,
    pub status: String,
    pub comment_count: i32,
    pub created_at: OffsetDateTime,
    pub edited_at: Option<OffsetDateTime>,
    pub deleted_by: Option<Uuid>,
}

impl Post {
    #[must_use]
    pub fn is_deleted(&self) -> bool {
        self.status == "DELETED"
    }

    /// Deleted by someone else than its author: a moderator.
    #[must_use]
    pub fn deleted_by_moderator(&self) -> bool {
        self.is_deleted() && self.deleted_by != Some(self.author_id)
    }
}

/// Java keeps instants to the microsecond, as PostgreSQL does.
pub(crate) fn micros(t: OffsetDateTime) -> OffsetDateTime {
    t.replace_nanosecond(t.nanosecond() / 1000 * 1000).unwrap_or(t)
}

/// Java's `textOf`: the text stripped; none at all needs an attachment.
fn text_of(body: Option<&str>, media: usize) -> Result<String, Error> {
    let text = java_strip(body.unwrap_or_default());
    if text.is_empty() && media == 0 {
        return Err(Refusal::EmptyPost.into());
    }
    Ok(text.to_owned())
}

/// Java's `titleOf`: a blank title is none.
fn title_of(title: Option<&str>) -> Option<String> {
    title.map(java_strip).filter(|t| !t.is_empty()).map(str::to_owned)
}

macro_rules! select_posts {
    ($where:literal $(, $arg:expr)* $(,)?) => {
        sqlx::query_as!(
            Post,
            "SELECT id, channel_id, space_id, club_id, author_id, era, title, body, pinned, status, comment_count,
                    created_at, edited_at, deleted_by
             FROM forum.posts " + $where,
            $($arg),*
        )
    };
}

/// A post, or `POST_NOT_FOUND`.
async fn load(conn: &mut PgConnection, id: Uuid) -> Result<Post, Error> {
    select_posts!("WHERE id = $1", id).fetch_optional(&mut *conn).await?.ok_or(Error::Refused(Refusal::PostNotFound))
}

/// Locked against a concurrent change for the rest of the transaction (Java's `findForUpdate` and `@Version`).
pub(crate) async fn load_for_update(conn: &mut PgConnection, id: Uuid) -> Result<Option<Post>, sqlx::Error> {
    select_posts!("WHERE id = $1 FOR UPDATE", id).fetch_optional(&mut *conn).await
}

/// BR-15.
fn current_era(access: &ChannelAccess, post: &Post) -> Result<(), Error> {
    if access.is_current_era(post.era) { Ok(()) } else { Err(Refusal::HistoryReadOnly.into()) }
}

/// Posts → what this viewer sees, each judged with its own channel's access (`access_of`).
async fn views(
    conn: &mut PgConnection,
    state: &AppState,
    posts: Vec<Post>,
    access_of: &HashMap<Uuid, ChannelAccess>,
    viewer: Uuid,
) -> Result<Vec<PostResponse>, Error> {
    let ids: Vec<Uuid> = posts.iter().map(|p| p.id).collect();
    let mut authors: Vec<Uuid> = posts.iter().map(|p| p.author_id).collect();
    authors.sort_unstable();
    authors.dedup();
    let people = identity::summaries(&mut *conn, &authors).await?;
    let live: Vec<Uuid> = posts.iter().filter(|p| !p.is_deleted()).map(|p| p.id).collect();
    let attached = sqlx::query!(
        "SELECT post_id, media_id FROM forum.post_media WHERE post_id = ANY($1) ORDER BY post_id, position",
        &live
    )
    .fetch_all(&mut *conn)
    .await?;
    let media_ids: Vec<Uuid> = attached.iter().map(|a| a.media_id).collect();
    let files =
        media::views(&mut *conn, &state.public_files, state.objects.as_ref(), &media_ids, OffsetDateTime::now_utc())
            .await?;
    let mut media_of: HashMap<Uuid, Vec<media::View>> = HashMap::new();
    for a in attached {
        if let Some(file) = files.get(&a.media_id) {
            media_of.entry(a.post_id).or_default().push(file.clone());
        }
    }
    let reacted = reactions::of(conn, Target::Post, &ids, viewer).await?;
    Ok(posts
        .into_iter()
        .filter_map(|p| {
            let access = access_of.get(&p.channel_id)?;
            let deleted = p.is_deleted();
            let can = Can::of(access, p.era, p.author_id, viewer, deleted);
            let (reaction_counts, my_reactions) = reactions::split(reacted.get(&p.id));
            Some(PostResponse {
                id: p.id,
                channel_id: p.channel_id,
                club_id: p.club_id,
                era: p.era,
                author: people.get(&p.author_id).cloned(),
                title: if deleted { None } else { p.title.clone() }, // E1482-1: a tombstone keeps no words
                media: if deleted { Vec::new() } else { media_of.remove(&p.id).unwrap_or_default() },
                pinned: p.pinned,
                comment_count: p.comment_count,
                reaction_counts,
                my_reactions,
                deleted,
                deleted_by_moderator: p.deleted_by_moderator(),
                read_only: !access.can_write || !access.is_current_era(p.era),
                can_edit: can.edit,
                can_delete: can.delete,
                can_pin: can.moderate,
                created_at: p.created_at,
                edited_at: p.edited_at,
                body: if deleted { None } else { Some(p.body) },
            })
        })
        .collect())
}

async fn view_one(
    conn: &mut PgConnection,
    state: &AppState,
    post: Post,
    access: ChannelAccess,
    viewer: Uuid,
) -> Result<PostResponse, Error> {
    let access_of = HashMap::from([(post.channel_id, access)]);
    views(conn, state, vec![post], &access_of, viewer).await?.pop().ok_or(Error::Refused(Refusal::PostNotFound))
}

/// The page and its next cursor, from one row more than asked.
fn paged(mut rows: Vec<Post>, limit: i64) -> (Vec<Post>, Option<String>) {
    let more = i64::try_from(rows.len()).unwrap_or(i64::MAX) > limit;
    rows.truncate(usize::try_from(limit).unwrap_or(usize::MAX));
    let next = more.then(|| rows.last().map(|p| Cursor { at: p.created_at, id: p.id }.encode())).flatten();
    (rows, next)
}

/// One post, for whoever can read its channel (a notification's link lands here, E12-S01).
///
/// # Errors
/// `POST_NOT_FOUND`, `CHANNEL_READ_DENIED`.
pub async fn get(conn: &mut PgConnection, state: &AppState, actor: Actor, id: Uuid) -> Result<PostResponse, Error> {
    let post = load(conn, id).await?;
    let access = crate::readable(crate::channel(conn, post.channel_id, actor).await?)?;
    view_one(conn, state, post, access, actor.user).await
}

/// A channel's posts, newest first; `era` None for every era, else only that one (the History tab, E14-S03).
///
/// # Errors
/// `CHANNEL_NOT_FOUND`, `WRONG_CHANNEL_TYPE`, `CHANNEL_READ_DENIED`.
pub async fn list(
    conn: &mut PgConnection,
    state: &AppState,
    actor: Actor,
    channel: Uuid,
    era: Option<i32>,
    after: Cursor,
    limit: i64,
) -> Result<Page<PostResponse>, Error> {
    let access = crate::readable(crate::forum(crate::channel(conn, channel, actor).await?)?)?;
    let rows = select_posts!(
        "WHERE channel_id = $1 AND ($2::int IS NULL OR era = $2)
           AND (created_at < $3 OR (created_at = $3 AND id < $4))
         ORDER BY created_at DESC, id DESC LIMIT $5",
        channel,
        era,
        after.at,
        after.id,
        limit + 1
    )
    .fetch_all(&mut *conn)
    .await?;
    let (page, next_cursor) = paged(rows, limit);
    let access_of = HashMap::from([(channel, access)]);
    Ok(Page { items: views(conn, state, page, &access_of, actor.user).await?, next_cursor })
}

/// The club feed: posts of the club's forum channels the viewer can read, newest first; `era` as in [`list`]. Nothing
/// readable gives an empty page, not an error: a visitor of a members-only club simply sees nothing.
///
/// # Errors
/// `CLUB_NOT_FOUND` (#1078), or the database's.
pub async fn feed(
    conn: &mut PgConnection,
    state: &AppState,
    actor: Actor,
    club: Uuid,
    era: Option<i32>,
    after: Cursor,
    limit: i64,
) -> Result<Page<PostResponse>, Error> {
    clubs::current_era(&mut *conn, club).await?.ok_or(Refusal::ClubNotFound)?;
    let channels: Vec<Uuid> =
        clubs::spaces::readable_channels(conn, club, actor, ChannelKind::Forum).await?.into_iter().collect();
    if channels.is_empty() {
        return Ok(Page { items: Vec::new(), next_cursor: None });
    }
    let rows = select_posts!(
        "WHERE channel_id = ANY($1) AND ($2::int IS NULL OR era = $2)
           AND (created_at < $3 OR (created_at = $3 AND id < $4))
         ORDER BY created_at DESC, id DESC LIMIT $5",
        &channels,
        era,
        after.at,
        after.id,
        limit + 1
    )
    .fetch_all(&mut *conn)
    .await?;
    let (page, next_cursor) = paged(rows, limit);
    let mut on_page: Vec<Uuid> = page.iter().map(|p| p.channel_id).collect();
    on_page.sort_unstable();
    on_page.dedup();
    let access_of = clubs::spaces::channels(conn, &on_page, actor).await?;
    Ok(Page { items: views(conn, state, page, &access_of, actor.user).await?, next_cursor })
}

/// The channel's pinned posts in the current era, newest first, at most 10 (E09-S04).
///
/// # Errors
/// `CHANNEL_NOT_FOUND`, `WRONG_CHANNEL_TYPE`, `CHANNEL_READ_DENIED`.
pub async fn pinned(
    conn: &mut PgConnection,
    state: &AppState,
    actor: Actor,
    channel: Uuid,
) -> Result<Vec<PostResponse>, Error> {
    let access = crate::readable(crate::forum(crate::channel(conn, channel, actor).await?)?)?;
    let rows = select_posts!(
        "WHERE channel_id = $1 AND era = $2 AND pinned ORDER BY created_at DESC LIMIT 10",
        channel,
        access.current_era
    )
    .fetch_all(&mut *conn)
    .await?;
    let access_of = HashMap::from([(channel, access)]);
    views(conn, state, rows, &access_of, actor.user).await
}

/// Publishes a post with its attachments (BR-19, in the same transaction), raises `PostPublished`, and tells the
/// channel's readers.
///
/// # Errors
/// `CHANNEL_NOT_FOUND`, `WRONG_CHANNEL_TYPE`, `CHANNEL_WRITE_DENIED`, `EMPTY_POST`, `MEDIA_NOT_ATTACHABLE`.
pub async fn create(
    conn: &mut PgConnection,
    state: &AppState,
    actor: Actor,
    channel: Uuid,
    new: NewPost,
    now: OffsetDateTime,
) -> Result<PostResponse, Error> {
    let access = crate::writable(crate::forum(crate::channel(conn, channel, actor).await?)?)?;
    let body = text_of(new.body.as_deref(), new.media.len())?;
    let title = title_of(new.title.as_deref());
    media::attach(conn, &new.media, actor.user, media::Purpose::PostAttachment, now).await?;
    let id = Uuid::new_v4();
    let at = micros(now);
    sqlx::query!(
        "INSERT INTO forum.posts (id, channel_id, space_id, club_id, author_id, era, title, body, pinned, status,
                                  comment_count, created_at, last_activity_at, version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, 'PUBLISHED', 0, $9, $9, 0)",
        id,
        channel,
        access.space,
        access.club,
        actor.user,
        access.current_era,
        title,
        body,
        at
    )
    .execute(&mut *conn)
    .await?;
    for (position, media_id) in new.media.iter().enumerate() {
        sqlx::query!(
            "INSERT INTO forum.post_media (post_id, position, media_id) VALUES ($1, $2, $3)",
            id,
            i32::try_from(position).unwrap_or(i32::MAX),
            media_id
        )
        .execute(&mut *conn)
        .await?;
    }
    let event = PostPublished {
        post_id: id,
        channel_id: channel,
        space_id: access.space,
        club_id: access.club,
        author_id: actor.user,
        era: access.current_era,
        title: title.clone(),
        excerpt: excerpt(&body),
        occurred_at: now,
    };
    bridge::raise(conn, bridge::POST_PUBLISHED, &event).await?;
    // #1634: the feed's POSTED row (Java's ActivityRecorder took it from PostPublished)
    platform::activity::queue(
        conn,
        &platform::activity::Activity {
            kind: "POSTED".into(),
            actor_id: event.author_id,
            club_id: event.club_id,
            space_id: Some(event.space_id),
            target_id: event.post_id,
            title: event.title.clone(),
            excerpt: Some(event.excerpt.clone()),
            at: event.occurred_at,
            private_join: false,
            closed_join: false,
        },
    )
    .await?;
    push(conn, channel, id, "post.created").await?;
    let post = load(conn, id).await?;
    view_one(conn, state, post, access, actor.user).await
}

/// The author, who can still write in the channel, in the current era, changes the title and text; the attachments
/// stay.
///
/// # Errors
/// In Java's order: `POST_NOT_FOUND`, `CHANNEL_READ_DENIED`, `NOT_AUTHOR`, `HISTORY_READ_ONLY`,
/// `CHANNEL_WRITE_DENIED`, `POST_DELETED`, `EMPTY_POST`.
pub async fn edit(
    conn: &mut PgConnection,
    state: &AppState,
    actor: Actor,
    id: Uuid,
    change: PostChange,
    now: OffsetDateTime,
) -> Result<PostResponse, Error> {
    let post = load_for_update(conn, id).await?.ok_or(Refusal::PostNotFound)?;
    let access = crate::readable(crate::channel(conn, post.channel_id, actor).await?)?;
    if post.author_id != actor.user {
        return Err(Refusal::NotPostAuthor.into());
    }
    current_era(&access, &post)?;
    let access = crate::writable(access)?;
    if post.is_deleted() {
        return Err(Refusal::PostDeleted.into());
    }
    let media = sqlx::query_scalar!(r#"SELECT count(*) AS "n!" FROM forum.post_media WHERE post_id = $1"#, id)
        .fetch_one(&mut *conn)
        .await?;
    let body = text_of(change.body.as_deref(), usize::try_from(media).unwrap_or(0))?;
    let title = title_of(change.title.as_deref());
    sqlx::query!(
        "UPDATE forum.posts SET title = $2, body = $3, edited_at = $4, version = version + 1 WHERE id = $1",
        id,
        title,
        body,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    crate::echoes::post_edited(conn, id, title.as_deref(), &body).await?;
    push(conn, post.channel_id, id, "post.updated").await?;
    let post = load(conn, id).await?;
    view_one(conn, state, post, access, actor.user).await
}

/// The author as for editing, or a moderator: a tombstone stays in its place, unpinned (BR-16).
///
/// # Errors
/// `POST_NOT_FOUND`, `CHANNEL_READ_DENIED`, `CANNOT_DELETE`, `HISTORY_READ_ONLY`, `POST_DELETED`.
pub async fn delete(conn: &mut PgConnection, actor: Actor, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let post = load_for_update(conn, id).await?.ok_or(Refusal::PostNotFound)?;
    let access = crate::readable(crate::channel(conn, post.channel_id, actor).await?)?;
    let author = post.author_id == actor.user && access.can_write;
    if !author && !access.can_moderate {
        return Err(Refusal::CannotDeletePost.into());
    }
    current_era(&access, &post)?;
    if post.is_deleted() {
        return Err(Refusal::PostDeleted.into());
    }
    sqlx::query!(
        "UPDATE forum.posts SET status = 'DELETED', deleted_by = $2, deleted_at = $3, pinned = false,
                                version = version + 1
         WHERE id = $1",
        id,
        actor.user,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    crate::echoes::posts_deleted(conn, &[(id, post.club_id)]).await?;
    push(conn, post.channel_id, id, "post.deleted").await
}

/// Moderators pin a post above the channel's others, or unpin it.
///
/// # Errors
/// `POST_NOT_FOUND`, `CHANNEL_READ_DENIED`, `CANNOT_PIN`, `HISTORY_READ_ONLY`, `POST_DELETED`.
pub async fn pin(conn: &mut PgConnection, actor: Actor, id: Uuid, pinned: bool) -> Result<(), Error> {
    let post = load_for_update(conn, id).await?.ok_or(Refusal::PostNotFound)?;
    let access = crate::readable(crate::channel(conn, post.channel_id, actor).await?)?;
    if !access.can_moderate {
        return Err(Refusal::CannotPin.into());
    }
    current_era(&access, &post)?;
    if post.is_deleted() {
        return Err(Refusal::PostDeleted.into());
    }
    sqlx::query!("UPDATE forum.posts SET pinned = $2, version = version + 1 WHERE id = $1", id, pinned)
        .execute(&mut *conn)
        .await?;
    push(conn, post.channel_id, id, "post.updated").await
}

/// Ids only: each feed reloads what its viewer may see.
async fn push(conn: &mut PgConnection, channel: Uuid, post: Uuid, kind: &str) -> Result<(), Error> {
    let push = Push::to_topic(format!("/topic/channels/{channel}/posts"), kind, json!({ "postId": post }));
    realtime::queue(conn, &push).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_and_texts_are_java_s() {
        assert_eq!(title_of(Some("  \t ")), None);
        assert_eq!(title_of(Some(" Hello ")).as_deref(), Some("Hello"));
        assert!(matches!(text_of(Some("   "), 0), Err(Error::Refused(Refusal::EmptyPost))));
        assert_eq!(text_of(Some("   "), 1).unwrap(), "");
        assert_eq!(text_of(Some(" hi "), 0).unwrap(), "hi");
    }

    #[test]
    fn excerpts_stop_at_140() {
        assert_eq!(excerpt(&"a".repeat(140)), "a".repeat(140));
        assert_eq!(excerpt(&"a".repeat(141)), format!("{}…", "a".repeat(139)));
        assert_eq!(excerpt(&"🤖".repeat(141)), format!("{}…", "🤖".repeat(139)), "never half an emoji");
    }
}
