//! The Community tab (E32-S01, moved from Java in E61-S09c): short posts in topics, for everyone signed in. A post has
//! up to 500 characters and 4 images; replies thread under their root post; a repost shares a post with my followers
//! and a quote embeds it (E32-S08); one post can be pinned to my profile (E32-S09). People never see posts by those
//! they blocked or who blocked them. Authors delete their own; moderators remove (the `moderation` crate).
//!
//! Every list is built set-based: one query per kind of thing shown (topics, people, media, reactions, reposts and the
//! posts reposts and quotes point at), whatever the number of posts.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use clubs::Actor;
use platform::AppState;
use platform::http::{ApiProblem, Body, Params, PathParam, bad_parameter};

use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// Characters in a post, counted as people count them (code points).
pub const MAX_LENGTH: usize = 500;
pub const MAX_IMAGES: usize = 4;
/// Posts per page.
const PAGE: i64 = 30;

/// Why the Community said no: Java's codes and words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    NotFound,
    Empty,
    TooLong,
    TooManyImages,
    TopicInvalid,
    ImagesOnly,
    OneEmoji,
    CannotPin,
    NotYours,
    TopicArchived,
    /// #1096 (S09C-1): a reply under a first post that's deleted or removed.
    ThreadClosed,
}

impl Refusal {
    #[must_use]
    pub fn problem(self) -> domain::problem::Problem {
        let (status, code, detail) = match self {
            Self::NotFound => (404, "COMMUNITY_POST_NOT_FOUND", "This post isn't available."),
            Self::Empty => (400, "COMMUNITY_POST_EMPTY", "Write something or add an image."),
            Self::TooLong => (400, "COMMUNITY_POST_TOO_LONG", "A post can have up to 500 characters."),
            Self::TooManyImages => (400, "COMMUNITY_TOO_MANY_IMAGES", "A post can have up to 4 images."),
            Self::TopicInvalid => (400, "COMMUNITY_TOPIC_INVALID", "Choose a topic."),
            Self::ImagesOnly => (400, "COMMUNITY_IMAGES_ONLY", "Community posts take images only."),
            Self::OneEmoji => (400, "UNKNOWN_REACTION", "A reaction is one emoji."),
            Self::CannotPin => (400, "COMMUNITY_CANNOT_PIN", "You can pin one of your own posts."),
            Self::NotYours => (403, "COMMUNITY_NOT_YOURS", "You can only delete your own posts."),
            Self::TopicArchived => {
                (409, "COMMUNITY_TOPIC_ARCHIVED", "This topic is archived, so it takes no new posts or reactions.")
            }
            Self::ThreadClosed => {
                (409, "COMMUNITY_THREAD_CLOSED", "This post isn't available, so its thread takes no new replies.")
            }
        };
        domain::problem::Problem::new(status, code, detail)
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
    /// 400 `UNKNOWN_REACTION`: a custom emoji the Community doesn't have, named.
    NoSuchEmoji(String),
    /// 422 `MEDIA_NOT_ATTACHABLE`.
    Media(String),
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl From<Refusal> for Error {
    fn from(r: Refusal) -> Self {
        Self::Refused(r)
    }
}

impl From<media::Error> for Error {
    fn from(e: media::Error) -> Self {
        match e {
            media::Error::Db(e) => Self::Db(e),
            media::Error::NotAttachable(words) => Self::Media(words),
        }
    }
}

impl From<Error> for platform::http::ApiProblem {
    fn from(e: Error) -> Self {
        use domain::problem::Problem;
        match e {
            Error::Db(e) => e.into(),
            Error::Refused(r) => r.problem().into(),
            Error::NoSuchEmoji(token) => {
                Problem::new(400, "UNKNOWN_REACTION", format!("The Community has no emoji called {token}.")).into()
            }
            Error::Media(words) => Problem::new(422, "MEDIA_NOT_ATTACHABLE", words).into(),
        }
    }
}

/// Where the files posts show are served from.
#[derive(Debug, Clone, Copy)]
pub struct Files<'a> {
    pub public: &'a platform::storage::PublicFiles,
    pub objects: Option<&'a platform::objects::ObjectStore>,
}

impl<'a> Files<'a> {
    #[must_use]
    pub fn of(state: &'a AppState) -> Self {
        Self { public: &state.public_files, objects: state.objects.as_ref() }
    }
}

/// A topic (E32-S01).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Topic {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub description: Option<String>,
}

/// A post or reply as a viewer sees it. A deleted or removed one keeps its place in a thread with nothing of it shown
/// (`deleted`; `hidden` when a moderator removed it). `repostOf` and `quoteOf` embed one level deep.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)] // the API's shape, as Java's CommunityPostView answered it
pub struct PostView {
    pub id: Uuid,
    pub topic: Option<Topic>,
    pub author: Option<identity::UserSummary>,
    pub body: Option<String>,
    pub media: Vec<media::View>,
    pub root_id: Option<Uuid>,
    pub reply_to_id: Option<Uuid>,
    pub reply_count: i32,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    pub deleted: bool,
    pub mine: bool,
    pub hidden: bool,
    /// emoji → count, by emoji (a stable order; Java's was first use).
    pub reaction_counts: domain::counts::OrderedCounts,
    pub my_reactions: Vec<String>,
    pub repost_of: Option<Box<PostView>>,
    pub quote_of: Option<Box<PostView>>,
    pub repost_count: i64,
    pub reposted_by_me: bool,
    /// #1080 (MO-14): to moderators only, a removed post shows with what it said and this banner; never to anyone else.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub removal: Option<RemovalView>,
    /// #1669 (TP-1): the end of the Clubroom team's pin, on the pinned post where it shows as pinned (first on
    /// Everything and on its own topic, and its thread); else null (Following, quote and repost cards).
    #[serde(with = "platform::instant::option")]
    pub team_pinned_until: Option<OffsetDateTime>,
    /// #1764: its author is a Clubroom admin now, so the team may pin it ("Pin to top" on any admin's post). Only
    /// admins are told: false for everyone else (who the admins are isn't listed for all), and on a deleted post.
    pub author_is_admin: bool,
}

