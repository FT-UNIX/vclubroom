//! Club chat (E61-S09b): a club's chat channels, as Java's `chat` module served them. Who may read or write a channel
//! is the space's (`clubs::spaces::channel`); a message carries the club's era, and earlier eras are read-only.
//! Changes go to everyone on the channel's topic as one shared copy; the asker's answer is their own (reactions from
//! people blocked either way left out). Typing goes to each open screen but the typist's and across no block (#1334).

pub mod http;
pub mod messages;
pub mod reads;
pub mod views;

use domain::problem::Problem;

/// Why chat said no: Java's codes, statuses and words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    ChannelNotFound,
    WrongChannelType,
    ReadDenied,
    WriteDenied,
    MessageNotFound,
    HistoryReadOnly,
    CannotEdit,
    CannotDelete,
    CannotReact,
    ReactionInvalid,
    EmptyMessage,
    EmptyEdit,
    ReplyNotFound,
    ClubNotFound,
}

impl Refusal {
    #[must_use]
    pub fn problem(self) -> Problem {
        let (status, code, detail) = match self {
            Self::ChannelNotFound => (404, "CHANNEL_NOT_FOUND", "This channel isn't available."),
            Self::WrongChannelType => (422, "WRONG_CHANNEL_TYPE", "This channel is a FORUM channel."),
            Self::ReadDenied => (403, "CHANNEL_READ_DENIED", "You cannot read this channel."),
            Self::WriteDenied => (403, "CHANNEL_WRITE_DENIED", "You cannot write in this channel."),
            Self::MessageNotFound => (404, "MESSAGE_NOT_FOUND", "This message isn't available."),
            Self::HistoryReadOnly => (422, "HISTORY_READ_ONLY", "Messages from previous eras are read-only."),
            Self::CannotEdit => (422, "CANNOT_EDIT", "You cannot edit this message."),
            Self::CannotDelete => (403, "CANNOT_DELETE", "You cannot delete this message."),
            Self::CannotReact => (400, "CANNOT_REACT", "You can't react to this message."),
            Self::ReactionInvalid => (400, "REACTION_INVALID", "Pick one emoji."),
            Self::EmptyMessage => (400, "EMPTY_MESSAGE", "A message needs text or an attachment."),
            Self::EmptyEdit => (400, "EMPTY_MESSAGE", "A message needs text."),
            Self::ReplyNotFound => (400, "REPLY_NOT_FOUND", "The message you're replying to isn't in this channel."),
            Self::ClubNotFound => (404, "CLUB_NOT_FOUND", "This club isn't available."),
        };
        Problem::new(status, code, detail)
    }
}

/// The channel's topic, where everyone reading it hears its changes.
#[must_use]
pub fn topic(channel: uuid::Uuid) -> String {
    format!("/topic/channels/{channel}/messages")
}

/// Each person's queue for chat's per-reader pushes (typing).
pub const QUEUE: &str = "/queue/chat";
/// Messages per page by default, and at most.
pub const PAGE: i64 = 50;
pub const MAX_PAGE: i64 = 100;
/// A message's longest text, and most files.
pub const MAX_BODY: usize = 4000;
pub const MAX_ATTACHMENTS: usize = 10;
/// Unread counts stop here.
pub const UNREAD_CAP: i64 = 100;
