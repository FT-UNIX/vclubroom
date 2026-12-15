//! Settings › Friends: "Share my activity with friends" (E30-S01, on by default) and, U-20, whether friends also see
//! me join clubs that need approval or an invite (off by default). Java's `ActivitySharingService`, ported in #1320.

use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivitySharing {
    pub share_with_friends: bool,
    pub share_closed_club_joins: bool,
}

/// What the app sends. No body at all shares; a body without `shareWithFriends` doesn't (Java's record has a primitive
/// there, which defaults to false). No `shareClosedClubJoins` keeps what's saved (older clients send only the first).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Change {
    pub share_with_friends: Option<bool>,
    pub share_closed_club_joins: Option<bool>,
}

/// # Errors
/// The database's.
pub async fn get(conn: &mut PgConnection, me: Uuid) -> Result<ActivitySharing, sqlx::Error> {
    let found =
        sqlx::query!("SELECT share_activity, share_closed_club_joins FROM social.settings WHERE user_id = $1", me)
            .fetch_optional(&mut *conn)
            .await?;
    Ok(found.map_or(ActivitySharing { share_with_friends: true, share_closed_club_joins: false }, |r| {
        ActivitySharing { share_with_friends: r.share_activity, share_closed_club_joins: r.share_closed_club_joins }
    }))
}

/// Saves the choice, read as [`Change`] says.
///
/// # Errors
/// The database's.
pub async fn change(conn: &mut PgConnection, me: Uuid, wanted: Option<Change>) -> Result<ActivitySharing, sqlx::Error> {
    let share = wanted.as_ref().is_none_or(|c| c.share_with_friends.unwrap_or(false));
    let closed = match wanted.and_then(|c| c.share_closed_club_joins) {
        Some(closed) => closed,
        None => get(conn, me).await?.share_closed_club_joins,
    };
    sqlx::query!(
        "INSERT INTO social.settings (user_id, share_activity, share_closed_club_joins) VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET share_activity = excluded.share_activity,
             share_closed_club_joins = excluded.share_closed_club_joins",
        me,
        share,
        closed
    )
    .execute(&mut *conn)
    .await?;
    Ok(ActivitySharing { share_with_friends: share, share_closed_club_joins: closed })
}
