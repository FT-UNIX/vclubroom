//! The wire: Java's `EmojiView`, `EmojiController.EmojiSet` and `EmojiService.NewEmoji`.

use identity::UserSummary;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

/// A custom emoji: its `:name:`, the image, and for animated ones a still first frame (poster) shown when motion is
/// reduced. `clubId` null: the Community's. `addedBy` and `addedAt` only for whoever manages the set.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmojiView {
    pub id: Uuid,
    pub club_id: Option<Uuid>,
    pub name: String,
    pub url: String,
    pub poster_url: Option<String>,
    pub animated: bool,
    pub added_by: Option<UserSummary>,
    #[serde(with = "platform::instant::option")]
    pub added_at: Option<OffsetDateTime>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmojiSet {
    pub emoji: Vec<EmojiView>,
    pub can_manage: bool,
    pub max: i64,
}

/// What a POST sends; anything missing is null, as Jackson leaves it (`animated`: false).
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewEmoji {
    pub name: Option<String>,
    pub media_id: Option<Uuid>,
    pub poster_id: Option<Uuid>,
    pub animated: Option<bool>,
}
