//! Forum channels (ARCHITECTURE.md §1): posts (a post is a thread), one level of comments under them, emoji reactions on
//! both, pins, the club feed across its forum channels, and unread counts. Moved from Java in E61-S09.
//!
//! Who reads, writes and moderates is the channel's space's rule (`clubs::spaces::channel`); what changes once written
//! is [`Can`]. Content of an earlier era is read-only for everyone (BR-15), and nothing is ever hard-deleted: a deleted
//! post or comment keeps its place with no text (BR-16).
//!
//! Every change is pushed after its commit (`platform::realtime::queue`), with ids and counts only, the same for every
//! subscriber: a channel's topic carries what its feed shows, a post's topic what its open thread shows. New posts and
//! comments are raised for Java's listeners that haven't moved ([`bridge`]).

pub mod bridge;
pub mod comments;
pub mod community;
pub mod cursor;
pub mod http;
pub mod lookups;
pub mod posts;
pub mod reactions;
pub mod reads;
pub mod team_pin;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use clubs::Actor;
use clubs::spaces::{ChannelAccess, ChannelKind};
use domain::problem::Problem;
use platform::AppState;
use platform::http::{ApiProblem, ApiRoutes, Body, Params, PathParam, Scope, bad_parameter};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::cursor::Cursor;

/// Why the forum said no: Java's codes, statuses and words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    PostNotFound,
    CommentNotFound,
    ChannelNotFound,
    ClubNotFound,
    /// A chat channel where a forum one was wanted.
    NotAForum,
    ChannelReadDenied,
    ChannelWriteDenied,
    NotPostAuthor,
    NotCommentAuthor,
    CannotDeletePost,
    CannotDeleteComment,
    CannotPin,
    HistoryReadOnly,
    PostDeleted,
    CommentDeleted,
    EmptyPost,
    /// A reply to a comment of another post, or to a reply.
    InvalidParent,
    /// A reply to a comment that doesn't exist.
    NoSuchParent,
    /// A reply to a row Clubroom wrote.
    ParentIsSystem,
    CannotEditSystem,
    UnknownReaction,
    InvalidCursor,
}

