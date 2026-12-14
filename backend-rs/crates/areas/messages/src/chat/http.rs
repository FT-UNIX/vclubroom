//! Club chat's JSON: Java's records, field for field.

use std::collections::BTreeMap;

use domain::problem::{FieldError, Problem};
use domain::text::java_len;
use identity::UserSummary;
use media::View as MediaView;
use platform::http::ApiProblem;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

/// A chat message as one reader sees it (or, pushed, as everyone does: `my_reactions` empty).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessageView {
    pub id: i64,
    pub channel_id: Uuid,
    pub era: i32,
    pub author: Option<UserSummary>,
    /// The stored (stripped) text; null once deleted; empty for a message of files only.
    pub body: Option<String>,
    pub media: Vec<MediaView>,
    pub client_nonce: Uuid,
    pub deleted: bool,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    #[serde(with = "platform::instant::option")]
    pub edited_at: Option<OffsetDateTime>,
    /// `GOAL_FINISHED` for a system line.
    pub system_kind: Option<String>,
    pub reply_to: Option<ReplyPreview>,
    pub reaction_counts: BTreeMap<String, i64>,
    pub my_reactions: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyPreview {
    pub id: i64,
    pub author: Option<UserSummary>,
    pub body: Option<String>,
    pub deleted: bool,
}

/// A page of history, oldest first; `next_before` pages further back, null at the start.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPage {
    pub items: Vec<ChatMessageView>,
    pub next_before: Option<i64>,
}

/// One readable chat channel's unread count.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelUnread {
    pub channel_id: Uuid,
    pub unread: i32,
    pub last_read_message_id: Option<i64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct History {
    pub before: Option<String>,
    pub era: Option<String>,
    pub limit: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SendRequest {
    pub body: Option<String>,
    pub media_ids: Option<Vec<Uuid>>,
    pub client_nonce: Option<Uuid>,
    pub reply_to_id: Option<i64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EditRequest {
    pub body: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReadRequest {
    pub last_seen_message_id: Option<i64>,
}

/// A send, checked as Java's bean validation checks it.
pub struct Send {
    pub body: Option<String>,
    pub media_ids: Vec<Uuid>,
    pub client_nonce: Uuid,
    pub reply_to_id: Option<i64>,
}

fn size(errors: &mut Vec<FieldError>, field: &str, value: Option<&str>, max: usize) {
    if value.is_some_and(|v| java_len(v) > max) {
        errors.push(FieldError { field: field.to_owned(), message: format!("size must be between 0 and {max}") });
    }
}

impl SendRequest {
    /// # Errors
    /// 400 `VALIDATION_FAILED`: a body over 4000, more than 10 files, no `clientNonce`.
    pub fn validate(self) -> Result<Send, ApiProblem> {
        let mut errors = Vec::new();
        size(&mut errors, "body", self.body.as_deref(), super::MAX_BODY);
        if self.media_ids.as_ref().is_some_and(|m| m.len() > super::MAX_ATTACHMENTS) {
            errors.push(FieldError { field: "mediaIds".into(), message: "size must be between 0 and 10".into() });
        }
        if self.client_nonce.is_none() {
            errors.push(FieldError { field: "clientNonce".into(), message: "must not be null".into() });
        }
        match self.client_nonce {
            Some(client_nonce) if errors.is_empty() => Ok(Send {
                body: self.body,
                media_ids: self.media_ids.unwrap_or_default(),
                client_nonce,
                reply_to_id: self.reply_to_id,
            }),
            _ => Err(Problem::validation_failed(errors).into()),
        }
    }
}

impl EditRequest {
    /// `@NotBlank` (Java's `isBlank`: only characters up to U+0020 are blank, so a body of other spaces passes here
    /// and is refused as empty after stripping) and `@Size(max = 4000)`.
    ///
    /// # Errors
    /// 400 `VALIDATION_FAILED`.
    pub fn validate(self) -> Result<String, ApiProblem> {
        let mut errors = Vec::new();
        if self.body.as_deref().is_none_or(|b| b.chars().all(|c| c <= '\u{20}')) {
            errors.push(FieldError { field: "body".into(), message: "must not be blank".into() });
        }
        size(&mut errors, "body", self.body.as_deref(), super::MAX_BODY);
        if errors.is_empty() {
            Ok(self.body.unwrap_or_default())
        } else {
            Err(Problem::validation_failed(errors).into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sends_and_edits_are_validated_as_java_validates_them() {
        let missing = SendRequest { body: Some("hi".into()), ..SendRequest::default() }.validate().err().unwrap();
        assert_eq!(missing.0.errors[0].field, "clientNonce");
        let long =
            SendRequest { body: Some("x".repeat(4001)), client_nonce: Some(Uuid::nil()), ..SendRequest::default() };
        assert_eq!(long.validate().err().unwrap().0.errors[0].message, "size must be between 0 and 4000");
        assert!(EditRequest { body: Some(" \t".into()) }.validate().is_err());
        assert_eq!(EditRequest { body: Some("\u{2003}".into()) }.validate().unwrap(), "\u{2003}", "not blank to Java");
    }
}
