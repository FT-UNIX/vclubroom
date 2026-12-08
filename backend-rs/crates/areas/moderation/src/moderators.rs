//! The community's moderators (E32-S03): admins appoint them by login and dismiss them; Java's community and report
//! modules still ask this table who moderates.

use clubs::Actor;
use identity::UserSummary;
use serde::Serialize;
use sqlx::{PgConnection, PgExecutor};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{Error, Refusal};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeratorView {
    pub person: UserSummary,
    #[serde(with = "platform::instant")]
    pub appointed_at: OffsetDateTime,
}

/// Whether this person moderates the community: admins always do.
///
/// # Errors
/// The database's.
pub async fn is_moderator(db: impl PgExecutor<'_>, actor: Actor) -> Result<bool, sqlx::Error> {
    if actor.admin {
        return Ok(true);
    }
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM community.moderators WHERE user_id = $1) AS "exists!""#,
        actor.user
    )
    .fetch_one(db)
    .await
}

/// The moderators, longest-serving first; an account that's gone is left out.
///
/// # Errors
/// The database's.
pub async fn list(conn: &mut PgConnection) -> Result<Vec<ModeratorView>, sqlx::Error> {
    let rows = sqlx::query!("SELECT user_id, appointed_at FROM community.moderators ORDER BY appointed_at")
        .fetch_all(&mut *conn)
        .await?;
    let ids: Vec<Uuid> = rows.iter().map(|r| r.user_id).collect();
    let people = identity::summaries(&mut *conn, &ids).await?;
    Ok(rows
        .into_iter()
        .filter_map(|r| Some(ModeratorView { person: people.get(&r.user_id)?.clone(), appointed_at: r.appointed_at }))
        .collect())
}

/// Appoints someone by their Clubroom name or login; appointing a moderator again changes nothing.
///
/// # Errors
/// [`Refusal::UserNotFound`], or the database's.
pub async fn appoint(
    conn: &mut PgConnection,
    by: Actor,
    login: &str,
    now: OffsetDateTime,
) -> Result<ModeratorView, Error> {
    let person =
        identity::find_by_login(&mut *conn, domain::text::java_strip(login)).await?.ok_or(Refusal::UserNotFound)?;
    sqlx::query!(
        "INSERT INTO community.moderators (user_id, appointed_by, appointed_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        person.id,
        by.user,
        now
    )
    .execute(&mut *conn)
    .await?;
    let appointed_at =
        sqlx::query_scalar!("SELECT appointed_at FROM community.moderators WHERE user_id = $1", person.id)
            .fetch_one(&mut *conn)
            .await?;
    let entry = admin::audit::Entry {
        actor: by.user,
        action: "COMMUNITY_MODERATOR_APPOINTED",
        target_type: "USER",
        target_id: person.id.to_string(),
        label: Some(person.login.clone()),
        details: serde_json::json!({}),
    };
    admin::audit::record(&mut *conn, entry, now).await?;
    Ok(ModeratorView { person, appointed_at })
}

/// Dismisses a moderator; dismissing someone who isn't one changes nothing but the audit log.
///
/// # Errors
/// The database's.
pub async fn dismiss(conn: &mut PgConnection, by: Actor, user: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    sqlx::query!("DELETE FROM community.moderators WHERE user_id = $1", user).execute(&mut *conn).await?;
    let entry = admin::audit::Entry {
        actor: by.user,
        action: "COMMUNITY_MODERATOR_DISMISSED",
        target_type: "USER",
        target_id: user.to_string(),
        label: None,
        details: serde_json::json!({}),
    };
    admin::audit::record(&mut *conn, entry, now).await?;
    Ok(())
}
