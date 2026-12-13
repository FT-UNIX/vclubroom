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
}

pub(crate) async fn raise<T: Serialize>(conn: &mut PgConnection, kind: &str, event: &T) -> Result<(), sqlx::Error> {
    let payload = serde_json::to_value(event).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
    outbox::append(conn, Target::Java, kind, &payload).await?;
    Ok(())
}