/// Who is reading: the person, and whether they are a Clubroom admin (#1764: only admins learn which authors are, for
/// "Pin to top"). A bare id reads as someone who isn't.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Viewer {
    pub user: Uuid,
    pub admin: bool,
}

impl From<Uuid> for Viewer {
    fn from(user: Uuid) -> Self {
        Self { user, admin: false }
    }
}

impl From<&Actor> for Viewer {
    fn from(actor: &Actor) -> Self {
        Self { user: actor.user, admin: actor.admin }
    }
}

/// #1080 (MO-14): "Removed by Marta Costa on Mon 14 Dec at 15:30." / "Reason: …" / "Note: …", for moderators. `purged`:
/// its words went after 90 days (`body` null, no pictures), so it can't be restored.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalView {
    pub removed_by: Option<identity::UserSummary>,
    #[serde(with = "platform::instant")]
    pub removed_at: OffsetDateTime,
    pub reason: Option<String>,
    pub note: Option<String>,
    pub purged: bool,
}

/// A page of posts, newest first; `nextBefore`: ask with `before=` it for the next (none: no more).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<PostView>,
    #[serde(with = "platform::instant::option")]
    pub next_before: Option<OffsetDateTime>,
}

/// A post and its replies, oldest first.
#[derive(Debug, Serialize)]
pub struct Thread {
    pub post: PostView,
    pub replies: Vec<PostView>,
}

/// What a new post asks for.
#[derive(Debug, Default)]
pub struct NewPost {
    pub topic_id: Option<Uuid>,
    pub body: Option<String>,
    pub media_ids: Vec<Uuid>,
    pub reply_to: Option<Uuid>,
    pub quote_of: Option<Uuid>,
}

/// Who removed a post, when and why (#1080).
struct Removal {
    id: Uuid,
    hidden_by: Option<Uuid>,
    hidden_at: OffsetDateTime,
    hidden_reason: Option<String>,
    hidden_note: Option<String>,
}

/// A stored post.
#[derive(Debug, Clone)]
struct Row {
    id: Uuid,
    topic_id: Uuid,
    author_id: Uuid,
    body: String,
    media_ids: Vec<Uuid>,
    root_id: Option<Uuid>,
    reply_to_id: Option<Uuid>,
    reply_count: i32,
    created_at: OffsetDateTime,
    deleted: bool,
    hidden: bool,
    repost_of: Option<Uuid>,
    quote_of: Option<Uuid>,
}

impl Row {
    fn gone(&self) -> bool {
        self.deleted || self.hidden
    }
}

async fn find(conn: &mut PgConnection, id: Uuid) -> Result<Row, Error> {
    let row = sqlx::query_as!(
        Row,
        r#"SELECT id, topic_id, author_id, body, media_ids AS "media_ids!", root_id, reply_to_id, reply_count, created_at,
                  deleted_at IS NOT NULL AS "deleted!", hidden_at IS NOT NULL AS "hidden!", repost_of, quote_of
           FROM community.posts WHERE id = $1"#,
        id
    )
    .fetch_optional(&mut *conn)
    .await?;
    row.ok_or(Error::Refused(Refusal::NotFound))
}

/// The topics, in their order (archived ones left out).
///
/// # Errors
/// The database's.
pub async fn topics(conn: &mut PgConnection) -> Result<Vec<Topic>, sqlx::Error> {
    sqlx::query_as!(
        Topic,
        "SELECT id, slug, name, description FROM community.topics WHERE archived_at IS NULL ORDER BY position, name"
    )
    .fetch_all(conn)
    .await
}

/// Posts (not replies), newest first, before `before` (none: the first page, before now): in one topic when given its
/// slug; `following`, only people I follow, their reposts included (E32-S07, E32-S08), else without reposts.
///
/// #1669 (TP-2): on Everything and on its own topic, never on Following, the Clubroom team's pinned post is left out
/// of the list on every page and goes first on the first one, when I can see it (no block either way). `nextBefore`
/// still comes from the list, so paging is unchanged.
///
/// # Errors
/// The database's.
pub async fn page(
    files: Files<'_>,
    conn: &mut PgConnection,
    me: impl Into<Viewer>,
    topic: Option<&str>,
    before: Option<OffsetDateTime>,
    following: bool,
) -> Result<Page, Error> {
    let viewer = me.into();
    let me = viewer.user;
    let topic = topic.map(str::trim).filter(|t| !t.is_empty());
    let pinned = if following { None } else { team_pinned(conn, topic).await? };
    let first = match &pinned {
        Some((row, until)) if before.is_none() && !row.gone() => {
            let blocked = identity::blocked_either_way(&mut *conn, me).await?;
            (!blocked.contains(&row.author_id)).then(|| (row.clone(), *until))
        }
        _ => None,
    };
    let rows = sqlx::query_as!(
        Row,
        r#"SELECT p.id, p.topic_id, p.author_id, p.body, p.media_ids AS "media_ids!", p.root_id, p.reply_to_id,
                  p.reply_count, p.created_at, false AS "deleted!", false AS "hidden!", p.repost_of, p.quote_of
           FROM community.posts p
           WHERE p.root_id IS NULL AND p.deleted_at IS NULL AND p.hidden_at IS NULL AND p.created_at < $2
             AND NOT EXISTS (SELECT 1 FROM identity.blocks b
                             WHERE (b.blocker_id = $1 AND b.blocked_id = p.author_id)
                                OR (b.blocker_id = p.author_id AND b.blocked_id = $1))
             AND CASE WHEN $3 THEN EXISTS (SELECT 1 FROM social.follows f
                                           WHERE f.follower_id = $1 AND f.followee_id = p.author_id)
                      ELSE p.repost_of IS NULL END
             AND ($4::text IS NULL OR p.topic_id = (SELECT t.id FROM community.topics t WHERE t.slug = $4))
             AND ($6::uuid IS NULL OR p.id <> $6)
           ORDER BY p.created_at DESC, p.id
           LIMIT $5"#,
        me,
        before.unwrap_or_else(OffsetDateTime::now_utc),
        following,
        topic,
        PAGE,
        pinned.as_ref().map(|(r, _)| r.id)
    )
    .fetch_all(&mut *conn)
    .await?;
    let next_before =
        (rows.len() == usize::try_from(PAGE).unwrap_or(usize::MAX)).then(|| rows[rows.len() - 1].created_at);
    let until = first.as_ref().map(|(_, until)| *until);
    let rows = first.map(|(row, _)| row).into_iter().chain(rows).collect();
    let mut items = views(files, conn, viewer, rows).await?;
    if let (Some(until), Some(top)) = (until, items.first_mut()) {
        top.team_pinned_until = Some(until);
    }
    Ok(Page { items, next_before })
}

