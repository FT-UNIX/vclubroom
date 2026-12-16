//! The forum's events for Java (ARCHITECTURE.md §8), while their listeners stay there: notifications, the activity
//! feed and the operations counters. Java's `ForumBridge` turns each row back into the Spring event they take, so the
//! payloads are those records' JSON. Discovery's club cards (Rust) get `forum.post_published` back through Java's
//! `DiscoveryBridge`, as before the move: one way in, until those listeners move too.

use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use platform::outbox::{self, Target};

/// Java's `PostPublished`.
pub const POST_PUBLISHED: &str = "forum.post_published";
/// Java's `CommentAdded`.
pub const COMMENT_ADDED: &str = "forum.comment_added";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostPublished {
    pub post_id: Uuid,
    pub channel_id: Uuid,
    pub space_id: Uuid,
    pub club_id: Uuid,
    pub author_id: Uuid,
    pub era: i32,
    pub title: Option<String>,
    pub excerpt: String,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

/// For a reply, `parentAuthorId` is the parent comment's author; notification tells them and the post's author.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentAdded {
    pub comment_id: Uuid,
    pub post_id: Uuid,
    pub parent_id: Option<Uuid>,
    pub club_id: Uuid,
    pub space_id: Uuid,
    pub author_id: Uuid,
    pub post_author_id: Uuid,
    pub parent_author_id: Option<Uuid>,
    pub excerpt: String,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
    /// #1617 (NT-T1): the notice names the post; none for a post without a title.
    pub post_title: Option<String>,
}

pub(crate) async fn raise<T: Serialize>(conn: &mut PgConnection, kind: &str, event: &T) -> Result<(), sqlx::Error> {
    let payload = serde_json::to_value(event).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
    outbox::append(conn, Target::Java, kind, &payload).await?;
    Ok(())
}

/// Java's `AccountDisabled` (#1215, MO-4), raised by its identity bridge.
pub const ACCOUNT_DISABLED: &str = "identity.account_disabled";

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountDisabled {
    pub user_id: Uuid,
    pub by: Uuid,
    #[serde(with = "platform::instant")]
    pub at: OffsetDateTime,
    #[serde(default, with = "platform::instant::option")]
    pub remove_posts_since: Option<OffsetDateTime>,
}

/// "Also remove their posts": their forum posts and comments since the chosen time are deleted by the admin who
/// disabled them, as a moderator's removal reads (no notice: the account is disabled). Idempotent.
pub async fn account_disabled(pool: &platform::db::PgPool, e: AccountDisabled) -> Result<(), sqlx::Error> {
    let Some(since) = e.remove_posts_since else { return Ok(()) };
    let mut tx = pool.begin().await?;
    let posts: Vec<(Uuid, Uuid)> = sqlx::query!(
        "UPDATE forum.posts SET status = 'DELETED', deleted_by = $2, deleted_at = $3, pinned = false, version = version + 1
         WHERE author_id = $1 AND created_at >= $4 AND status <> 'DELETED' RETURNING id, club_id",
        e.user_id,
        e.by,
        e.at,
        since
    )
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .map(|p| (p.id, p.club_id))
    .collect();
    let comments = sqlx::query_scalar!(
        "UPDATE forum.comments SET deleted_by = $2, deleted_at = $3
         WHERE author_id = $1 AND created_at >= $4 AND deleted_at IS NULL AND system_kind IS NULL RETURNING id",
        e.user_id,
        e.by,
        e.at,
        since
    )
    .fetch_all(&mut *tx)
    .await?;
    crate::echoes::posts_deleted(&mut tx, &posts).await?; // #1482
    crate::echoes::comments_deleted(&mut tx, &comments).await?;
    tx.commit().await
}
