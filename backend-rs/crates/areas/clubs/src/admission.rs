//! The one place memberships are made (#596; Java's `MembershipAdmission`): a join, an approved request, an invite
//! link, a revival, an admin's rescue, and founding. #1142 (CB-1, CB-2): nobody blocked from the club gets in, whichever
//! way; only founding skips it. The Owner role row is locked first, as Remove and block locks it, so a join and a block
//! never cross. What `MemberJoined` fed follows from here: discovery's member count (its outbox row, as Java's
//! `DiscoveryBridge` wrote it) and the feed's `JOINED_CLUB` row (`platform::activity`, as Java's `ActivityRecorder`).

use domain::problem::Problem;
use platform::activity::{self, Activity};
use platform::outbox::{self, Target};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// Discovery's kind for a join (`discovery::MEMBER_JOINED`; this crate can't name discovery's, a test pins them).
pub const MEMBER_JOINED: &str = "membership.member_joined";

/// How someone came in (Java's `via`): `JOINED`, `APPROVED`, `INVITE_LINK`, `REVIVAL`, `ADMIN`, `FOUNDED`.
pub type Via = &'static str;

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    /// 403 `CLUB_BLOCKED` "You can't join this club." (#1142).
    Blocked,
    /// The club has no Member role (Java throws: it can't happen for a club made by the app).
    NoMemberRole,
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl Error {
    /// The answer a route gives for it.
    #[must_use]
    pub fn problem(&self) -> Option<Problem> {
        match self {
            Self::Blocked => Some(Problem::new(403, "CLUB_BLOCKED", "You can't join this club.")),
            Self::Db(_) | Self::NoMemberRole => None,
        }
    }
}

/// Admits `user` to `club`: an active membership with the Member role, and what a join tells the rest. The membership's
/// id.
///
/// # Errors
/// [`Error::Blocked`] unless founding; the database's.
pub async fn admit(
    conn: &mut PgConnection,
    club: Uuid,
    user: Uuid,
    via: Via,
    now: OffsetDateTime,
) -> Result<Uuid, Error> {
    let now = now.replace_nanosecond(now.nanosecond() / 1000 * 1000).unwrap_or(now);
    if via != "FOUNDED" {
        sqlx::query!(
            "SELECT id FROM membership.club_roles WHERE club_id = $1 AND system_role = 'OWNER' FOR UPDATE",
            club
        )
        .fetch_optional(&mut *conn)
        .await?;
        if crate::is_blocked(&mut *conn, club, user).await? {
            return Err(Error::Blocked);
        }
    }
    let member_role =
        sqlx::query_scalar!("SELECT id FROM membership.club_roles WHERE club_id = $1 AND system_role = 'MEMBER'", club)
            .fetch_optional(&mut *conn)
            .await?
            .ok_or(Error::NoMemberRole)?;
    let id = Uuid::new_v4();
    sqlx::query!(
        "INSERT INTO membership.memberships (id, club_id, user_id, status, joined_at) VALUES ($1, $2, $3, 'ACTIVE', $4)",
        id,
        club,
        user,
        now
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!("INSERT INTO membership.membership_roles (membership_id, role_id) VALUES ($1, $2)", id, member_role)
        .execute(&mut *conn)
        .await?;
    // discovery's card counts its members (Java's MemberJoined record, as its bridge wrote it)
    outbox::append(
        &mut *conn,
        Target::Rust,
        MEMBER_JOINED,
        &json!({ "clubId": club, "userId": user, "membershipId": id, "via": via, "occurredAt": platform::instant::format(now) }),
    )
    .await?;
    if via != "FOUNDED" {
        // the feed: a join to an open club is for friends to see; to a closed one, only if the person shares those
        let open = sqlx::query_scalar!(r#"SELECT join_policy = 'OPEN' AS "open!" FROM club.clubs WHERE id = $1"#, club)
            .fetch_optional(&mut *conn)
            .await?
            .unwrap_or(false);
        let shares_closed = sqlx::query_scalar!(
            r#"SELECT share_closed_club_joins AS "shares!" FROM social.settings WHERE user_id = $1"#,
            user
        )
        .fetch_optional(&mut *conn)
        .await?
        .unwrap_or(false);
        let joined = Activity {
            kind: "JOINED_CLUB".into(),
            actor_id: user,
            club_id: club,
            space_id: None,
            target_id: id,
            title: None,
            excerpt: None,
            at: now,
            private_join: !open && !shares_closed,
            closed_join: !open,
        };
        activity::queue(&mut *conn, &joined).await?;
    }
    Ok(id)
}