/// The team's pinned post (`team_pin::current`) and its pin's end, when it belongs on this list: Everything, or its
/// own topic.
async fn team_pinned(conn: &mut PgConnection, topic: Option<&str>) -> Result<Option<(Row, OffsetDateTime)>, Error> {
    let Some(pin) = crate::team_pin::current(&mut *conn, OffsetDateTime::now_utc()).await? else { return Ok(None) };
    let row = match find(conn, pin.post_id).await {
        Ok(row) => row,
        Err(Error::Refused(Refusal::NotFound)) => return Ok(None), // gone since: the pin went with it
        Err(e) => return Err(e),
    };
    if let Some(slug) = topic {
        let own = sqlx::query_scalar!("SELECT slug FROM community.topics WHERE id = $1", row.topic_id)
            .fetch_optional(&mut *conn)
            .await?;
        if own.as_deref() != Some(slug) {
            return Ok(None);
        }
    }
    Ok(Some((row, pin.pinned_until)))
}

/// A post and its replies, oldest first, replies across a block left out. A reply's id opens its whole thread, and a
/// repost's the post it shares.
///
/// # Errors
/// [`Refusal::NotFound`] for a deleted or removed post, or one across a block; the database's.
pub async fn thread(
    files: Files<'_>,
    conn: &mut PgConnection,
    me: impl Into<Viewer>,
    id: Uuid,
) -> Result<Thread, Error> {
    thread_as(files, conn, me.into(), false, id).await
}

/// As [`thread`], for a moderator when `moderator`: a removed post shows with what it said and its [`RemovalView`], and
/// a removed first post keeps its thread even with no replies left (MO-14, #1080).
///
/// # Errors
/// As [`thread`].
pub async fn thread_as(
    files: Files<'_>,
    conn: &mut PgConnection,
    me: impl Into<Viewer>,
    moderator: bool,
    id: Uuid,
) -> Result<Thread, Error> {
    let viewer = me.into();
    let me = viewer.user;
    let mut root = find(conn, id).await?;
    if let Some(parent) = root.root_id {
        root = find(conn, parent).await?;
    } else if let (Some(original), false) = (root.repost_of, root.deleted) {
        root = find(conn, original).await?;
    }
    // R9C-1: moderators and admins open a thread across a block, so blocking one doesn't hide posts from moderation
    let blocked: Vec<Uuid> =
        if moderator { Vec::new() } else { identity::blocked_either_way(&mut *conn, me).await?.into_iter().collect() };
    // #1096 (CO-3, PT-20, CG-1): a first post deleted by its author or removed by a moderator keeps its thread, "This
    // post isn't available." in its place with the replies below (MO-14's moderator view of a removed one: #1080);
    // across a block, the thread goes
    if blocked.contains(&root.author_id) {
        return Err(Refusal::NotFound.into());
    }
    let replies = sqlx::query_as!(
        Row,
        r#"SELECT id, topic_id, author_id, body, media_ids AS "media_ids!", root_id, reply_to_id, reply_count, created_at,
                  deleted_at IS NOT NULL AS "deleted!", hidden_at IS NOT NULL AS "hidden!", repost_of, quote_of
           FROM community.posts WHERE root_id = $1 AND NOT (author_id = ANY($2)) ORDER BY created_at, id"#,
        root.id,
        &blocked
    )
    .fetch_all(&mut *conn)
    .await?;
    let kept_for_moderators = moderator && root.hidden && !root.deleted;
    if root.gone() && replies.iter().all(Row::gone) && !kept_for_moderators {
        return Err(Refusal::NotFound.into()); // with nothing left under it, a deleted post just goes
    }
    let mut all = vec![root];
    all.extend(replies);
    let mut views = views_as(files, conn, viewer, moderator, all).await?.into_iter();
    let mut post = views.next().ok_or(Error::Refused(Refusal::NotFound))?;
    if !post.deleted
        && let Some(pin) = crate::team_pin::current(&mut *conn, OffsetDateTime::now_utc()).await?
        && pin.post_id == post.id
    {
        post.team_pinned_until = Some(pin.pinned_until); // #1669 (TP-1)
    }
    Ok(Thread { post, replies: views.collect() })
}

