//! Coming back to a group you left: only by invitation. Two declines within 30 days pause further invitations.

use platform::realtime::{self, Push};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::conversations::{self, Conversation, DECLINES_BEFORE_PAUSE, INVITE_PAUSE, MAX_PEOPLE, QUEUE};
use crate::http::{ConversationView, GroupInviteView};
use crate::views::{Blocks, Files};
use crate::{Error, Named, Refusal};

/// Invite `person`, who left `group`, back (an invitation already waiting is left as it is).
pub(crate) async fn invite(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    group: &Conversation,
    current: &[Uuid],
    person: Uuid,
    now: OffsetDateTime,
) -> Result<ConversationView, Error> {
    let declines = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM conversation.group_invites
           WHERE conversation_id = $1 AND user_id = $2 AND accepted = false AND decided_at > $3"#,
        group.id,
        person,
        now - INVITE_PAUSE
    )
    .fetch_one(&mut *conn)
    .await?;
    if declines >= DECLINES_BEFORE_PAUSE {
        return Err(Error::Named(Named {
            code: "GROUP_INVITE_PAUSED",
            status: 409,
            detail: format!("{} can't be invited to this group right now.", conversations::name(conn, person).await?),
        }));
    }
    let invite = sqlx::query_scalar!(
        "INSERT INTO conversation.group_invites (id, conversation_id, user_id, invited_by, invited_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (conversation_id, user_id) WHERE decided_at IS NULL DO NOTHING RETURNING id",
        Uuid::new_v4(),
        group.id,
        person,
        me,
        now
    )
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(invite) = invite {
        crate::notices::invited(conn, group, invite, me, person).await?;
        let push = Push::to_user(person, QUEUE, "conversation.invited", json!({ "conversationId": group.id }));
        realtime::queue(&mut *conn, &push).await?;
        let mut everyone = current.to_vec();
        everyone.push(me);
        conversations::updated(conn, &everyone, group.id).await?;
    }
    conversations::view(conn, files, me, group.id, now).await
}

/// The invitations back waiting for me, newest first.
pub async fn mine(conn: &mut PgConnection, me: Uuid) -> Result<Vec<GroupInviteView>, Error> {
    let rows = sqlx::query!(
        "SELECT i.id, i.conversation_id, c.title, i.invited_by, i.invited_at
         FROM conversation.group_invites i JOIN conversation.conversations c ON c.id = i.conversation_id
         WHERE i.user_id = $1 AND i.decided_at IS NULL ORDER BY i.invited_at DESC",
        me
    )
    .fetch_all(&mut *conn)
    .await?;
    let by: Vec<Uuid> = rows.iter().map(|r| r.invited_by).collect();
    let people = identity::summaries(&mut *conn, &by).await?;
    Ok(rows
        .into_iter()
        .map(|r| GroupInviteView {
            id: r.id,
            conversation_id: r.conversation_id,
            title: r.title,
            invited_by: people.get(&r.invited_by).cloned(),
            invited_at: r.invited_at,
        })
        .collect())
}

/// My invitation, still waiting, locked: its group.
async fn pending(conn: &mut PgConnection, me: Uuid, invite: Uuid) -> Result<Uuid, Error> {
    sqlx::query_scalar!(
        "SELECT conversation_id FROM conversation.group_invites
         WHERE id = $1 AND user_id = $2 AND decided_at IS NULL FOR UPDATE",
        invite,
        me
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| Refusal::InviteNotFound.into())
}

/// Accept: back in the group, seeing messages from now on.
pub async fn join(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    invite: Uuid,
    now: OffsetDateTime,
) -> Result<ConversationView, Error> {
    let id = pending(conn, me, invite).await?;
    conversations::lock(conn, id).await?;
    let current = conversations::others(conn, me, id).await?;
    // #1539: I'm not among `current` (I left): back in, the group has current + 1 people
    if current.len() >= MAX_PEOPLE {
        return Err(Refusal::GroupFull.into());
    }
    let blocks = Blocks::of(conn, me).await?;
    if current.iter().any(|o| blocks.either(*o)) {
        return Err(Refusal::JoinNotAllowed.into());
    }
    sqlx::query!("UPDATE conversation.group_invites SET decided_at = $2, accepted = true WHERE id = $1", invite, now)
        .execute(&mut *conn)
        .await?;
    sqlx::query!(
        "UPDATE conversation.participants SET left_at = NULL, joined_at = $3, last_read_message_id = NULL
         WHERE conversation_id = $1 AND user_id = $2",
        id,
        me,
        now
    )
    .execute(&mut *conn)
    .await?;
    let who = conversations::name(conn, me).await?;
    conversations::system_line(conn, files, me, id, &format!("{who} joined and can see messages from now on."), now)
        .await?;
    let mut everyone = conversations::others(conn, me, id).await?;
    everyone.push(me);
    conversations::updated(conn, &everyone, id).await?;
    conversations::view(conn, files, me, id, now).await
}

/// Decline: the group's people see the invitation gone; nobody is told.
pub async fn decline(conn: &mut PgConnection, me: Uuid, invite: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let id = pending(conn, me, invite).await?;
    sqlx::query!("UPDATE conversation.group_invites SET decided_at = $2, accepted = false WHERE id = $1", invite, now)
        .execute(&mut *conn)
        .await?;
    let members = conversations::others(conn, me, id).await?;
    conversations::updated(conn, &members, id).await?;
    Ok(())
}
