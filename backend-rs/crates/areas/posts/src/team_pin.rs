//! The Clubroom team's pin (#1669, U-197 A, CG-10): an admin pins one Community post to the top of Everything and of
//! its own topic for 7 days, marked "From the Clubroom team". One at a time: pinning another replaces it. It unpins
//! itself (readers ignore an expired pin), and ends with its post (TP-3: deleted or removed, by either backend; a
//! database trigger). No notification; the audit log has each pin and unpin.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use clubs::Actor;
use domain::problem::Problem;
use identity::UserSummary;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, PathParam};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

/// How long a pin lasts.
pub const LASTS: Duration = Duration::days(7);

/// Why a post can't be pinned. The second's words are to be confirmed by the design lead.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// 404, as the Community answers for a post that's gone.
    NotFound,
    /// 400: a reply or a repost; only a post of its own stands at the top.
    PostsOnly,
    /// 400: putting a pin back (undo) later than it ever ran, or after it would have run out.
    CannotRestore,
    /// 400 (#1764): the team's pin is a Clubroom admin's post (any admin's: they all speak for the team).
    AdminPostsOnly,
}

impl Refusal {
    #[must_use]
    pub fn problem(self) -> Problem {
        match self {
            Self::NotFound => Problem::new(404, "COMMUNITY_POST_NOT_FOUND", "This post isn't available."),
            Self::PostsOnly => Problem::new(
                400,
                "COMMUNITY_TEAM_PIN_POSTS_ONLY",
                "Only a post can be pinned, not a reply or a repost.",
            ),
            Self::CannotRestore => Problem::new(
                400,
                "COMMUNITY_TEAM_PIN_CANNOT_RESTORE",
                "That pin has ended, so it can't be put back. Pin the post again for a new 7 days.",
            ),
            Self::AdminPostsOnly => Problem::new(
                400,
                "COMMUNITY_TEAM_PIN_ADMIN_POSTS_ONLY",
                "Only a Clubroom admin's post can be pinned for the team.",
            ),
        }
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl From<Error> for ApiProblem {
    fn from(e: Error) -> Self {
        match e {
            Error::Db(e) => e.into(),
            Error::Refused(r) => r.problem().into(),
        }
    }
}

/// The pinned post, and until when.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub post_id: Uuid,
    #[serde(with = "platform::instant")]
    pub pinned_until: OffsetDateTime,
}

/// A pin, and the one it replaced (for the 10 s undo: put that one back with its own `pinnedUntil`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pinned {
    #[serde(flatten)]
    pub pin: Pin,
    pub replaced: Option<Pin>,
}

/// The pin now, if one hasn't run out and its post is still there (TP-3: never a deleted or removed post, should the
/// trigger ever miss one). The feed puts its post first (Everything and its topic).
///
/// # Errors
/// The database's.
pub async fn current(conn: &mut PgConnection, now: OffsetDateTime) -> Result<Option<Pin>, sqlx::Error> {
    sqlx::query_as!(
        Pin,
        "SELECT t.post_id, t.expires_at AS pinned_until FROM community.team_pin t
         JOIN community.posts p ON p.id = t.post_id AND p.deleted_at IS NULL AND p.hidden_at IS NULL
         WHERE t.expires_at > $1",
        now
    )
    .fetch_optional(conn)
    .await
}

/// The pin as the replace confirm names it (TP-4: Community posts have no title): who wrote the post and how it
/// starts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    #[serde(flatten)]
    pub pin: Pin,
    /// None only for an account that's gone from the users table.
    pub author: Option<UserSummary>,
    /// [`excerpt`] of its text; None for a post that's only pictures.
    pub excerpt: Option<String>,
}