impl Refusal {
    #[must_use]
    pub fn problem(self) -> Problem {
        let (status, code, detail) = match self {
            Self::PostNotFound => (404, "POST_NOT_FOUND", "Post not found"),
            Self::CommentNotFound => (404, "COMMENT_NOT_FOUND", "Comment not found"),
            Self::ChannelNotFound => (404, "CHANNEL_NOT_FOUND", "Channel not found"),
            Self::ClubNotFound => (404, "CLUB_NOT_FOUND", "Club not found"),
            Self::NotAForum => (422, "WRONG_CHANNEL_TYPE", "This channel is a CHAT channel."),
            Self::ChannelReadDenied => (403, "CHANNEL_READ_DENIED", "You cannot read this channel."),
            Self::ChannelWriteDenied => (403, "CHANNEL_WRITE_DENIED", "You cannot write in this channel."),
            Self::NotPostAuthor => (403, "NOT_AUTHOR", "Only the author can edit this post."),
            Self::NotCommentAuthor => (403, "NOT_AUTHOR", "Only the author can edit this comment."),
            Self::CannotDeletePost => (403, "CANNOT_DELETE", "You cannot delete this post."),
            Self::CannotDeleteComment => (403, "CANNOT_DELETE", "You cannot delete this comment."),
            Self::CannotPin => (403, "CANNOT_PIN", "Only moderators can pin posts."),
            Self::HistoryReadOnly => (422, "HISTORY_READ_ONLY", "Posts from previous eras are read-only."),
            Self::PostDeleted => (422, "POST_DELETED", "This post was deleted."),
            Self::CommentDeleted => (422, "COMMENT_DELETED", "This comment was deleted."),
            Self::EmptyPost => (400, "EMPTY_POST", "A post needs text or at least one attachment."),
            Self::InvalidParent => (422, "INVALID_PARENT", "You can only reply to a top-level comment of this post."),
            Self::NoSuchParent => (422, "INVALID_PARENT", "The comment you reply to does not exist."),
            Self::ParentIsSystem => (422, "INVALID_PARENT", "You can't reply to a Clubroom row."),
            Self::CannotEditSystem => (422, "CANNOT_EDIT_SYSTEM", "This row is written by Clubroom."),
            Self::UnknownReaction => (400, "UNKNOWN_REACTION", "A reaction is one emoji."),
            Self::InvalidCursor => (400, "INVALID_CURSOR", "The pagination cursor is invalid."),
        };
        Problem::new(status, code, detail)
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
    /// 400 `UNKNOWN_REACTION` for a custom emoji the club doesn't have, naming it as Java does.
    NoSuchEmoji(String),
    /// 422 `MEDIA_NOT_ATTACHABLE`, with Java's words.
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

impl From<Error> for ApiProblem {
    fn from(e: Error) -> Self {
        match e {
            Error::Db(e) => e.into(),
            Error::Refused(r) => r.problem().into(),
            Error::NoSuchEmoji(token) => {
                Problem::new(400, "UNKNOWN_REACTION", format!("This club has no emoji called {token}.")).into()
            }
            Error::Media(words) => Problem::new(422, "MEDIA_NOT_ATTACHABLE", words).into(),
        }
    }
}

/// A channel's access, or Java's `CHANNEL_NOT_FOUND`.
///
/// # Errors
/// [`Refusal::ChannelNotFound`], or the database's.
pub async fn channel(conn: &mut PgConnection, id: Uuid, actor: Actor) -> Result<ChannelAccess, Error> {
    clubs::spaces::channel(conn, id, actor).await?.ok_or(Error::Refused(Refusal::ChannelNotFound))
}

/// Java's `requireType(FORUM)`.
///
/// # Errors
/// [`Refusal::NotAForum`].
pub fn forum(access: ChannelAccess) -> Result<ChannelAccess, Error> {
    if access.is(ChannelKind::Forum) { Ok(access) } else { Err(Refusal::NotAForum.into()) }
}

/// Java's `requireRead()`.
///
/// # Errors
/// [`Refusal::ChannelReadDenied`].
pub fn readable(access: ChannelAccess) -> Result<ChannelAccess, Error> {
    if access.can_read { Ok(access) } else { Err(Refusal::ChannelReadDenied.into()) }
}

/// Java's `requireWrite()`.
///
/// # Errors
/// [`Refusal::ChannelWriteDenied`].
pub fn writable(access: ChannelAccess) -> Result<ChannelAccess, Error> {
    if access.can_write { Ok(access) } else { Err(Refusal::ChannelWriteDenied.into()) }
}

/// What a viewer may do to a post or a comment (Java's `ForumActions`, E09-S04): edit as its author who can still write
/// here; delete as that author or a moderator; pin as a moderator. Nothing once deleted, or in an earlier era.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Can {
    pub edit: bool,
    pub delete: bool,
    pub moderate: bool,
}

impl Can {
    #[must_use]
    pub fn of(access: &ChannelAccess, era: i32, author: Uuid, viewer: Uuid, deleted: bool) -> Self {
        if deleted || !access.is_current_era(era) {
            return Self { edit: false, delete: false, moderate: false };
        }
        let author = author == viewer && access.can_write;
        Self { edit: author, delete: author || access.can_moderate, moderate: access.can_moderate }
    }
}

/// A forum excerpt (Java's `excerpt()`): the text up to 140 characters, else its first 139 and "…" (PT-12).
#[must_use]
pub fn excerpt(text: &str) -> String {
    // Characters (code points), as Java's offsetByCodePoints: never half an emoji
    if text.chars().count() <= 140 {
        text.to_owned()
    } else {
        format!("{}…", text.chars().take(139).collect::<String>())
    }
}

/// This area's routes for the `api` role: the forum area for tokens (Java's `ApiScopes`).
pub fn routes() -> ApiRoutes<AppState> {
    use Scope::{ForumRead, ForumWrite};
    ApiRoutes::new()
        .get("/api/channels/{channelId}/posts", ForumRead, list)
        .post("/api/channels/{channelId}/posts", ForumWrite, create)
        .get("/api/channels/{channelId}/posts/pinned", ForumRead, pinned)
        .put("/api/channels/{channelId}/posts/read", ForumWrite, mark_read)
        .get("/api/clubs/{clubId}/feed", ForumRead, feed)
        .get("/api/clubs/{clubId}/forum-unread", ForumRead, unread)
        .get("/api/posts/{postId}", ForumRead, get)
        .patch("/api/posts/{postId}", ForumWrite, edit)
        .delete("/api/posts/{postId}", ForumWrite, delete)
        .post("/api/posts/{postId}/pin", ForumWrite, pin)
        .delete("/api/posts/{postId}/pin", ForumWrite, unpin)
        .get("/api/posts/{postId}/comments", ForumRead, comments_of)
        .post("/api/posts/{postId}/comments", ForumWrite, comment)
        .patch("/api/comments/{commentId}", ForumWrite, edit_comment)
        .delete("/api/comments/{commentId}", ForumWrite, delete_comment)
        .get("/api/reactions", ForumRead, reaction_options)
        .put("/api/posts/{postId}/reactions/{code}", ForumWrite, react_to_post)
        .delete("/api/posts/{postId}/reactions/{code}", ForumWrite, unreact_to_post)
        .put("/api/comments/{commentId}/reactions/{code}", ForumWrite, react_to_comment)
        .delete("/api/comments/{commentId}/reactions/{code}", ForumWrite, unreact_to_comment)
        .merge(community::routes())
        .merge(team_pin::routes())
}

type Answer<T> = Result<Json<T>, ApiProblem>;

/// Spring's `int limit` with a default, clamped as Java's controllers clamp it.
fn limit(value: Option<&str>, default: i64, max: i64) -> Result<i64, ApiProblem> {
    let limit = match value.filter(|l| !l.is_empty()) {
        None => default,
        Some(l) => {
            i64::from(l.trim().parse::<i32>().map_err(|_| bad_parameter("Invalid value for parameter 'limit'."))?)
        }
    };
    Ok(limit.clamp(1, max))
}

/// Spring's `Integer era`: absent for every era.
fn era(value: Option<&str>) -> Result<Option<i32>, ApiProblem> {
    match value.filter(|e| !e.is_empty()) {
        None => Ok(None),
        Some(e) => e.trim().parse::<i32>().map(Some).map_err(|_| bad_parameter("Invalid value for parameter 'era'.")),
    }
}

fn cursor(value: Option<&str>, first: Cursor) -> Result<Cursor, Error> {
    match value {
        None => Ok(first),
        Some(c) => Cursor::decode(c).ok_or(Error::Refused(Refusal::InvalidCursor)),
    }
}

async fn list(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(channel): PathParam<Uuid>,
    Params(p): Params<http::PageParams>,
) -> Answer<http::Page<http::PostResponse>> {
    let (era, limit) = (era(p.era.as_deref())?, limit(p.limit.as_deref(), 20, 50)?);
    let after = cursor(p.cursor.as_deref(), Cursor::NEWEST)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(posts::list(&mut conn, &state, actor, channel, era, after, limit).await?))
}

