//! The forum's wire types (ARCHITECTURE.md §9): Java's records field for field, and its bean validation in its words.

use std::collections::{BTreeMap, BTreeSet};

use domain::problem::{FieldError, Problem};
use domain::text::{java_len, java_strip};
use identity::UserSummary;
use platform::http::ApiProblem;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

/// Java's `CursorPage`: a page and where the next one starts, null on the last.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct PageParams {
    pub era: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<String>,
}

/// A post (Java's `PostResponse`). A deleted one keeps its place with no text and no attachments (BR-16).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)] // Java's record, field for field
pub struct PostResponse {
    pub id: Uuid,
    pub channel_id: Uuid,
    pub club_id: Uuid,
    pub era: i32,
    pub author: Option<UserSummary>,
    pub title: Option<String>,
    pub body: Option<String>,
    pub media: Vec<media::View>,
    pub pinned: bool,
    pub comment_count: i32,
    pub reaction_counts: BTreeMap<String, i64>,
    pub my_reactions: BTreeSet<String>,
    pub deleted: bool,
    pub deleted_by_moderator: bool,
    pub read_only: bool,
    pub can_edit: bool,
    pub can_delete: bool,
    pub can_pin: bool,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    #[serde(with = "platform::instant::option")]
    pub edited_at: Option<OffsetDateTime>,
}

/// A comment or a reply (Java's `CommentResponse`); `systemKind` marks a row Clubroom wrote (E36-S03).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)] // Java's record, field for field
pub struct CommentResponse {
    pub id: Uuid,
    pub post_id: Uuid,
    pub parent_id: Option<Uuid>,
    pub author: Option<UserSummary>,
    pub body: Option<String>,
    pub reaction_counts: BTreeMap<String, i64>,
    pub my_reactions: BTreeSet<String>,
    pub deleted: bool,
    pub deleted_by_moderator: bool,
    pub can_edit: bool,
    pub can_delete: bool,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    #[serde(with = "platform::instant::option")]
    pub edited_at: Option<OffsetDateTime>,
    pub system_kind: Option<String>,
}

/// A target's reactions after a change (Java's `ReactionsResponse`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ReactionsResponse {
    pub counts: BTreeMap<String, i64>,
    pub mine: BTreeSet<String>,
}

/// One of the quick reactions (Java's `ReactionOption`).
#[derive(Debug, Clone, Serialize)]
pub struct ReactionOption {
    pub code: &'static str,
    pub emoji: &'static str,
}

/// A forum channel's unread posts (Java's `ForumChannelUnread`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelUnread {
    pub channel_id: Uuid,
    pub unread: i32,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePostRequest {
    pub title: Option<String>,
    pub body: Option<String>,
    pub media_ids: Option<Vec<Uuid>>,
}

/// A post to publish, checked as Java's bean validation checks it; the emptiness rule is the domain's.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewPost {
    pub title: Option<String>,
    pub body: Option<String>,
    pub media: Vec<Uuid>,
}

#[derive(Debug, Default, Deserialize)]
pub struct UpdatePostRequest {
    pub title: Option<String>,
    pub body: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PostChange {
    pub title: Option<String>,
    pub body: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCommentRequest {
    pub body: Option<String>,
    pub parent_id: Option<Uuid>,
}

#[derive(Debug, Default, Deserialize)]
pub struct UpdateCommentRequest {
    pub body: Option<String>,
}

struct Check(Vec<FieldError>);

impl Check {
    fn fail(&mut self, field: &str, message: impl Into<String>) {
        self.0.push(FieldError { field: field.to_owned(), message: message.into() });
    }

    fn not_blank(&mut self, field: &str, value: Option<&str>) {
        if value.is_none_or(|v| java_strip(v).is_empty()) {
            self.fail(field, "must not be blank");
        }
    }

    fn size(&mut self, field: &str, value: Option<&str>, max: usize) {
        if value.is_some_and(|v| java_len(v) > max) {
            self.fail(field, format!("size must be between 0 and {max}"));
        }
    }

    fn done(self) -> Result<(), ApiProblem> {
        if self.0.is_empty() { Ok(()) } else { Err(Problem::validation_failed(self.0).into()) }
    }
}

impl CreatePostRequest {
    /// # Errors
    /// 400 `VALIDATION_FAILED`: a title over 140, a text over 20,000 or more than 10 attachments.
    pub fn validate(self) -> Result<NewPost, ApiProblem> {
        let mut check = Check(Vec::new());
        check.size("title", self.title.as_deref(), 140);
        check.size("body", self.body.as_deref(), 20_000);
        if self.media_ids.as_ref().is_some_and(|m| m.len() > 10) {
            check.fail("mediaIds", "size must be between 0 and 10");
        }
        check.done()?;
        Ok(NewPost { title: self.title, body: self.body, media: self.media_ids.unwrap_or_default() })
    }
}

impl UpdatePostRequest {
    /// # Errors
    /// 400 `VALIDATION_FAILED`: a title over 140 or a text over 20,000.
    pub fn validate(self) -> Result<PostChange, ApiProblem> {
        let mut check = Check(Vec::new());
        check.size("title", self.title.as_deref(), 140);
        check.size("body", self.body.as_deref(), 20_000);
        check.done()?;
        Ok(PostChange { title: self.title, body: self.body })
    }
}

/// A comment's text: not blank, at most 5,000.
fn comment_body(body: Option<String>) -> Result<String, ApiProblem> {
    let mut check = Check(Vec::new());
    check.not_blank("body", body.as_deref());
    check.size("body", body.as_deref(), 5000);
    check.done()?;
    Ok(body.unwrap_or_default())
}

impl CreateCommentRequest {
    /// # Errors
    /// 400 `VALIDATION_FAILED`: a blank text or one over 5,000.
    pub fn validate(self) -> Result<(String, Option<Uuid>), ApiProblem> {
        Ok((comment_body(self.body)?, self.parent_id))
    }
}

impl UpdateCommentRequest {
    /// # Errors
    /// 400 `VALIDATION_FAILED`: a blank text or one over 5,000.
    pub fn validate(self) -> Result<String, ApiProblem> {
        comment_body(self.body)
    }
}