/// [`current`], with its post's author and excerpt.
///
/// # Errors
/// The database's.
pub async fn shown(conn: &mut PgConnection, now: OffsetDateTime) -> Result<Option<Shown>, sqlx::Error> {
    let Some(pin) = current(conn, now).await? else { return Ok(None) };
    let post = sqlx::query!("SELECT author_id, body FROM community.posts WHERE id = $1", pin.post_id)
        .fetch_one(&mut *conn)
        .await?;
    let author = identity::summaries(&mut *conn, &[post.author_id]).await?.remove(&post.author_id);
    Ok(Some(Shown { pin, author, excerpt: excerpt(&post.body) }))
}

/// TP-4: the text's first 40 characters, cut back to the last whole word, then "…"; the text itself when it's 40 or
/// fewer; None when there's none (a post of pictures only). One word longer than 40 is cut at 40.
#[must_use]
pub fn excerpt(body: &str) -> Option<String> {
    const MAX: usize = 40;
    let text = body.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return None;
    }
    if text.chars().count() <= MAX {
        return Some(text);
    }
    let head: String = text.chars().take(MAX).collect();
    let next_is_space = text.chars().nth(MAX) == Some(' ');
    let cut = match head.rfind(' ') {
        Some(at) if !next_is_space => head[..at].to_owned(),
        _ => head,
    };
    Some(format!("{}…", cut.trim_end()))
}

/// Pins a post for [`LASTS`] from now, replacing any other pin (pinning the same post again restarts its 7 days).
/// `restore` (the 10 s undo): put a pin back until then instead; never later than a pin of that post ran until
/// (the audit log keeps each one), and only while that time is still ahead.
///
/// # Errors
/// [`Refusal::NotFound`] for a post that's deleted or removed; [`Refusal::PostsOnly`] for a reply or a repost;
/// [`Refusal::AdminPostsOnly`] for a post by someone who isn't an admin (a new pin; an Undo may put it back);
/// [`Refusal::CannotRestore`]; the database's.
pub async fn pin(
    conn: &mut PgConnection,
    actor: Actor,
    post: Uuid,
    restore: Option<OffsetDateTime>,
    now: OffsetDateTime,
) -> Result<Pinned, Error> {
    let now = crate::posts::micros(now); // as stored, so the answer is what the feed shows
    let found = sqlx::query!(
        r#"SELECT root_id IS NOT NULL OR repost_of IS NOT NULL AS "not_a_post!",
                  EXISTS (SELECT 1 FROM identity.users u WHERE u.id = author_id AND u.platform_role = 'ADMIN')
                      AS "by_admin!"
           FROM community.posts
           WHERE id = $1 AND deleted_at IS NULL AND hidden_at IS NULL FOR UPDATE"#,
        post
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Error::Refused(Refusal::NotFound))?;
    if found.not_a_post {
        return Err(Error::Refused(Refusal::PostsOnly));
    }
    if restore.is_none() && !found.by_admin {
        // #1764: a new pin is an admin's post (the author is one now); the Undo puts back whatever was pinned (a pin
        // from before the rule too), bounded by when it ran out
        return Err(Error::Refused(Refusal::AdminPostsOnly));
    }
    let until = match restore.map(crate::posts::micros) {
        None => now + LASTS,
        Some(until) => {
            let ran_until = sqlx::query_scalar!(
                "SELECT max((details->>'until')::timestamptz) FROM audit.entries
                 WHERE action = 'COMMUNITY_POST_TEAM_PINNED' AND target_type = 'COMMUNITY_POST' AND target_id = $1",
                post.to_string()
            )
            .fetch_one(&mut *conn)
            .await?;
            if until <= now || ran_until.is_none_or(|ran| until > ran) {
                return Err(Error::Refused(Refusal::CannotRestore));
            }
            until
        }
    };
    let replaced = current(conn, now).await?.filter(|p| p.post_id != post);
    sqlx::query!(
        "INSERT INTO community.team_pin (singleton, post_id, pinned_by, pinned_at, expires_at)
         VALUES (true, $1, $2, $3, $4)
         ON CONFLICT (singleton) DO UPDATE SET post_id = $1, pinned_by = $2, pinned_at = $3, expires_at = $4",
        post,
        actor.user,
        now,
        until
    )
    .execute(&mut *conn)
    .await?;
    let entry = admin::audit::Entry {
        actor: actor.user,
        action: "COMMUNITY_POST_TEAM_PINNED",
        target_type: "COMMUNITY_POST",
        target_id: post.to_string(),
        label: None,
        details: serde_json::json!({
            "until": platform::instant::format(until),
            "replaced": replaced.map(|p| p.post_id.to_string()),
            "restored": restore.is_some(),
        }),
    };
    admin::audit::record(conn, entry, now).await?;
    Ok(Pinned { pin: Pin { post_id: post, pinned_until: until }, replaced })
}