/// A new post in a topic, a reply (in its parent's thread and topic), or a quote (in the quoted post's topic unless
/// another is chosen). In the caller's transaction.
///
/// # Errors
/// The refusals in Java's order (quote, empty, length, images, parent or topic, image kinds); the database's.
#[allow(clippy::too_many_lines, clippy::single_match_else)] // Java's checks in Java's order, a reply's or a post's
pub async fn publish(
    files: Files<'_>,
    conn: &mut PgConnection,
    me: impl Into<Viewer>,
    new: NewPost,
    now: OffsetDateTime,
) -> Result<PostView, Error> {
    let viewer = me.into();
    let me = viewer.user;
    let mut topic = new.topic_id;
    let quoted = match new.quote_of {
        Some(id) => {
            let original = shareable(conn, me, id).await?;
            if topic.is_none() && new.reply_to.is_none() {
                topic = Some(original.topic_id);
            }
            Some((original.id, original.author_id))
        }
        None => None,
    };
    let text = new.body.as_deref().map_or("", str::trim).to_owned();
    let mut images = Vec::with_capacity(new.media_ids.len());
    for id in new.media_ids {
        if !images.contains(&id) {
            images.push(id);
        }
    }
    if text.is_empty() && images.is_empty() {
        return Err(Refusal::Empty.into());
    }
    if text.chars().count() > MAX_LENGTH {
        return Err(Refusal::TooLong.into());
    }
    if images.len() > MAX_IMAGES {
        return Err(Refusal::TooManyImages.into());
    }
    let mut parent_author = None;
    let (root, topic) = match new.reply_to {
        Some(parent) => {
            let parent = find(conn, parent).await?;
            let blocked = identity::blocked_either_way(&mut *conn, me).await?;
            if blocked.contains(&parent.author_id) {
                return Err(Refusal::NotFound.into());
            }
            // #1531: the thread's root too (across a block, the thread goes), and an open topic. #1096 (S09C-1): under
            // a first post that's deleted or removed, the thread stays readable but closed
            let root = match parent.root_id {
                Some(root) => find(conn, root).await?,
                None => parent.clone(),
            };
            if blocked.contains(&root.author_id) {
                return Err(Refusal::NotFound.into());
            }
            if root.gone() {
                return Err(Refusal::ThreadClosed.into());
            }
            if parent.gone() {
                return Err(Refusal::NotFound.into());
            }
            if !topic_open(conn, parent.topic_id).await? {
                return Err(Refusal::TopicArchived.into());
            }
            parent_author = Some((parent.id, parent.author_id));
            (Some(parent.root_id.unwrap_or(parent.id)), parent.topic_id)
        }
        None => {
            let open = match topic {
                Some(t) => sqlx::query_scalar!(
                    r#"SELECT EXISTS (SELECT 1 FROM community.topics WHERE id = $1 AND archived_at IS NULL) AS "open!""#,
                    t
                )
                .fetch_one(&mut *conn)
                .await?,
                None => false,
            };
            match topic {
                Some(t) if open => (None, t),
                _ => return Err(Refusal::TopicInvalid.into()),
            }
        }
    };
    if !images.is_empty() {
        media::attach(conn, &images, me, media::Purpose::PostAttachment, now).await?;
        let others = sqlx::query_scalar!(
            r#"SELECT count(*) AS "n!" FROM media.media_objects WHERE id = ANY($1) AND kind <> 'IMAGE'"#,
            &images
        )
        .fetch_one(&mut *conn)
        .await?;
        if others > 0 {
            return Err(Refusal::ImagesOnly.into());
        }
    }
    let id = Uuid::now_v7();
    sqlx::query!(
        "INSERT INTO community.posts (id, topic_id, author_id, body, media_ids, root_id, reply_to_id, quote_of, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        id,
        topic,
        me,
        text,
        &images,
        root,
        new.reply_to,
        quoted.map(|(original, _)| original),
        now
    )
    .execute(&mut *conn)
    .await?;
    if let Some(root) = root {
        sqlx::query!("UPDATE community.posts SET reply_count = reply_count + 1 WHERE id = $1", root)
            .execute(&mut *conn)
            .await?;
    }
    if let Some((parent, author)) = parent_author {
        tell(conn, me, Told::Reply, author, parent, id, topic, &text).await?;
    }
    if let Some((original, author)) = quoted {
        // the code review's nit: a reply that also quotes the same person's post tells them once, as the reply
        if parent_author.is_none_or(|(_, replied_to)| replied_to != author) {
            tell(conn, me, Told::Quote, author, original, id, topic, &text).await?;
        }
    }
    one(files, conn, viewer, id).await
}

/// Adds or takes back my reaction (any one emoji, or one of the Community's own), idempotently; the post as I see it
/// afterwards. Not on removed posts or across a block.
///
/// # Errors
/// `UNKNOWN_REACTION`, [`Refusal::NotFound`]; the database's.
pub async fn react(
    files: Files<'_>,
    conn: &mut PgConnection,
    me: impl Into<Viewer>,
    id: Uuid,
    emoji: &str,
    add: bool,
    now: OffsetDateTime,
) -> Result<PostView, Error> {
    let viewer = me.into();
    let me = viewer.user;
    let custom = emoji::token_name(emoji).is_some();
    if !custom && !domain::emoji::is_single(emoji) {
        return Err(Refusal::OneEmoji.into());
    }
    if add && custom && !emoji::exists(conn, None, emoji).await? {
        return Err(Error::NoSuchEmoji(emoji.to_owned()));
    }
    let post = find(conn, id).await?;
    if post.gone() || identity::blocked_either_way(&mut *conn, me).await?.contains(&post.author_id) {
        return Err(Refusal::NotFound.into());
    }
    if add && !topic_open(conn, post.topic_id).await? {
        return Err(Refusal::TopicArchived.into()); // #1531: taking one back still works
    }
    if add {
        sqlx::query!(
            "INSERT INTO community.reactions (post_id, user_id, emoji, created_at) VALUES ($1, $2, $3, $4)
             ON CONFLICT DO NOTHING",
            id,
            me,
            emoji,
            now
        )
        .execute(&mut *conn)
        .await?;
    } else {
        sqlx::query!(
            "DELETE FROM community.reactions WHERE post_id = $1 AND user_id = $2 AND emoji = $3",
            id,
            me,
            emoji
        )
        .execute(&mut *conn)
        .await?;
    }
    one(files, conn, viewer, id).await
}