async fn feed(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Params(p): Params<http::PageParams>,
) -> Answer<http::Page<http::PostResponse>> {
    let (era, limit) = (era(p.era.as_deref())?, limit(p.limit.as_deref(), 20, 50)?);
    let after = cursor(p.cursor.as_deref(), Cursor::NEWEST)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(posts::feed(&mut conn, &state, actor, club, era, after, limit).await?))
}

async fn pinned(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(channel): PathParam<Uuid>,
) -> Answer<Vec<http::PostResponse>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(posts::pinned(&mut conn, &state, actor, channel).await?))
}

async fn get(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Answer<http::PostResponse> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(posts::get(&mut conn, &state, actor, id).await?))
}

async fn create(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(channel): PathParam<Uuid>,
    Body(new): Body<Option<http::CreatePostRequest>>,
) -> Result<(StatusCode, Json<http::PostResponse>), ApiProblem> {
    let new = new.unwrap_or_default().validate()?;
    let mut tx = state.pool.begin().await?;
    let view = posts::create(&mut tx, &state, actor, channel, new, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view)))
}

async fn edit(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
    Body(change): Body<Option<http::UpdatePostRequest>>,
) -> Answer<http::PostResponse> {
    let change = change.unwrap_or_default().validate()?;
    let mut tx = state.pool.begin().await?;
    let view = posts::edit(&mut tx, &state, actor, id, change, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn delete(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    posts::delete(&mut tx, actor, id, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn pin(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    posts::pin(&mut tx, actor, id, true).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn unpin(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    posts::pin(&mut tx, actor, id, false).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn comments_of(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(post): PathParam<Uuid>,
    Params(p): Params<http::PageParams>,
) -> Answer<http::Page<http::CommentResponse>> {
    let limit = limit(p.limit.as_deref(), 50, 100)?;
    let after = cursor(p.cursor.as_deref(), Cursor::OLDEST)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(comments::list(&mut conn, actor, post, after, limit).await?))
}

async fn comment(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(post): PathParam<Uuid>,
    Body(new): Body<Option<http::CreateCommentRequest>>,
) -> Result<(StatusCode, Json<http::CommentResponse>), ApiProblem> {
    let (body, parent) = new.unwrap_or_default().validate()?;
    let mut tx = state.pool.begin().await?;
    let view = comments::add(&mut tx, actor, post, &body, parent, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view)))
}

async fn edit_comment(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
    Body(change): Body<Option<http::UpdateCommentRequest>>,
) -> Answer<http::CommentResponse> {
    let body = change.unwrap_or_default().validate()?;
    let mut tx = state.pool.begin().await?;
    let view = comments::edit(&mut tx, actor, id, &body, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn delete_comment(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    comments::delete(&mut tx, actor, id, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn reaction_options() -> Json<Vec<http::ReactionOption>> {
    Json(reactions::QUICK.iter().map(|(code, emoji)| http::ReactionOption { code, emoji }).collect())
}

async fn react(
    state: &AppState,
    actor: Actor,
    target: reactions::Target,
    id: Uuid,
    code: &str,
    add: bool,
) -> Answer<http::ReactionsResponse> {
    let mut tx = state.pool.begin().await?;
    let now = reactions::react(&mut tx, actor, target, id, code, add, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(now))
}

async fn react_to_post(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((id, code)): PathParam<(Uuid, String)>,
) -> Answer<http::ReactionsResponse> {
    react(&state, actor, reactions::Target::Post, id, &code, true).await
}

async fn unreact_to_post(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((id, code)): PathParam<(Uuid, String)>,
) -> Answer<http::ReactionsResponse> {
    react(&state, actor, reactions::Target::Post, id, &code, false).await
}

async fn react_to_comment(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((id, code)): PathParam<(Uuid, String)>,
) -> Answer<http::ReactionsResponse> {
    react(&state, actor, reactions::Target::Comment, id, &code, true).await
}

async fn unreact_to_comment(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((id, code)): PathParam<(Uuid, String)>,
) -> Answer<http::ReactionsResponse> {
    react(&state, actor, reactions::Target::Comment, id, &code, false).await
}

async fn mark_read(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(channel): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    reads::mark_read(&mut conn, actor, channel).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn unread(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
) -> Answer<Vec<http::ChannelUnread>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(reads::unread(&mut conn, actor, club).await?))
}
