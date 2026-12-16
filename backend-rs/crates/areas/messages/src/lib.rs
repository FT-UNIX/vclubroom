//! Messages (ARCHITECTURE.md §1): conversations, direct and in small groups, moved from Java in E61-S09a; club chat and
//! community rooms join in S09b and S09c. Every route is a signed-in session's only, never a token's (Java's
//! `NOT_FOR_TOKENS`). Changes are pushed to each person after commit (`platform::realtime`), and notices go through
//! `notify::request` in the change's own transaction.

pub mod access;
pub mod chat;
pub mod conversations;
pub mod http;
pub mod invites;
pub mod lookups;
pub mod messages;
pub mod notices;
pub mod rules;
pub mod views;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use domain::problem::Problem;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, ExtraLimit, Me, Params, PathParam, bad_parameter};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::views::Files;

/// Why conversations said no: Java's codes, statuses and words, word for word.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    ConversationNotFound,
    NotAGroup,
    MessageNotAllowed,
    BodyInvalid,
    TitleInvalid,
    DescriptionInvalid,
    PeopleInvalid,
    GroupFull,
    InviteNotFound,
    JoinNotAllowed,
    NotCreator,
    ParticipantNotFound,
    MessageNotFound,
    NotYourMessage,
    CannotReact,
    ReactionInvalid,
    ReplyNotFound,
    TooManyAttachments,
    MentionNotInConversation,
}

impl Refusal {
    #[must_use]
    pub fn problem(self) -> Problem {
        let (status, code, detail) = match self {
            Self::ConversationNotFound => (404, "CONVERSATION_NOT_FOUND", "This conversation isn't available."),
            Self::NotAGroup => (400, "NOT_A_GROUP", "This is a conversation between two people."),
            Self::MessageNotAllowed => (403, "MESSAGE_NOT_ALLOWED", "You can't message this person."),
            Self::BodyInvalid => (400, "MESSAGE_BODY_INVALID", "Write a message of up to 4000 characters."),
            Self::TitleInvalid => (400, "CONVERSATION_TITLE_INVALID", "A name has at most 80 characters."),
            Self::DescriptionInvalid => {
                (400, "CONVERSATION_DESCRIPTION_INVALID", "A description has at most 200 characters.")
            }
            Self::PeopleInvalid => (400, "CONVERSATION_PEOPLE_INVALID", "Choose between 1 and 19 people to message."),
            Self::GroupFull => (409, "GROUP_FULL", "A group has at most 20 people."),
            Self::InviteNotFound => (404, "GROUP_INVITE_NOT_FOUND", "This invitation has been answered or withdrawn."),
            Self::JoinNotAllowed => (403, "GROUP_JOIN_NOT_ALLOWED", "You can't join this group."),
            Self::NotCreator => (403, "NOT_GROUP_CREATOR", "Only whoever started this group can remove people."),
            Self::ParticipantNotFound => (404, "PARTICIPANT_NOT_FOUND", "They're not in this conversation."),
            Self::MessageNotFound => (404, "MESSAGE_NOT_FOUND", "This message isn't available."),
            Self::NotYourMessage => (403, "NOT_YOUR_MESSAGE", "You can only change your own messages."),
            Self::CannotReact => (400, "CANNOT_REACT", "You can't react to this message."),
            Self::ReactionInvalid => (400, "REACTION_INVALID", "Pick one emoji."),
            Self::ReplyNotFound => {
                (400, "REPLY_NOT_FOUND", "The message you're replying to isn't in this conversation.")
            }
            Self::TooManyAttachments => (400, "TOO_MANY_ATTACHMENTS", "Up to 10 attachments per message."),
            Self::MentionNotInConversation => {
                (400, "MENTION_NOT_IN_CONVERSATION", "You can only mention people in this conversation.")
            }
        };
        Problem::new(status, code, detail)
    }
}