/// Unpins the post if it's the pinned one (and its pin hasn't run out); nothing otherwise. Whether it was.
///
/// # Errors
/// The database's.
pub async fn unpin(
    conn: &mut PgConnection,
    actor: Actor,
    post: Uuid,
    now: OffsetDateTime,
) -> Result<bool, sqlx::Error> {
    let removed = sqlx::query!("DELETE FROM community.team_pin WHERE post_id = $1 AND expires_at > $2", post, now)
        .execute(&mut *conn)
        .await?
        .rows_affected()
        > 0;
    if removed {
        let entry = admin::audit::Entry {
            actor: actor.user,
            action: "COMMUNITY_POST_TEAM_UNPINNED",
            target_type: "COMMUNITY_POST",
            target_id: post.to_string(),
            label: None,
            details: serde_json::json!({}),
        };
        admin::audit::record(conn, entry, now).await?;
    }
    Ok(removed)
}

/// Admins only, at the edge, as every `/api/admin/**` route.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .get("/api/admin/community/team-pin", Access::Admin, get_pin)
        .put("/api/admin/community/posts/{postId}/team-pin", Access::Admin, put_pin)
        .delete("/api/admin/community/posts/{postId}/team-pin", Access::Admin, delete_pin)
}

/// The pin now, or null: what the replace confirm names.
async fn get_pin(State(state): State<AppState>) -> Result<Json<Option<Shown>>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(shown(&mut conn, OffsetDateTime::now_utc()).await?))
}

#[cfg(test)]
mod tests {
    use super::excerpt;

    #[test]
    fn an_excerpt_is_40_characters_cut_at_a_word() {
        assert_eq!(excerpt("  "), None, "pictures only");
        assert_eq!(excerpt("Hello  there\nfriends").as_deref(), Some("Hello there friends"));
        assert_eq!(excerpt(&"a".repeat(40)).as_deref(), Some("a".repeat(40).as_str()));
        let long = "Welcome to the new Community, everyone here is welcome";
        assert_eq!(excerpt(long).as_deref(), Some("Welcome to the new Community, everyone…"));
        assert_eq!(
            excerpt(&format!("{} more", "b".repeat(40))).as_deref(),
            Some(format!("{}…", "b".repeat(40)).as_str())
        );
        assert_eq!(excerpt(&"c".repeat(45)).as_deref(), Some(format!("{}…", "c".repeat(40)).as_str()), "one long word");
        assert_eq!(excerpt(&"🤖 ".repeat(30)).map(|e| e.chars().count()), Some(40), "never half an emoji");
    }
}

/// `{}` pins for 7 days; `{"until": …}` puts a pin back (undo).
#[derive(Debug, Default, Deserialize)]
struct PinRequest {
    #[serde(default, with = "platform::instant::option")]
    until: Option<OffsetDateTime>,
}

async fn put_pin(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(post): PathParam<Uuid>,
    Body(request): Body<Option<PinRequest>>,
) -> Result<Json<Pinned>, ApiProblem> {
    let restore = request.unwrap_or_default().until;
    let mut tx = state.pool.begin().await?;
    let pinned = pin(&mut tx, actor, post, restore, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(Json(pinned))
}

async fn delete_pin(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(post): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    unpin(&mut tx, actor, post, OffsetDateTime::now_utc()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