/// Reposts to my followers, once; a repost of a repost shares the original. Answers the original.
///
/// # Errors
/// [`Refusal::NotFound`]; the database's.
pub async fn repost(
    files: Files<'_>,
    conn: &mut PgConnection,
    me: impl Into<Viewer>,
    id: Uuid,
    now: OffsetDateTime,
) -> Result<PostView, Error> {
    let viewer = me.into();
    let me = viewer.user;
    let original = shareable(conn, me, id).await?;
    let repost = Uuid::now_v7();
    let added = sqlx::query!(
        "INSERT INTO community.posts (id, topic_id, author_id, body, repost_of, created_at) VALUES ($1, $2, $3, '', $4, $5)
         ON CONFLICT DO NOTHING",
        repost,
        original.topic_id,
        me,
        original.id,
        now
    )
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if added == 1 {
        tell(conn, me, Told::Repost, original.author_id, original.id, repost, original.topic_id, "").await?;
    }
    one(files, conn, viewer, original.id).await
}

/// Takes my repost back (of the post, or of the post a repost shares). Answers the original.
///
/// # Errors
/// [`Refusal::NotFound`]; the database's.
pub async fn unrepost(
    files: Files<'_>,
    conn: &mut PgConnection,
    me: impl Into<Viewer>,
    id: Uuid,
    now: OffsetDateTime,
) -> Result<PostView, Error> {
    let viewer = me.into();
    let me = viewer.user;
    let target = find(conn, id).await?;
    let original = target.repost_of.unwrap_or(target.id);
    sqlx::query!(
        "UPDATE community.posts SET deleted_at = $1 WHERE author_id = $2 AND repost_of = $3 AND deleted_at IS NULL",
        now,
        me,
        original
    )
    .execute(&mut *conn)
    .await?;
    one(files, conn, viewer, original).await
}

/// The post behind `id` that may be reposted or quoted: not gone, not across a block; a repost leads to its original.
async fn shareable(conn: &mut PgConnection, me: Uuid, id: Uuid) -> Result<Row, Error> {
    let target = find(conn, id).await?;
    let original = match target.repost_of {
        Some(of) => find(conn, of).await?,
        None => target,
    };
    if original.gone() || identity::blocked_either_way(&mut *conn, me).await?.contains(&original.author_id) {
        return Err(Refusal::NotFound.into());
    }
    if !topic_open(conn, original.topic_id).await? {
        return Err(Refusal::TopicArchived.into()); // #1531: nor reposted or quoted out of a closed topic
    }
    Ok(original)
}

/// #1096 (CO-2): what someone did with your post.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Told {
    Reply,
    Quote,
    Repost,
}

/// #1096 (CO-2, CG-1): tells `author` that I replied to, quoted or reposted `theirs` with `mine`: "Ana replied to your
/// post in Lounge" ("…to your comment…" when `theirs` is itself a reply, as clubs say it: CE-4, #1869) with the
/// reply's first line (a quote's likewise; a repost says nothing more). Never myself; nobody across a block (the
/// dispatcher drops whoever blocked me; replying and sharing across one is refused before this).
/// Replies and quotes are one type (one switch: "Someone replies to or quotes my Community post"), reposts another.
#[allow(clippy::too_many_arguments)]
async fn tell(
    conn: &mut PgConnection,
    me: Uuid,
    told: Told,
    author: Uuid,
    theirs: Uuid,
    mine: Uuid,
    topic: Uuid,
    text: &str,
) -> Result<(), Error> {
    if author == me {
        return Ok(());
    }
    // S09C-3: the people rule (the name, else @handle), isolated inside the sentence (#1233)
    let Some(person) = identity::summaries(&mut *conn, &[me]).await?.remove(&me) else { return Ok(()) };
    let name = if person.display_name.trim().is_empty() { format!("@{}", person.login) } else { person.display_name };
    let name = domain::text::isolate(&name);
    let topic =
        sqlx::query_scalar!("SELECT name FROM community.topics WHERE id = $1", topic).fetch_one(&mut *conn).await?;
    // CE-4 (#1869): a reply to a reply is a reply to their comment
    let comment = matches!(told, Told::Reply)
        && sqlx::query_scalar!(
            r#"SELECT reply_to_id IS NOT NULL AS "reply!" FROM community.posts WHERE id = $1"#,
            theirs
        )
        .fetch_optional(&mut *conn)
        .await?
        .unwrap_or(false);
    let what = if comment { "comment" } else { "post" };
    let (kind, verb, code) = match told {
        Told::Reply => (notify::Type::CommunityReply, "replied to", "REPLY"),
        Told::Quote => (notify::Type::CommunityReply, "quoted", "QUOTE"),
        Told::Repost => (notify::Type::CommunityRepost, "reposted", "REPOST"),
    };
    let first_line = text.lines().map(str::trim).find(|l| !l.is_empty()).map(crate::excerpt);
    let (body, link, dedup_key) = match told {
        Told::Reply | Told::Quote => {
            (first_line, format!("/community/posts/{mine}"), format!("COMMUNITY_{code}:{mine}"))
        }
        // once per person and post, however often it's taken back and reposted
        Told::Repost => (None, format!("/community/posts/{theirs}"), format!("COMMUNITY_REPOST:{theirs}:{me}")),
    };
    let draft = notify::Draft {
        kind,
        title: format!("{name} {verb} your {what} in {}", domain::text::isolate(&topic)),
        body,
        link: Some(link),
        // postId: theirs, so a device keeps one push per post of mine (PU-5's tag)
        data: serde_json::json!({ "postId": theirs, "byPostId": mine, "kind": code }),
        dedup_key,
    };
    let request = notify::Request { draft, recipients: vec![author], actor_id: Some(me), through_busy: false };
    notify::request(conn, &request).await?;
    Ok(())
}

/// What the reply or quote said leaves the notices about it once it's deleted or removed (the code review on S09c,
/// as #1482 for forum posts): "This reply isn't available." in its place.
///
/// # Errors
/// The database's.
pub async fn unsay(conn: &mut PgConnection, post: Uuid) -> Result<(), sqlx::Error> {
    for kind in ["REPLY", "QUOTE"] {
        notify::withdrawn::neutral(&mut *conn, &format!("COMMUNITY_{kind}:{post}"), GONE).await?;
    }
    Ok(())
}