/// A refusal whose words name someone (Java's: "<name> can't be added to this group.", "<name> can't be invited…").
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Named {
    pub code: &'static str,
    pub status: u16,
    pub detail: String,
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
    /// Club chat's refusals (E61-S09b).
    Chat(chat::Refusal),
    Named(Named),
    Media(media::Error),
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

impl From<chat::Refusal> for Error {
    fn from(r: chat::Refusal) -> Self {
        Self::Chat(r)
    }
}

impl From<media::Error> for Error {
    fn from(e: media::Error) -> Self {
        Self::Media(e)
    }
}

impl From<Error> for ApiProblem {
    fn from(e: Error) -> Self {
        match e {
            Error::Db(e) | Error::Media(media::Error::Db(e)) => e.into(),
            Error::Refused(r) => r.problem().into(),
            Error::Chat(r) => r.problem().into(),
            Error::Named(n) => Problem::new(n.status, n.code, n.detail).into(),
            Error::Media(media::Error::NotAttachable(detail)) => {
                Problem::new(422, "MEDIA_NOT_ATTACHABLE", detail).into()
            }
        }
    }
}

/// This area's routes: a signed-in session's only, never a token's (Java's `NOT_FOR_TOKENS`).
pub fn routes() -> ApiRoutes<AppState> {
    let s = Access::SessionOnly;
    ApiRoutes::new()
        .get("/api/conversations", s, list)
        .post("/api/conversations", s, start)
        .get("/api/conversations/invites", s, my_invites)
        .post("/api/conversations/invites/{inviteId}/join", s, join)
        .post("/api/conversations/invites/{inviteId}/decline", s, decline)
        .get("/api/conversations/{conversationId}", s, get)
        .patch("/api/conversations/{conversationId}", s, rename)
        .put("/api/conversations/{conversationId}/picture", s, picture)
        .put("/api/conversations/{conversationId}/description", s, describe)
        .post("/api/conversations/{conversationId}/participants", s, add)
        .delete("/api/conversations/{conversationId}/participants/{userId}", s, remove)
        .get("/api/conversations/{conversationId}/messages", s, page)
        // Java's rate limit: sending takes from `chat-messages` too (burst 30, 600 an hour).
        .post("/api/conversations/{conversationId}/messages", s.limited(ExtraLimit::ChatMessages), send)
        .post("/api/conversations/{conversationId}/typing", s, typing)
        .put("/api/conversations/{conversationId}/read", s, read)
        .patch("/api/conversation-messages/{messageId}", s, edit)
        .delete("/api/conversation-messages/{messageId}", s, delete)
        .put("/api/conversation-messages/{messageId}/reactions/{emoji}", s, react)
        .delete("/api/conversation-messages/{messageId}/reactions/{emoji}", s, unreact)
        .get("/api/me/messaging", s, my_settings)
        .put("/api/me/messaging", s, save_settings)
        .get("/api/users/{userId}/can-message", s, can_message)
        .merge(chat_routes())
}

/// Club chat's routes (E61-S09b): the chat area for tokens (chat:read, chat:write), but typing, a session's only.
fn chat_routes() -> ApiRoutes<AppState> {
    use platform::http::Scope::{ChatRead, ChatWrite};
    ApiRoutes::new()
        .get("/api/channels/{channelId}/messages", ChatRead, chat_history)
        .post("/api/channels/{channelId}/messages", ChatWrite.limited(ExtraLimit::ChatMessages), chat_send)
        .put("/api/channels/{channelId}/messages/read", ChatWrite, chat_read)
        .post("/api/channels/{channelId}/typing", Access::SessionOnly, chat_typing)
        .get("/api/clubs/{clubId}/chat-unread", ChatRead, chat_unread)
        .get("/api/messages/{messageId}", ChatRead, chat_one)
        .patch("/api/messages/{messageId}", ChatWrite, chat_edit)
        .delete("/api/messages/{messageId}", ChatWrite, chat_delete)
        .put("/api/messages/{messageId}/reactions/{emoji}", ChatWrite, chat_react)
        .delete("/api/messages/{messageId}/reactions/{emoji}", ChatWrite, chat_unreact)
}

/// A query number as Spring reads it: absent or empty is none; anything else must parse.
fn number<T: std::str::FromStr>(name: &str, value: Option<&str>) -> Result<Option<T>, ApiProblem> {
    match value.filter(|v| !v.is_empty()) {
        None => Ok(None),
        Some(v) => v.parse().map(Some).map_err(|_| bad_parameter(format!("{name}: {v:?} is not a number."))),
    }
}

async fn chat_history(
    State(state): State<AppState>,
    actor: clubs::Actor,
    PathParam(channel): PathParam<Uuid>,
    Params(p): Params<chat::http::History>,
) -> Answer<chat::http::ChatPage> {
    let before = number::<i64>("before", p.before.as_deref())?;
    let era = number::<i32>("era", p.era.as_deref())?;
    let limit = number::<i64>("limit", p.limit.as_deref())?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(chat::messages::history(&mut conn, files(&state), actor, channel, before, era, limit, now()).await?))
}

