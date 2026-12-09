//! People's choices (R-15), Java's `PreferenceService`: a stored choice wins over the type's defaults; only choices
//! that differ from them are stored. Locked types (security alerts) ignore stored choices and aren't in the form.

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
}

/// A choice for one type, as the form sends it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    #[serde(rename = "type")]
    pub kind: Type,
    pub in_app: bool,
    pub email: bool,
}

/// What applies to these people for one type: (in-app, email).
///
/// # Errors
/// A database error.
pub async fn effective(
    conn: &mut PgConnection,
    people: &[Uuid],
    kind: Type,
) -> Result<HashMap<Uuid, (bool, bool)>, sqlx::Error> {
    let mut result: HashMap<Uuid, (bool, bool)> = people.iter().map(|p| (*p, kind.defaults())).collect();
    if kind.locked() {
        return Ok(result);
    }
    let rows = sqlx::query!(
        "SELECT user_id, in_app, email FROM notification.preferences WHERE user_id = ANY($1) AND type = $2",
        people,
        kind.name()
    )
    .fetch_all(conn)
    .await?;
    for row in rows {
        result.insert(row.user_id, (row.in_app, row.email));
    }
    Ok(result)
}

async fn stored(conn: &mut PgConnection, me: Uuid) -> Result<HashMap<Type, (bool, bool)>, sqlx::Error> {
    let rows = sqlx::query!("SELECT type, in_app, email FROM notification.preferences WHERE user_id = $1", me)
        .fetch_all(conn)
        .await?;
    // A type this build doesn't know (written by a newer one) is left alone.
    Ok(rows.into_iter().filter_map(|r| Type::parse(&r.r#type).map(|t| (t, (r.in_app, r.email)))).collect())
}

/// Every type but the locked ones, in Java's order.
///
/// # Errors
/// A database error.
pub async fn all_for(conn: &mut PgConnection, me: Uuid) -> Result<Vec<View>, sqlx::Error> {
    let mine = stored(conn, me).await?;
    Ok(Type::ALL
        .iter()
        .filter(|t| !t.locked())
        .map(|&kind| {
            let (default_in_app, default_email) = kind.defaults();
            let (in_app, email) = mine.get(&kind).copied().unwrap_or((default_in_app, default_email));
            View { kind, in_app, email, default_in_app, default_email, group: kind.group() }
        })
        .collect())
}

/// Saves the choices sent; types not sent stay as they are. A choice equal to the defaults removes the stored one.
/// Returns the whole form as it now applies.
///
/// # Errors
/// A database error.
pub async fn save(conn: &mut PgConnection, me: Uuid, choices: &[Choice]) -> Result<Vec<View>, sqlx::Error> {
    for choice in choices.iter().filter(|c| !c.kind.locked()) {
        if (choice.in_app, choice.email) == choice.kind.defaults() {
            sqlx::query!(
                "DELETE FROM notification.preferences WHERE user_id = $1 AND type = $2",
                me,
                choice.kind.name()
            )
            .execute(&mut *conn)
            .await?;
        } else {
            sqlx::query!(
                "INSERT INTO notification.preferences (user_id, type, in_app, email) VALUES ($1, $2, $3, $4)
                 ON CONFLICT (user_id, type) DO UPDATE SET in_app = EXCLUDED.in_app, email = EXCLUDED.email",
                me,
                choice.kind.name(),
                choice.in_app,
                choice.email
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
) -> Result<Vec<View>, sqlx::Error> {
    let choices: Vec<Choice> = all_for(conn, me)
        .await?
        .into_iter()
        .filter(|v| v.group == group)
        .map(|v| Choice { kind: v.kind, in_app: in_app.unwrap_or(v.in_app), email: email.unwrap_or(v.email) })
        .collect();
    save(conn, me, &choices).await
}