/// The neutral body of a notice about a reply or quote that's gone.
pub const GONE: &str = "This reply isn't available.";

/// #1531: whether a topic still takes posts, replies, reposts, quotes and reactions (not archived).
async fn topic_open(conn: &mut PgConnection, topic: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM community.topics WHERE id = $1 AND archived_at IS NULL) AS "open!""#,
        topic
    )
    .fetch_one(&mut *conn)
    .await
}

/// Someone's pinned post (E32-S09), while it's there and they aren't across a block.
///
/// # Errors
/// The database's.
pub async fn pinned_of(
    files: Files<'_>,
    conn: &mut PgConnection,
    me: impl Into<Viewer>,
    person: Uuid,
) -> Result<Option<PostView>, Error> {
    let viewer = me.into();
    let me = viewer.user;
    if me != person && identity::blocked_either_way(&mut *conn, me).await?.contains(&person) {
        return Ok(None);
    }
    let pinned = sqlx::query_as!(
        Row,
        r#"SELECT p.id, p.topic_id, p.author_id, p.body, p.media_ids AS "media_ids!", p.root_id, p.reply_to_id,
                  p.reply_count, p.created_at, false AS "deleted!", false AS "hidden!", p.repost_of, p.quote_of
           FROM community.pinned_posts pin JOIN community.posts p ON p.id = pin.post_id
           WHERE pin.user_id = $1 AND p.deleted_at IS NULL AND p.hidden_at IS NULL"#,
        person
    )
    .fetch_optional(&mut *conn)
    .await?;
    match pinned {
        Some(row) => Ok(views(files, conn, viewer, vec![row]).await?.into_iter().next()),
        None => Ok(None),
    }
}

