//! People's choices (R-15), Java's `PreferenceService`: a stored choice wins over the type's defaults; only choices
//! that differ from them are stored. Locked types (security alerts) ignore stored choices and aren't in the form.
//! Push (E46-S01) is a third channel: its column is null where it equals the type's default (push.md PU-3), so rows
//! from before push need nothing, and it applies to all of a person's devices.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::types::{Group, Type};

/// One line of the form: what applies now, and the defaults (Java's `PreferenceView`).
#[allow(clippy::struct_excessive_bools, reason = "Java's record, field for field")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(rename = "type")]
    pub kind: Type,
    pub in_app: bool,
    pub email: bool,
    pub default_in_app: bool,
    pub default_email: bool,
    pub group: Group,
    /// Push for this type; false for the email-only ones, which never push ([`View::pushable`]).
    pub push: bool,
    pub default_push: bool,
    pub pushable: bool,
}

/// A choice for one type, as the form sends it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    #[serde(rename = "type")]
    pub kind: Type,
    pub in_app: bool,
    pub email: bool,
    /// Left out (an app from before push): the stored choice stays.
    #[serde(default)]
    pub push: Option<bool>,
}

/// What applies to someone for one type.
#[allow(clippy::struct_excessive_bools, reason = "one flag per channel")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Channels {
    pub in_app: bool,
    pub email: bool,
    pub push: bool,
}

impl Channels {
    /// The type's defaults: push never for an email-only type.
    #[must_use]
    pub const fn defaults(kind: Type) -> Self {
        let (in_app, email) = kind.defaults();
        Self { in_app, email, push: kind.pushable() && kind.push_default() }
    }

    fn stored(kind: Type, in_app: bool, email: bool, push: Option<bool>) -> Self {
        Self { in_app, email, push: kind.pushable() && push.unwrap_or(kind.push_default()) }
    }
}

/// What applies to these people for one type.
///
/// # Errors
/// A database error.
pub async fn effective(
    conn: &mut PgConnection,
    people: &[Uuid],
    kind: Type,
) -> Result<HashMap<Uuid, Channels>, sqlx::Error> {
    let mut result: HashMap<Uuid, Channels> = people.iter().map(|p| (*p, Channels::defaults(kind))).collect();
    if kind.locked() {
        return Ok(result);
    }
    let rows = sqlx::query!(
        "SELECT user_id, in_app, email, push FROM notification.preferences WHERE user_id = ANY($1) AND type = $2",
        people,
        kind.name()
    )
    .fetch_all(conn)
    .await?;
    for row in rows {
        result.insert(row.user_id, Channels::stored(kind, row.in_app, row.email, row.push));
    }
    Ok(result)
}

async fn stored(conn: &mut PgConnection, me: Uuid) -> Result<HashMap<Type, Channels>, sqlx::Error> {
    let rows = sqlx::query!("SELECT type, in_app, email, push FROM notification.preferences WHERE user_id = $1", me)
        .fetch_all(conn)
        .await?;
    // A type this build doesn't know (written by a newer one) is left alone.
    Ok(rows
        .into_iter()
        .filter_map(|r| Type::parse(&r.r#type).map(|t| (t, Channels::stored(t, r.in_app, r.email, r.push))))
        .collect())
}

/// #1328: who the person is to the form: a platform admin, and whether they moderate anything (a club role with
/// `CONTENT_MODERATE`, a club they own, or the Community).
async fn audience(conn: &mut PgConnection, me: Uuid) -> Result<(bool, bool), sqlx::Error> {
    let row = sqlx::query!(
        r#"SELECT
             EXISTS (SELECT 1 FROM identity.users WHERE id = $1 AND platform_role = 'ADMIN') AS "admin!",
             (EXISTS (SELECT 1 FROM membership.memberships m
                      JOIN membership.membership_roles mr ON mr.membership_id = m.id
                      JOIN membership.club_roles r ON r.id = mr.role_id
                      WHERE m.user_id = $1 AND m.status = 'ACTIVE'
                        AND (r.system_role = 'OWNER' OR 'CONTENT_MODERATE' = ANY(r.permissions)))
              OR EXISTS (SELECT 1 FROM community.moderators WHERE user_id = $1)) AS "moderator!""#,
        me
    )
    .fetch_one(conn)
    .await?;
    Ok((row.admin, row.moderator))
}

/// Every type the person may set (not the locked ones, nor rows that aren't theirs: #1328), in Java's order.
///
/// # Errors
/// A database error.
pub async fn all_for(conn: &mut PgConnection, me: Uuid) -> Result<Vec<View>, sqlx::Error> {
    let (admin, moderator) = audience(conn, me).await?;
    let mine = stored(conn, me).await?;
    Ok(Type::ALL
        .iter()
        .filter(|t| !t.locked() && t.shown_to(admin, moderator))
        .map(|&kind| {
            let defaults = Channels::defaults(kind);
            let now = mine.get(&kind).copied().unwrap_or(defaults);
            View {
                kind,
                in_app: now.in_app,
                email: now.email,
                default_in_app: defaults.in_app,
                default_email: defaults.email,
                group: kind.group(),
                push: now.push,
                default_push: defaults.push,
                pushable: kind.pushable(),
            }
        })
        .collect())
}

/// Saves the choices sent; types not sent stay as they are. A choice equal to the defaults removes the stored one.
/// Returns the whole form as it now applies.
///
/// # Errors
/// A database error.
pub async fn save(conn: &mut PgConnection, me: Uuid, choices: &[Choice]) -> Result<Vec<View>, sqlx::Error> {
    let (admin, moderator) = audience(conn, me).await?;
    let mine = stored(conn, me).await?;
    for choice in choices.iter().filter(|c| !c.kind.locked() && c.kind.shown_to(admin, moderator)) {
        let kind = choice.kind;
        let push =
            kind.pushable() && choice.push.unwrap_or_else(|| mine.get(&kind).map_or(kind.push_default(), |c| c.push));
        // Null where push equals the default, so the stored row says only what differs.
        let stored_push = (push != Channels::defaults(kind).push).then_some(push);
        if (choice.in_app, choice.email) == kind.defaults() && stored_push.is_none() {
            sqlx::query!(
                "DELETE FROM notification.preferences WHERE user_id = $1 AND type = $2",
                me,
                choice.kind.name()
            )
            .execute(&mut *conn)
            .await?;
        } else {
            sqlx::query!(
                "INSERT INTO notification.preferences (user_id, type, in_app, email, push) VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (user_id, type)
                 DO UPDATE SET in_app = EXCLUDED.in_app, email = EXCLUDED.email, push = EXCLUDED.push",
                me,
                kind.name(),
                choice.in_app,
                choice.email,
                stored_push
            )
            .execute(&mut *conn)
            .await?;
        }
    }
    all_for(conn, me).await
}

/// A whole area at once (E34-S05): a channel left out keeps each type's current value.
///
/// # Errors
/// A database error.
pub async fn save_group(
    conn: &mut PgConnection,
    me: Uuid,
    group: Group,
    in_app: Option<bool>,
    email: Option<bool>,
    push: Option<bool>,
) -> Result<Vec<View>, sqlx::Error> {
    let choices: Vec<Choice> = all_for(conn, me)
        .await?
        .into_iter()
        .filter(|v| v.group == group)
        .map(|v| Choice {
            kind: v.kind,
            in_app: in_app.unwrap_or(v.in_app),
            email: email.unwrap_or(v.email),
            push: Some(push.unwrap_or(v.push)),
        })
        .collect();
    save(conn, me, &choices).await
}