async fn chat_send(
    State(state): State<AppState>,
    actor: clubs::Actor,
    PathParam(channel): PathParam<Uuid>,
    Body(body): Body<Option<chat::http::SendRequest>>,
) -> Result<(StatusCode, Json<chat::http::ChatMessageView>), ApiProblem> {
    let send = body.unwrap_or_default().validate()?;
    let mut tx = state.pool.begin().await?;
    let view = chat::messages::send(&mut tx, files(&state), actor, channel, send, now()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view)))
}

async fn chat_read(
    State(state): State<AppState>,
    actor: clubs::Actor,
    PathParam(channel): PathParam<Uuid>,
    Body(body): Body<Option<chat::http::ReadRequest>>,
) -> Result<StatusCode, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    chat::reads::mark(&mut conn, actor, channel, body.unwrap_or_default().last_seen_message_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn chat_typing(
    State(state): State<AppState>,
    actor: clubs::Actor,
    PathParam(channel): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    chat::messages::typing(&mut conn, &state.redis, actor, channel, now()).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn chat_unread(
    State(state): State<AppState>,
    actor: clubs::Actor,
    PathParam(club): PathParam<Uuid>,
) -> Answer<Vec<chat::http::ChannelUnread>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(chat::reads::unread(&mut conn, actor, club).await?))
}

async fn chat_edit(
    State(state): State<AppState>,
    actor: clubs::Actor,
    PathParam(id): PathParam<i64>,
    Body(body): Body<Option<chat::http::EditRequest>>,
) -> Answer<chat::http::ChatMessageView> {
    let text = body.unwrap_or_default().validate()?;
    let mut tx = state.pool.begin().await?;
    let view = chat::messages::edit(&mut tx, files(&state), actor, id, &text, now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

/// #1688: one message as I may see it, for a reaction push's refetch.
async fn chat_one(
    State(state): State<AppState>,
    actor: clubs::Actor,
    PathParam(id): PathParam<i64>,
) -> Answer<chat::http::ChatMessageView> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(chat::messages::one(&mut conn, files(&state), actor, id, now()).await?))
}