/// Pins one of my own posts (not a reply or a repost) to my profile; `None` unpins.
///
/// # Errors
/// [`Refusal::CannotPin`], [`Refusal::NotFound`]; the database's.
pub async fn pin(conn: &mut PgConnection, me: Uuid, id: Option<Uuid>) -> Result<(), Error> {
    let Some(id) = id else {
        sqlx::query!("DELETE FROM community.pinned_posts WHERE user_id = $1", me).execute(&mut *conn).await?;
        return Ok(());
    };
    let post = find(conn, id).await?;
    if post.author_id != me || post.root_id.is_some() || post.repost_of.is_some() || post.gone() {
        return Err(Refusal::CannotPin.into());
    }
    sqlx::query!(
        "INSERT INTO community.pinned_posts (user_id, post_id) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET post_id = excluded.post_id",
        me,
        id
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// An author deletes their own post or reply; a deleted post's replies stay in its thread. Again: nothing.
///
/// # Errors
/// [`Refusal::NotYours`], [`Refusal::NotFound`]; the database's.
pub async fn delete(conn: &mut PgConnection, me: Uuid, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let post = find(conn, id).await?;
    if post.author_id != me {
        return Err(Refusal::NotYours.into());
    }
    if post.deleted {
        return Ok(());
    }
    sqlx::query!("UPDATE community.posts SET deleted_at = $1 WHERE id = $2", now, id).execute(&mut *conn).await?;
    unsay(conn, id).await?;
    if let (Some(root), false) = (post.root_id, post.hidden) {
        // #1531: a reply a moderator removed was already taken off its root's count
        sqlx::query!("UPDATE community.posts SET reply_count = greatest(reply_count - 1, 0) WHERE id = $1", root)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

async fn one(files: Files<'_>, conn: &mut PgConnection, viewer: Viewer, id: Uuid) -> Result<PostView, Error> {
    let row = find(conn, id).await?;
    views(files, conn, viewer, vec![row]).await?.into_iter().next().ok_or(Error::Refused(Refusal::NotFound))
}

/// The posts as I see them, in their order, with the posts their reposts and quotes point at (one level: those don't
/// embed again; one across a block shows as removed).
async fn views(
    files: Files<'_>,
    conn: &mut PgConnection,
    viewer: Viewer,
    rows: Vec<Row>,
) -> Result<Vec<PostView>, Error> {
    views_as(files, conn, viewer, false, rows).await
}

async fn views_as(
    files: Files<'_>,
    conn: &mut PgConnection,
    viewer: Viewer,
    moderator: bool,
    rows: Vec<Row>,
) -> Result<Vec<PostView>, Error> {
    let me = viewer.user;
    let pointed: Vec<Uuid> = rows.iter().flat_map(|r| [r.repost_of, r.quote_of]).flatten().collect();
    let mut embedded: HashMap<Uuid, PostView> = HashMap::new();
    if !pointed.is_empty() {
        let blocked = identity::blocked_either_way(&mut *conn, me).await?;
        let originals: Vec<Row> = sqlx::query_as!(
            Row,
            r#"SELECT id, topic_id, author_id, body, media_ids AS "media_ids!", root_id, reply_to_id, reply_count,
                      created_at, deleted_at IS NOT NULL AS "deleted!", hidden_at IS NOT NULL AS "hidden!", repost_of,
                      quote_of
               FROM community.posts WHERE id = ANY($1)"#,
            &pointed
        )
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|o| if blocked.contains(&o.author_id) { Row { deleted: true, hidden: false, ..o } } else { o })
        .map(|o| Row { repost_of: None, quote_of: None, ..o })
        .collect();
        for view in build(files, conn, viewer, originals, &HashMap::new(), false).await? {
            embedded.insert(view.id, view);
        }
    }
    build(files, conn, viewer, rows, &embedded, moderator).await
}

/// One query per kind of thing shown, then the views.
#[allow(clippy::too_many_lines)] // each kind of thing a post shows, batched
async fn build(
    files: Files<'_>,
    conn: &mut PgConnection,
    viewer: Viewer,
    rows: Vec<Row>,
    embedded: &HashMap<Uuid, PostView>,
    moderator: bool,
) -> Result<Vec<PostView>, Error> {
    let me = viewer.user;
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let mut topic_ids: Vec<Uuid> = rows.iter().map(|r| r.topic_id).collect();
    topic_ids.sort_unstable();
    topic_ids.dedup();
    let topics: HashMap<Uuid, Topic> = sqlx::query_as!(
        Topic,
        "SELECT id, slug, name, description FROM community.topics WHERE id = ANY($1)",
        &topic_ids
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|t| (t.id, t))
    .collect();
    let removed: Vec<Uuid> =
        if moderator { rows.iter().filter(|r| r.hidden && !r.deleted).map(|r| r.id).collect() } else { Vec::new() };
    let mut removals: HashMap<Uuid, Removal> = if removed.is_empty() {
        HashMap::new()
    } else {
        sqlx::query_as!(
            Removal,
            r#"SELECT id, hidden_by, hidden_at AS "hidden_at!", hidden_reason, hidden_note FROM community.posts
               WHERE id = ANY($1) AND hidden_at IS NOT NULL"#,
            &removed
        )
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|r| (r.id, r))
        .collect()
    };
    let shown: Vec<&Row> = rows.iter().filter(|r| !r.gone() || removals.contains_key(&r.id)).collect();
    let mut authors: Vec<Uuid> = shown.iter().map(|r| r.author_id).collect();
    authors.extend(removals.values().filter_map(|r| r.hidden_by));
    authors.sort_unstable();
    authors.dedup();
    let people = identity::summaries(&mut *conn, &authors).await?;
    // #1764: who is an admin, for admins only (anyone else would learn the list from the feed); no query for them
    let admins: HashSet<Uuid> = if viewer.admin {
        sqlx::query_scalar!("SELECT id FROM identity.users WHERE id = ANY($1) AND platform_role = 'ADMIN'", &authors)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect()
    } else {
        HashSet::new()
    };
    let media_ids: Vec<Uuid> = shown.iter().flat_map(|r| r.media_ids.iter().copied()).collect();
    let files = media::views(&mut *conn, files.public, files.objects, &media_ids, OffsetDateTime::now_utc()).await?;
    let mut counts: HashMap<Uuid, domain::counts::OrderedCounts> = HashMap::new();
    let mut mine: HashMap<Uuid, Vec<String>> = HashMap::new();
    for r in sqlx::query!(
        r#"SELECT post_id, emoji, count(*) AS "n!", bool_or(user_id = $2) AS "mine!" FROM community.reactions
           WHERE post_id = ANY($1) GROUP BY post_id, emoji ORDER BY min(created_at), emoji"#,
        &ids,
        me
    )
    .fetch_all(&mut *conn)
    .await?
    {
        if r.mine {
            mine.entry(r.post_id).or_default().push(r.emoji.clone());
        }
        counts.entry(r.post_id).or_default().add(r.emoji, r.n);
    }
    let reposts: HashMap<Uuid, (i64, bool)> = sqlx::query!(
        r#"SELECT repost_of AS "id!", count(*) AS "n!", bool_or(author_id = $2) AS "mine!" FROM community.posts
           WHERE repost_of = ANY($1) AND deleted_at IS NULL GROUP BY repost_of"#,
        &ids,
        me
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|r| (r.id, (r.n, r.mine)))
    .collect();
    Ok(rows
        .into_iter()
        .map(|r| {
            let topic = topics.get(&r.topic_id).cloned();
            if let Some(removal) = removals.remove(&r.id) {
                let purged = r.body.is_empty() && r.media_ids.is_empty();
                return PostView {
                    id: r.id,
                    topic,
                    author: people.get(&r.author_id).cloned(),
                    media: r.media_ids.iter().filter_map(|m| files.get(m).cloned()).collect(),
                    body: (!purged).then_some(r.body),
                    root_id: r.root_id,
                    reply_to_id: r.reply_to_id,
                    reply_count: r.reply_count,
                    created_at: r.created_at,
                    deleted: false,
                    mine: r.author_id == me,
                    hidden: true,
                    reaction_counts: counts.remove(&r.id).unwrap_or_default(),
                    my_reactions: Vec::new(),
                    repost_of: None,
                    quote_of: None,
                    repost_count: 0,
                    reposted_by_me: false,
                    removal: Some(RemovalView {
                        removed_by: removal.hidden_by.and_then(|by| people.get(&by).cloned()),
                        removed_at: removal.hidden_at,
                        reason: removal.hidden_reason,
                        note: removal.hidden_note,
                        purged,
                    }),
                    team_pinned_until: None, // a removal ends the pin (TP-3)
                    author_is_admin: admins.contains(&r.author_id),
                };
            }
            if r.gone() {
                return PostView {
                    id: r.id,
                    topic,
                    author: None,
                    body: None,
                    media: Vec::new(),
                    root_id: r.root_id,
                    reply_to_id: r.reply_to_id,
                    reply_count: r.reply_count,
                    created_at: r.created_at,
                    deleted: true,
                    mine: false,
                    hidden: r.hidden && !r.deleted,
                    reaction_counts: domain::counts::OrderedCounts::new(),
                    my_reactions: Vec::new(),
                    repost_of: None,
                    quote_of: None,
                    repost_count: 0,
                    reposted_by_me: false,
                    removal: None,
                    team_pinned_until: None,
                    author_is_admin: false,
                };
            }
            let (repost_count, reposted_by_me) = reposts.get(&r.id).copied().unwrap_or((0, false));
            PostView {
                id: r.id,
                topic,
                author: people.get(&r.author_id).cloned(),
                body: Some(r.body),
                media: r.media_ids.iter().filter_map(|m| files.get(m).cloned()).collect(),
                root_id: r.root_id,
                reply_to_id: r.reply_to_id,
                reply_count: r.reply_count,
                created_at: r.created_at,
                deleted: false,
                mine: r.author_id == me,
                hidden: false,
                reaction_counts: counts.remove(&r.id).unwrap_or_default(),
                my_reactions: mine.remove(&r.id).unwrap_or_default(),
                repost_of: r.repost_of.and_then(|o| embedded.get(&o).cloned()).map(Box::new),
                quote_of: r.quote_of.and_then(|o| embedded.get(&o).cloned()).map(Box::new),
                repost_count,
                reposted_by_me,
                removal: None,
                team_pinned_until: None, // set by page() and thread() where the pin shows
                author_is_admin: admins.contains(&r.author_id),
            }
        })
        .collect())
}

/// The Community's routes: the app's, signed in only (no token reaches the Community yet).
pub fn routes() -> platform::http::ApiRoutes<AppState> {
    use platform::http::Access::SessionOnly;
    platform::http::ApiRoutes::new()
        .get("/api/community/topics", SessionOnly, http_topics)
        .get("/api/community/posts", SessionOnly, http_page)
        .post("/api/community/posts", SessionOnly, http_publish)
        .get("/api/community/posts/{postId}", SessionOnly, http_thread)
        .delete("/api/community/posts/{postId}", SessionOnly, http_delete)
        .put("/api/community/posts/{postId}/reactions/{emoji}", SessionOnly, http_react)
        .delete("/api/community/posts/{postId}/reactions/{emoji}", SessionOnly, http_unreact)
        .put("/api/community/posts/{postId}/repost", SessionOnly, http_repost)
        .delete("/api/community/posts/{postId}/repost", SessionOnly, http_unrepost)
        .put("/api/me/pinned-community-post", SessionOnly, http_pin)
        .get("/api/users/{userId}/pinned-community-post", SessionOnly, http_pinned)
}

type Answer<T> = Result<Json<T>, ApiProblem>;

#[derive(Debug, Default, serde::Deserialize)]
struct PageParams {
    topic: Option<String>,
    before: Option<String>,
    following: Option<bool>,
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewPostRequest {
    topic_id: Option<Uuid>,
    body: Option<String>,
    #[serde(default)]
    media_ids: Vec<Uuid>,
    reply_to: Option<Uuid>,
    quote_of: Option<Uuid>,
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PinRequest {
    post_id: Option<Uuid>,
}

async fn http_topics(State(state): State<AppState>, _actor: Actor) -> Answer<Vec<Topic>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(topics(&mut conn).await?))
}

async fn http_page(State(state): State<AppState>, actor: Actor, Params(p): Params<PageParams>) -> Answer<Page> {
    let before = match p.before.as_deref() {
        // A query string's "+" arrives as a space.
        Some(v) => Some(
            platform::instant::parse(&v.replace(' ', "+"))
                .ok_or_else(|| bad_parameter(format!("before: {v:?} is not a date and time with an offset.")))?,
        ),
        None => None, // the first page (#1669: the team's pin goes first on it)
    };
    let mut conn = state.pool.acquire().await?;
    let page =
        page(Files::of(&state), &mut conn, &actor, p.topic.as_deref(), before, p.following.unwrap_or(false)).await?;
    Ok(Json(page))
}

async fn http_thread(State(state): State<AppState>, actor: Actor, PathParam(id): PathParam<Uuid>) -> Answer<Thread> {
    let mut conn = state.pool.acquire().await?;
    // #1080 (MO-14): moderators see a removed post with its banner, so they can decide on it
    let moderator = actor.admin
        || sqlx::query_scalar!(
            r#"SELECT EXISTS (SELECT 1 FROM community.moderators WHERE user_id = $1) AS "exists!""#,
            actor.user
        )
        .fetch_one(&mut *conn)
        .await?;
    Ok(Json(thread_as(Files::of(&state), &mut conn, &actor, moderator, id).await?))
}

async fn http_publish(
    State(state): State<AppState>,
    actor: Actor,
    Body(request): Body<Option<NewPostRequest>>,
) -> Result<(StatusCode, Json<PostView>), ApiProblem> {
    let r = request.unwrap_or_default();
    let new = NewPost {
        topic_id: r.topic_id,
        body: r.body,
        media_ids: r.media_ids,
        reply_to: r.reply_to,
        quote_of: r.quote_of,
    };
    let mut tx = state.pool.begin().await?;
    let view = publish(Files::of(&state), &mut tx, &actor, new, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view)))
}

