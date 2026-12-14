//! Conversations: starting one, the list, a group's name, picture and description, and its people (adding, inviting
//! back, leaving, removing). A group's changes are written into it as system lines, pushed like messages.

use platform::realtime::{self, Push};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::http::ConversationView;
use crate::views::{self, Files};
use crate::{Error, Named, Refusal, access, rules};

/// Where each person's conversation events go (`/user/queue/conversations`).
pub const QUEUE: &str = "/queue/conversations";
/// A group's most people, me included.
pub const MAX_PEOPLE: usize = 20;
/// The list's length.
pub const LIST: i64 = 200;
/// Two invitations back declined within this long pause the next ones.
pub const INVITE_PAUSE: time::Duration = time::Duration::days(30);
pub const DECLINES_BEFORE_PAUSE: i64 = 2;

/// A conversation as stored.
pub(crate) struct Conversation {
    pub id: Uuid,
    pub kind: String,
    pub title: Option<String>,
    pub created_by: Uuid,
}

impl Conversation {
    pub fn is_group(&self) -> bool {
        self.kind == "GROUP"
    }
}

/// The conversation, if `me` is in it (and hasn't left).
pub(crate) async fn mine(conn: &mut PgConnection, me: Uuid, id: Uuid) -> Result<Conversation, Error> {
    sqlx::query_as!(
        Conversation,
        "SELECT c.id, c.kind, c.title, c.created_by FROM conversation.conversations c
         JOIN conversation.participants p ON p.conversation_id = c.id AND p.user_id = $1 AND p.left_at IS NULL
         WHERE c.id = $2",
        me,
        id
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| Refusal::ConversationNotFound.into())
}

/// The group, if `me` is in it.
async fn my_group(conn: &mut PgConnection, me: Uuid, id: Uuid) -> Result<Conversation, Error> {
    let c = mine(conn, me, id).await?;
    if !c.is_group() {
        return Err(Refusal::NotAGroup.into());
    }
    Ok(c)
}

/// The others still in it.
pub(crate) async fn others(conn: &mut PgConnection, me: Uuid, id: Uuid) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT user_id FROM conversation.participants
         WHERE conversation_id = $1 AND left_at IS NULL AND user_id <> $2 ORDER BY joined_at, user_id",
        id,
        me
    )
    .fetch_all(&mut *conn)
    .await
}

/// A name as Java says it: the display name, else the handle, else "Someone".
pub async fn name(conn: &mut PgConnection, person: Uuid) -> Result<String, sqlx::Error> {
    let found = identity::summaries(&mut *conn, &[person]).await?;
    Ok(found.get(&person).map_or_else(|| "Someone".to_owned(), display))
}

pub(crate) fn display(p: &identity::UserSummary) -> String {
    if domain::text::java_strip(&p.display_name).is_empty() { p.login.clone() } else { p.display_name.clone() }
}

/// `conversation.updated` to each of `people`, after commit.
pub(crate) async fn updated(conn: &mut PgConnection, people: &[Uuid], id: Uuid) -> Result<(), sqlx::Error> {
    for person in people {
        let push = Push::to_user(*person, QUEUE, "conversation.updated", json!({ "conversationId": id }));
        realtime::queue(&mut *conn, &push).await?;
    }
    Ok(())
}

/// One conversation as `me` sees it.
pub(crate) async fn view(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    id: Uuid,
    now: OffsetDateTime,
) -> Result<ConversationView, Error> {
    views::conversations(conn, files, me, &[id], now).await?.pop().ok_or_else(|| Refusal::ConversationNotFound.into())
}

