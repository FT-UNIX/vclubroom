//! The JSON conversations answer and accept: Java's records, field for field (nulls written, as Java writes them).

use std::collections::BTreeMap;

use identity::UserSummary;
use media::View as MediaView;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

/// A conversation as one participant sees it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationView {
    pub id: Uuid,
    pub kind: &'static str,
    pub title: Option<String>,
    /// The others (never me), each once.
    pub people: Vec<UserSummary>,
    pub last_message: Option<MessageView>,
    /// Messages from others since my read position, at most [`crate::conversations::UNREAD_CAP`].
    pub unread: i32,
    pub last_read_message_id: Option<i64>,
    pub can_write: bool,
    #[serde(with = "platform::instant::option")]
    pub last_message_at: Option<OffsetDateTime>,
    pub created_by: Uuid,
    pub picture: Option<MediaView>,
    pub description: Option<String>,
    /// A group where I blocked someone (one way: mine).
    pub has_blocked_participant: bool,
    /// People invited back and not answered yet, oldest invitation first.
    pub invited: Vec<UserSummary>,
    /// Whom I may mention: the others, minus anyone blocked either way.
    pub mentionable: Vec<Uuid>,
}

/// A message as one reader sees it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    pub id: i64,
    pub conversation_id: Uuid,
    pub author: Option<UserSummary>,
    /// The stored text, mention tokens kept; null once deleted.
    pub body: Option<String>,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    #[serde(with = "platform::instant::option")]
    pub edited_at: Option<OffsetDateTime>,
    pub deleted: bool,
    pub system: bool,
    pub reply_to: Option<ReplyPreview>,
    /// Per emoji, how many reacted (people blocked either way with the reader not counted).
    pub reaction_counts: BTreeMap<String, i64>,
    pub my_reactions: Vec<String>,
    pub media: Vec<MediaView>,
    pub mentions: Vec<UserSummary>,
    pub client_nonce: Option<Uuid>,
    /// Written by someone the reader blocked.
    pub from_blocked: bool,
}

/// The message a reply quotes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyPreview {
    pub id: i64,
    pub author: Option<UserSummary>,
    /// Mentions as `@login`, cut at 140; null once deleted.
    pub body: Option<String>,
    pub deleted: bool,
    /// #1405: written before the viewer joined, so neither `author` nor `body` is shown.
    pub before_you_joined: bool,
}

/// An invitation back into a group I left.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupInviteView {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub title: Option<String>,
    pub invited_by: Option<UserSummary>,
    #[serde(with = "platform::instant")]
    pub invited_at: OffsetDateTime,
}

/// Who may message me besides friends.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessagingSettings {
    #[serde(default)]
    pub from_club_members: bool,
}

/// For a profile's Message button (#1351, PV-5): whether I may, and why not when it can be said.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MayMessage {
    pub allowed: bool,
    pub reason: Option<&'static str>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StartConversation {
    pub user_ids: Option<Vec<Option<Uuid>>>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AddPerson {
    pub user_id: Option<Uuid>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Rename {
    pub title: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Picture {
    pub media_id: Option<Uuid>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Describe {
    pub description: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewMessage {
    pub body: Option<String>,
    pub reply_to_id: Option<i64>,
    pub media_ids: Option<Vec<Uuid>>,
    pub client_nonce: Option<Uuid>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReadUpTo {
    pub last_seen_message_id: Option<i64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Before {
    pub before: Option<String>,
}