async fn http_react(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((id, emoji)): PathParam<(Uuid, String)>,
) -> Answer<PostView> {
    let mut tx = state.pool.begin().await?;
    let view = react(Files::of(&state), &mut tx, &actor, id, &emoji, true, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn http_unreact(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((id, emoji)): PathParam<(Uuid, String)>,
) -> Answer<PostView> {
    let mut tx = state.pool.begin().await?;
    let view = react(Files::of(&state), &mut tx, &actor, id, &emoji, false, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn http_repost(State(state): State<AppState>, actor: Actor, PathParam(id): PathParam<Uuid>) -> Answer<PostView> {
    let mut tx = state.pool.begin().await?;
    let view = repost(Files::of(&state), &mut tx, &actor, id, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn http_unrepost(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Answer<PostView> {
    let mut tx = state.pool.begin().await?;
    let view = unrepost(Files::of(&state), &mut tx, &actor, id, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn http_delete(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    delete(&mut tx, actor.user, id, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn http_pin(
    State(state): State<AppState>,
    actor: Actor,
    Body(request): Body<Option<PinRequest>>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    pin(&mut tx, actor.user, request.unwrap_or_default().post_id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Someone's pinned post, or 204 when there's none to show.
async fn http_pinned(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(person): PathParam<Uuid>,
) -> Result<Response, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(match pinned_of(Files::of(&state), &mut conn, &actor, person).await? {
        Some(view) => Json(view).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    })
}