/// My conversations, the most recently active first.
pub async fn list(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    now: OffsetDateTime,
) -> Result<Vec<ConversationView>, Error> {
    let ids = sqlx::query_scalar!(
        "SELECT c.id FROM conversation.conversations c
         JOIN conversation.participants p ON p.conversation_id = c.id AND p.user_id = $1 AND p.left_at IS NULL
         ORDER BY coalesce(c.last_message_at, c.created_at) DESC LIMIT $2",
        me,
        LIST
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(views::conversations(conn, files, me, &ids, now).await?)
}

/// One of my conversations.
pub async fn get(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    id: Uuid,
    now: OffsetDateTime,
) -> Result<ConversationView, Error> {
    mine(conn, me, id).await?;
    view(conn, files, me, id, now).await
}

/// Someone who can't be added: "<name> can't be added to this group." (`GROUP_ADD_NOT_ALLOWED`).
async fn cant_add(conn: &mut PgConnection, person: Uuid) -> Result<Error, sqlx::Error> {
    Ok(Error::Named(Named {
        code: "GROUP_ADD_NOT_ALLOWED",
        status: 403,
        detail: format!("{} can't be added to this group.", name(conn, person).await?),
    }))
}

/// Start a conversation: with one person, the one between us (made if needed); with several, a new group.
pub async fn start(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    user_ids: Option<Vec<Option<Uuid>>>,
    title: Option<&str>,
    now: OffsetDateTime,
) -> Result<ConversationView, Error> {
    let mut people: Vec<Uuid> = Vec::new();
    for id in user_ids.unwrap_or_default().into_iter().flatten() {
        if id != me && !people.contains(&id) {
            people.push(id);
        }
    }
    if people.is_empty() || people.len() > MAX_PEOPLE - 1 {
        return Err(Refusal::PeopleInvalid.into());
    }
    let allowed = access::allowed(&mut *conn, me, &people).await?;
    if people.iter().any(|p| !allowed.contains(p)) {
        return Err(Refusal::MessageNotAllowed.into());
    }
    let id = if people.len() > 1 {
        if let Some((a, _)) = access::blocked_pairs(&mut *conn, &people).await?.first() {
            return Err(cant_add(conn, *a).await?);
        }
        let title = rules::title(title)?;
        let id = Uuid::new_v4();
        sqlx::query!(
            "INSERT INTO conversation.conversations (id, kind, title, created_by, created_at) VALUES ($1, 'GROUP', $2, $3, $4)",
            id,
            title,
            me,
            now
        )
        .execute(&mut *conn)
        .await?;
        people.push(me);
        sqlx::query!(
            "INSERT INTO conversation.participants (conversation_id, user_id, joined_at)
             SELECT $1, unnest($2::uuid[]), $3",
            id,
            &people,
            now
        )
        .execute(&mut *conn)
        .await?;
        id
    } else {
        let key = rules::direct_key(me, people[0]);
        sqlx::query!(
            "INSERT INTO conversation.conversations (id, kind, direct_key, created_by, created_at)
             VALUES ($1, 'DIRECT', $2, $3, $4) ON CONFLICT (direct_key) DO NOTHING",
            Uuid::new_v4(),
            key,
            me,
            now
        )
        .execute(&mut *conn)
        .await?;
        let id = sqlx::query_scalar!("SELECT id FROM conversation.conversations WHERE direct_key = $1", key)
            .fetch_one(&mut *conn)
            .await?;
        sqlx::query!(
            "INSERT INTO conversation.participants (conversation_id, user_id, joined_at)
             VALUES ($1, $2, $4), ($1, $3, $4) ON CONFLICT DO NOTHING",
            id,
            me,
            people[0],
            now
        )
        .execute(&mut *conn)
        .await?;
        id
    };
    view(conn, files, me, id, now).await
}

/// A system line in the group, from `me`: pushed to everyone in it as a message, never notified.
pub(crate) async fn system_line(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    id: Uuid,
    text: &str,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let line = sqlx::query_scalar!(
        "INSERT INTO conversation.messages (conversation_id, author_id, body, created_at, system)
         VALUES ($1, $2, $3, $4, true) RETURNING id",
        id,
        me,
        text,
        now
    )
    .fetch_one(&mut *conn)
    .await?;
    sqlx::query!("UPDATE conversation.conversations SET last_message_at = $2 WHERE id = $1", id, now)
        .execute(&mut *conn)
        .await?;
    let others = others(conn, me, id).await?;
    crate::messages::push(conn, files, me, &others, "message.created", line, now).await?;
    Ok(())
}

/// What changed in a group, said in it, then everyone's list is told.
async fn changed(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    id: Uuid,
    line: &str,
    now: OffsetDateTime,
) -> Result<ConversationView, Error> {
    system_line(conn, files, me, id, line, now).await?;
    let mut everyone = others(conn, me, id).await?;
    everyone.push(me);
    updated(conn, &everyone, id).await?;
    view(conn, files, me, id, now).await
}

/// Name a group (blank removes the name).
pub async fn rename(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    id: Uuid,
    title: Option<&str>,
    now: OffsetDateTime,
) -> Result<ConversationView, Error> {
    my_group(conn, me, id).await?;
    let title = rules::title(title)?;
    sqlx::query!("UPDATE conversation.conversations SET title = $2 WHERE id = $1", id, title)
        .execute(&mut *conn)
        .await?;
    let who = name(conn, me).await?;
    let line = match &title {
        None => format!("{who} removed the conversation's name"),
        Some(t) => format!("{who} named the conversation \u{201c}{t}\u{201d}"),
    };
    changed(conn, files, me, id, &line, now).await
}

/// Set a group's picture (an upload of mine made for it), or remove it.
pub async fn picture(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    id: Uuid,
    media_id: Option<Uuid>,
    now: OffsetDateTime,
) -> Result<ConversationView, Error> {
    my_group(conn, me, id).await?;
    if let Some(file) = media_id {
        media::attach(&mut *conn, &[file], me, media::Purpose::GroupPicture, now).await?;
    }
    sqlx::query!("UPDATE conversation.conversations SET picture_id = $2 WHERE id = $1", id, media_id)
        .execute(&mut *conn)
        .await?;
    let who = name(conn, me).await?;
    let line =
        if media_id.is_some() { format!("{who} changed the picture") } else { format!("{who} removed the picture") };
    changed(conn, files, me, id, &line, now).await
}

/// Set or remove a group's description.
pub async fn describe(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    id: Uuid,
    description: Option<&str>,
    now: OffsetDateTime,
) -> Result<ConversationView, Error> {
    my_group(conn, me, id).await?;
    let text = rules::description(description)?;
    sqlx::query!("UPDATE conversation.conversations SET description = $2 WHERE id = $1", id, text)
        .execute(&mut *conn)
        .await?;
    let who = name(conn, me).await?;
    let line = if text.is_some() {
        format!("{who} changed the description")
    } else {
        format!("{who} removed the description")
    };
    changed(conn, files, me, id, &line, now).await
}

/// Anyone blocked either way with `person` among `among`.
async fn blocked_with(conn: &mut PgConnection, person: Uuid, among: &[Uuid]) -> Result<bool, sqlx::Error> {
    let mut all = among.to_vec();
    all.push(person);
    Ok(access::blocked_pairs(&mut *conn, &all).await?.iter().any(|(a, b)| *a == person || *b == person))
}

/// #1539: the group's row, locked until the transaction ends, so two adds or rejoins at once count one after the other
/// and never pass [`MAX_PEOPLE`] together.
pub(crate) async fn lock(conn: &mut PgConnection, id: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!("SELECT id FROM conversation.conversations WHERE id = $1 FOR UPDATE", id)
        .fetch_optional(&mut *conn)
        .await?;
    Ok(())
}

/// Add someone to a group: back in directly if they were never in it, or invited back if they left.
pub async fn add(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    id: Uuid,
    person: Option<Uuid>,
    now: OffsetDateTime,
) -> Result<ConversationView, Error> {
    let group = my_group(conn, me, id).await?;
    lock(conn, id).await?;
    let current = others(conn, me, id).await?;
    let Some(person) = person.filter(|p| *p != me && !current.contains(p)) else {
        return view(conn, files, me, id, now).await;
    };
    if current.len() + 1 >= MAX_PEOPLE {
        return Err(Refusal::GroupFull.into());
    }
    if !access::may_message(&mut *conn, me, person).await? {
        return Err(Refusal::MessageNotAllowed.into());
    }
    if blocked_with(conn, person, &current).await? {
        return Err(cant_add(conn, person).await?);
    }
    let left = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM conversation.participants
                          WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NOT NULL) AS "left!""#,
        id,
        person
    )
    .fetch_one(&mut *conn)
    .await?;
    if left {
        return crate::invites::invite(conn, files, me, &group, &current, person, now).await;
    }
    sqlx::query!(
        "INSERT INTO conversation.participants (conversation_id, user_id, joined_at) VALUES ($1, $2, $3)
         ON CONFLICT (conversation_id, user_id) DO UPDATE
         SET left_at = NULL, joined_at = EXCLUDED.joined_at, last_read_message_id = NULL",
        id,
        person,
        now
    )
    .execute(&mut *conn)
    .await?;
    let (who, them) = (name(conn, me).await?, name(conn, person).await?);
    changed(conn, files, me, id, &format!("{who} added {them}. {them} can see messages from now on."), now).await
}

/// Leave a group (`person` is me), or remove someone from one I started.
pub async fn remove(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    id: Uuid,
    person: Uuid,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let group = my_group(conn, me, id).await?;
    let leaving = person == me;
    let current = others(conn, me, id).await?;
    if !leaving && group.created_by != me {
        return Err(Refusal::NotCreator.into());
    }
    if !leaving && !current.contains(&person) {
        return Err(Refusal::ParticipantNotFound.into());
    }
    let mut before: Vec<Uuid> = current;
    before.push(me);
    let who = name(conn, me).await?;
    let line = if leaving { format!("{who} left") } else { format!("{who} removed {}", name(conn, person).await?) };
    // Said before they go, so they see it too.
    system_line(conn, files, me, id, &line, now).await?;
    sqlx::query!(
        "UPDATE conversation.participants SET left_at = $3 WHERE conversation_id = $1 AND user_id = $2",
        id,
        person,
        now
    )
    .execute(&mut *conn)
    .await?;
    if !leaving {
        crate::notices::removed(conn, &group, person).await?;
    }
    updated(conn, &before, id).await?;
    Ok(())
}