async fn chat_delete(
    State(state): State<AppState>,
    actor: clubs::Actor,
    PathParam(id): PathParam<i64>,
) -> Answer<chat::http::ChatMessageView> {
    let mut tx = state.pool.begin().await?;
    let view = chat::messages::delete(&mut tx, files(&state), actor, id, now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn chat_reaction(
    state: &AppState,
    actor: clubs::Actor,
    id: i64,
    emoji: &str,
    add: bool,
) -> Answer<chat::http::ChatMessageView> {
    let mut tx = state.pool.begin().await?;
    let view = chat::messages::react(&mut tx, files(state), actor, id, emoji, add, now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn chat_react(
    State(state): State<AppState>,
    actor: clubs::Actor,
    PathParam((id, emoji)): PathParam<(i64, String)>,
) -> Answer<chat::http::ChatMessageView> {
    chat_reaction(&state, actor, id, &emoji, true).await
}

async fn chat_unreact(
    State(state): State<AppState>,
    actor: clubs::Actor,
    PathParam((id, emoji)): PathParam<(i64, String)>,
) -> Answer<chat::http::ChatMessageView> {
    chat_reaction(&state, actor, id, &emoji, false).await
}

type Answer<T> = Result<Json<T>, ApiProblem>;

fn files(state: &AppState) -> Files<'_> {
    Files { public: &state.public_files, objects: state.objects.as_ref() }
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

async fn list(State(state): State<AppState>, Me(me): Me) -> Answer<Vec<http::ConversationView>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(conversations::list(&mut conn, files(&state), me.0, now()).await?))
}

async fn start(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<Option<http::StartConversation>>,
) -> Answer<http::ConversationView> {
    let body = body.unwrap_or_default();
    let mut tx = state.pool.begin().await?;
    let view = conversations::start(&mut tx, files(&state), me.0, body.user_ids, body.title.as_deref(), now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn get(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
) -> Answer<http::ConversationView> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(conversations::get(&mut conn, files(&state), me.0, id, now()).await?))
}

async fn rename(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
    Body(body): Body<Option<http::Rename>>,
) -> Answer<http::ConversationView> {
    let mut tx = state.pool.begin().await?;
    let title = body.unwrap_or_default().title;
    let view = conversations::rename(&mut tx, files(&state), me.0, id, title.as_deref(), now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn picture(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
    Body(body): Body<Option<http::Picture>>,
) -> Answer<http::ConversationView> {
    let mut tx = state.pool.begin().await?;
    let media = body.unwrap_or_default().media_id;
    let view = conversations::picture(&mut tx, files(&state), me.0, id, media, now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn describe(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
    Body(body): Body<Option<http::Describe>>,
) -> Answer<http::ConversationView> {
    let mut tx = state.pool.begin().await?;
    let text = body.unwrap_or_default().description;
    let view = conversations::describe(&mut tx, files(&state), me.0, id, text.as_deref(), now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn add(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
    Body(body): Body<Option<http::AddPerson>>,
) -> Answer<http::ConversationView> {
    let mut tx = state.pool.begin().await?;
    let person = body.unwrap_or_default().user_id;
    let view = conversations::add(&mut tx, files(&state), me.0, id, person, now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn remove(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam((id, person)): PathParam<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    conversations::remove(&mut tx, files(&state), me.0, id, person, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn my_invites(State(state): State<AppState>, Me(me): Me) -> Answer<Vec<http::GroupInviteView>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(invites::mine(&mut conn, me.0).await?))
}

async fn join(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(invite): PathParam<Uuid>,
) -> Answer<http::ConversationView> {
    let mut tx = state.pool.begin().await?;
    let view = invites::join(&mut tx, files(&state), me.0, invite, now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn decline(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(invite): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    invites::decline(&mut tx, me.0, invite, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn page(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
    Params(p): Params<http::Before>,
) -> Answer<Vec<http::MessageView>> {
    let before = match p.before.as_deref().filter(|b| !b.is_empty()) {
        Some(b) => Some(b.parse::<i64>().map_err(|_| bad_parameter(format!("before: {b:?} is not a number.")))?),
        None => None,
    };
    let mut conn = state.pool.acquire().await?;
    Ok(Json(messages::page(&mut conn, files(&state), me.0, id, before, now()).await?))
}

async fn send(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
    Body(body): Body<Option<http::NewMessage>>,
) -> Result<(StatusCode, Json<http::MessageView>), ApiProblem> {
    let mut tx = state.pool.begin().await?;
    let view = messages::send(&mut tx, files(&state), me.0, id, body.unwrap_or_default(), now()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view)))
}

async fn typing(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    messages::typing(&mut conn, &state.redis, me.0, id, now()).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn read(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
    Body(body): Body<Option<http::ReadUpTo>>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    messages::read(&mut tx, me.0, id, body.unwrap_or_default().last_seen_message_id, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn edit(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(message): PathParam<i64>,
    Body(body): Body<Option<http::NewMessage>>,
) -> Answer<http::MessageView> {
    let mut tx = state.pool.begin().await?;
    let text = body.unwrap_or_default().body;
    let view = messages::edit(&mut tx, files(&state), me.0, message, text.as_deref(), now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn delete(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(message): PathParam<i64>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    messages::delete(&mut tx, files(&state), me.0, message, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn reaction(state: &AppState, me: Uuid, message: i64, emoji: &str, add: bool) -> Answer<http::MessageView> {
    let mut tx = state.pool.begin().await?;
    let view = messages::react(&mut tx, files(state), me, message, emoji, add, now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn react(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam((message, emoji)): PathParam<(i64, String)>,
) -> Answer<http::MessageView> {
    reaction(&state, me.0, message, &emoji, true).await
}

async fn unreact(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam((message, emoji)): PathParam<(i64, String)>,
) -> Answer<http::MessageView> {
    reaction(&state, me.0, message, &emoji, false).await
}

async fn my_settings(State(state): State<AppState>, Me(me): Me) -> Answer<http::MessagingSettings> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(access::settings(&mut *conn, me.0).await?))
}

async fn save_settings(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<Option<http::MessagingSettings>>,
) -> Answer<http::MessagingSettings> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(access::save_settings(&mut *conn, me.0, body.unwrap_or_default()).await?))
}

async fn can_message(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(to): PathParam<Uuid>,
) -> Answer<http::MayMessage> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(access::may_message_why(&mut conn, me.0, to).await?))
}
