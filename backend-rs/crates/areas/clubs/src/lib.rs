//! Clubs, memberships, club roles and spaces' access rules (ARCHITECTURE.md §1). For now only what other areas ask of
//! them, read-only over Java's `club`, `membership`, `space` and `groups` tables: Java keeps every write until this area
//! moves (its catalog, `ClubAuthorization`, `SpaceAccessPolicy`).

pub mod admission;
pub mod groups;
pub mod http;
pub mod invite_links;
pub mod invite_links_http;
pub mod manage;
pub mod ownership;
pub mod ownership_http;
pub mod profiles;
pub mod roles;
pub mod spaces;
pub mod spaces_http;

/// The clubs area's routes: spaces and channels (#596 slice A), roles and groups (slice C), ownership (slice D).
pub fn routes() -> platform::http::ApiRoutes<platform::AppState> {
    spaces_http::routes().merge(http::routes()).merge(ownership_http::routes()).merge(invite_links_http::routes())
}

/// The public role's: the logged-out invite page and its link-preview head (#598 F4).
pub fn public_routes() -> platform::http::ApiRoutes<platform::AppState> {
    invite_links_http::public_routes()
}

use std::collections::{HashMap, HashSet};

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use platform::http::{Caller, EdgeError};
use sqlx::PgExecutor;
use uuid::Uuid;

/// Who acts, as Java's `Actor`: a person, and whether they're an administrator now (a token never is, nor an
/// administrator held back until their second factor is set up).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Actor {
    pub user: Uuid,
    pub admin: bool,
}

impl Actor {
    #[must_use]
    pub fn of(caller: &Caller) -> Option<Self> {
        match caller {
            Caller::Session { user, admin, .. } => Some(Self { user: user.0, admin: *admin }),
            Caller::Token { user, .. } => Some(Self { user: user.0, admin: false }),
            _ => None,
        }
    }
}

/// For handlers of routes whose guard needs a person.
impl<S: Send + Sync> FromRequestParts<S> for Actor {
    type Rejection = EdgeError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        Self::of(&Caller::from_request_parts(parts, state).await?).ok_or(EdgeError::Unauthenticated)
    }
}

/// What other areas need of a club (Java's `ClubSnapshot`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Club {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    /// `PENDING_APPROVAL`, `ACTIVE`, `REJECTED`, `ARCHIVED`…
    pub status: String,
}

impl Club {
    /// Only an active club changes: archived ones are read-only.
    #[must_use]
    pub fn is_active(&self) -> bool {
        self.status == "ACTIVE"
    }
}

pub async fn find(db: impl PgExecutor<'_>, id: Uuid) -> Result<Option<Club>, sqlx::Error> {
    sqlx::query_as!(Club, "SELECT id, slug, name, status FROM club.clubs WHERE id = $1", id).fetch_optional(db).await
}

pub async fn find_many(db: impl PgExecutor<'_>, ids: &[Uuid]) -> Result<HashMap<Uuid, Club>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let clubs = sqlx::query_as!(Club, "SELECT id, slug, name, status FROM club.clubs WHERE id = ANY($1)", ids)
        .fetch_all(db)
        .await?;
    Ok(clubs.into_iter().map(|c| (c.id, c)).collect())
}

/// A club's era now: 1 from its approval, one more at each revival (Java's `ClubSnapshot.currentEra`).
pub async fn current_era(db: impl PgExecutor<'_>, id: Uuid) -> Result<Option<i32>, sqlx::Error> {
    sqlx::query_scalar!("SELECT current_era FROM club.clubs WHERE id = $1", id).fetch_optional(db).await
}

/// The club at an address: its slug now, or one it had (E04-S05), as Java's `ClubCatalog.findBySlug`.
pub async fn id_by_slug(db: impl PgExecutor<'_>, slug: &str) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT id AS "id!" FROM club.clubs WHERE slug = $1
           UNION ALL
           SELECT club_id FROM club.slug_aliases WHERE slug = $1
           LIMIT 1"#,
        slug
    )
    .fetch_optional(db)
    .await
}

pub async fn is_active_member(db: impl PgExecutor<'_>, club: Uuid, user: Uuid) -> Result<bool, sqlx::Error> {
    let found = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM membership.memberships WHERE club_id = $1 AND user_id = $2 AND status = 'ACTIVE')
           AS "found!""#,
        club,
        user
    )
    .fetch_one(db)
    .await?;
    Ok(found)
}

/// The clubs someone is an active member of.
pub async fn club_ids_of(db: impl PgExecutor<'_>, user: Uuid) -> Result<HashSet<Uuid>, sqlx::Error> {
    let ids = sqlx::query_scalar!(
        "SELECT club_id FROM membership.memberships WHERE user_id = $1 AND status = 'ACTIVE'",
        user
    )
    .fetch_all(db)
    .await?;
    Ok(ids.into_iter().collect())
}

/// #1142: whether this person is blocked from the club.
///
/// # Errors
/// The database's.
pub async fn is_blocked(db: impl PgExecutor<'_>, club: Uuid, user: Uuid) -> Result<bool, sqlx::Error> {
    let found = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM membership.club_blocks WHERE club_id = $1 AND user_id = $2) AS "found!""#,
        club,
        user
    )
    .fetch_one(db)
    .await?;
    Ok(found)
}

/// A club's active members.
pub async fn active_member_ids(db: impl PgExecutor<'_>, club: Uuid) -> Result<HashSet<Uuid>, sqlx::Error> {
    let ids = sqlx::query_scalar!(
        "SELECT user_id FROM membership.memberships WHERE club_id = $1 AND status = 'ACTIVE'",
        club
    )
    .fetch_all(db)
    .await?;
    Ok(ids.into_iter().collect())
}

/// `CLUB_NOT_ACTIVE`'s words on joining a club that isn't active (Join, Ask to join, an invite link; #598 F4,
/// failure-copy): archived says so; never the raw status. Java's `ClubStatus.notTakingMembers`.
#[must_use]
pub fn not_taking_members(status: &str) -> &'static str {
    if status == "ARCHIVED" {
        "This club is archived, so it isn't taking members."
    } else {
        "This club isn't taking members right now."
    }
}

/// #376, #1519 (CF-2): whether their latest membership of the club ended in a removal for moderation. That bars the
/// way back through an invite link (a plain removal doesn't); blocks (#1142) are checked separately. Java's
/// `MembershipRepository.removedLast`.
///
/// # Errors
/// The database's.
pub async fn removed_for_moderation_last(db: impl PgExecutor<'_>, club: Uuid, user: Uuid) -> Result<bool, sqlx::Error> {
    let removed = sqlx::query_scalar!(
        r#"SELECT status = 'REMOVED' AND end_for_moderation IS DISTINCT FROM false AS "removed!"
           FROM membership.memberships WHERE club_id = $1 AND user_id = $2 ORDER BY joined_at DESC LIMIT 1"#,
        club,
        user
    )
    .fetch_optional(db)
    .await?;
    Ok(removed.unwrap_or(false))
}

/// `CLUB_NOT_ACTIVE`'s words for a change to a club that isn't active (#1768, failure-copy): archived says so, any
/// other status is read-only for now; never the raw status. Java's `ClubStatus.readOnly`.
#[must_use]
pub fn read_only(status: &str) -> &'static str {
    if status == "ARCHIVED" { "This club is archived." } else { "This club is read-only for now." }
}

/// 403 `PERMISSION_DENIED` for a club permission, in the person's words (#1768, failure-copy): "You need the “Approve
/// members” permission in Robot Lab for this.", the role editor's label, with the code in `permission`. Java's
/// `PermissionCatalog.denied`.
#[must_use]
pub fn denied(code: &str, club: &str) -> domain::problem::Problem {
    let label = roles::catalog().into_iter().find(|p| p.code == code).map_or(code, |p| p.label);
    domain::problem::Problem::new(
        403,
        "PERMISSION_DENIED",
        format!("You need the “{label}” permission in {club} for this."),
    )
    .with("permission", code)
}

/// The club permissions other areas check (Java's `ClubPermission`; the stored names).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Permission {
    GoalsManage,
    EmojiManage,
    ContentModerate,
    EventManage,
    /// Approving joins and making invite links.
    MemberApprove,
    SpaceManage,
    /// Reads every space of the club, restricted ones too (#598 F3: a report whose channel is gone).
    SpaceAccessAll,
}

impl Permission {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::GoalsManage => "GOALS_MANAGE",
            Self::EmojiManage => "EMOJI_MANAGE",
            Self::ContentModerate => "CONTENT_MODERATE",
            Self::EventManage => "EVENT_MANAGE",
            Self::MemberApprove => "MEMBER_APPROVE",
            Self::SpaceManage => "SPACE_MANAGE",
            Self::SpaceAccessAll => "SPACE_ACCESS_ALL",
        }
    }
}

/// Whether someone holds a permission in a club, as Java decides: administrators hold every permission, without the
/// club even being looked up (Java's break-glass, R-08); anyone else through a role of an active membership, the
/// owner role holding them all.
pub async fn has_permission(
    db: impl PgExecutor<'_>,
    club: Uuid,
    actor: Actor,
    permission: Permission,
) -> Result<bool, sqlx::Error> {
    if actor.admin {
        return Ok(true);
    }
    let held = sqlx::query_scalar!(
        r#"SELECT EXISTS (
             SELECT 1 FROM membership.memberships m
             JOIN membership.membership_roles mr ON mr.membership_id = m.id
             JOIN membership.club_roles r ON r.id = mr.role_id
             WHERE m.club_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE'
               AND (r.system_role = 'OWNER' OR $3 = ANY(r.permissions))) AS "held!""#,
        club,
        actor.user,
        permission.as_str()
    )
    .fetch_one(db)
    .await?;
    Ok(held)
}

/// The club's active members who hold `permission` through a role, owners always (as [`has_permission`] decides it
/// for one person; admins aren't members, so they're not among them).
///
/// # Errors
/// The database's.
pub async fn holders(db: impl PgExecutor<'_>, club: Uuid, permission: Permission) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT DISTINCT m.user_id FROM membership.memberships m
         JOIN membership.membership_roles mr ON mr.membership_id = m.id
         JOIN membership.club_roles r ON r.id = mr.role_id
         WHERE m.club_id = $1 AND m.status = 'ACTIVE' AND (r.system_role = 'OWNER' OR $2 = ANY(r.permissions))",
        club,
        permission.as_str()
    )
    .fetch_all(db)
    .await
}

/// For tests in other areas: an active club, its owner (holding the owner role) and members, written straight into
/// Java's tables.
#[cfg(any(test, feature = "testing"))]
pub mod testing {
    use sqlx::PgPool;
    use uuid::Uuid;

    /// A new active club owned by `owner`, with `members` as plain members. Its id.
    ///
    /// # Panics
    /// When an insert fails: a test can't go on without its club.
    pub async fn club(pool: &PgPool, owner: Uuid, members: &[Uuid]) -> Uuid {
        let id = Uuid::now_v7();
        let slug = format!("c{}", id.simple());
        sqlx::query(
            "INSERT INTO club.clubs (id, slug, name, category, tags, status, join_policy, founder_id, current_era,
                                     created_at, updated_at)
             VALUES ($1, $2, $2, 'Culture', '{}', 'ACTIVE', 'OPEN', $3, 1, now(), now())",
        )
        .bind(id)
        .bind(&slug)
        .bind(owner)
        .execute(pool)
        .await
        .expect("a club");
        let owner_role = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO membership.club_roles (id, club_id, name, color, system_role, permissions, position, created_at)
             VALUES ($1, $2, 'Owner', '#000000', 'OWNER', '{}', 0, now())",
        )
        .bind(owner_role)
        .bind(id)
        .execute(pool)
        .await
        .expect("the owner role");
        // Java's provisioning: every membership holds the Member role too (the owner's as well)
        let member_role = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO membership.club_roles (id, club_id, name, color, system_role, permissions, position, created_at)
             VALUES ($1, $2, 'Member', '#64748b', 'MEMBER', '{}', 1000, now())",
        )
        .bind(member_role)
        .bind(id)
        .execute(pool)
        .await
        .expect("the member role");
        for (user, role) in std::iter::once((owner, Some(owner_role))).chain(members.iter().map(|m| (*m, None))) {
            let membership = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO membership.memberships (id, club_id, user_id, status, joined_at)
                 VALUES ($1, $2, $3, 'ACTIVE', now())",
            )
            .bind(membership)
            .bind(id)
            .bind(user)
            .execute(pool)
            .await
            .expect("a membership");
            for role in role.into_iter().chain([member_role]) {
                sqlx::query("INSERT INTO membership.membership_roles (membership_id, role_id) VALUES ($1, $2)")
                    .bind(membership)
                    .bind(role)
                    .execute(pool)
                    .await
                    .expect("the membership's roles");
            }
        }
        id
    }

    /// A space in a club, readable by `read` (`PUBLIC`, `CLUB_MEMBERS` or `GROUPS` with `groups`), writable by the
    /// club's members. Its id.
    ///
    /// # Panics
    /// When the insert fails.
    pub async fn space(pool: &PgPool, club: Uuid, read: &str, groups: &[Uuid]) -> Uuid {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO space.spaces (id, club_id, name, slug, read_level, read_group_ids, write_level, created_at)
             VALUES ($1, $2, 'Space', $3, $4, $5, 'CLUB_MEMBERS', now())",
        )
        .bind(id)
        .bind(club)
        .bind(format!("s{}", id.simple()))
        .bind(read)
        .bind(groups)
        .execute(pool)
        .await
        .expect("a space");
        id
    }

    /// A club's group with these members. Its id.
    ///
    /// # Panics
    /// When an insert fails.
    pub async fn group(pool: &PgPool, club: Uuid, members: &[Uuid]) -> Uuid {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO groups.groups (id, scope, club_id, name, slug, source, created_at)
             VALUES ($1, 'CLUB', $2, 'Group', $3, 'MANUAL', now())",
        )
        .bind(id)
        .bind(club)
        .bind(format!("g{}", id.simple()))
        .execute(pool)
        .await
        .expect("a group");
        for m in members {
            sqlx::query("INSERT INTO groups.group_members (group_id, user_id, added_at) VALUES ($1, $2, now())")
                .bind(id)
                .bind(m)
                .execute(pool)
                .await
                .expect("a group member");
        }
        id
    }

    /// Ends someone's membership, as leaving does.
    ///
    /// # Panics
    /// When the update fails.
    pub async fn leave(pool: &PgPool, club: Uuid, user: Uuid) {
        sqlx::query(
            "UPDATE membership.memberships SET status = 'LEFT', ended_at = now(), version = version + 1
             WHERE club_id = $1 AND user_id = $2",
        )
        .bind(club)
        .bind(user)
        .execute(pool)
        .await
        .expect("leaving");
    }
}

#[cfg(test)]
mod words {
    /// #1768: failure-copy's `CLUB_NOT_ACTIVE` and `PERMISSION_DENIED`, as Java says them.
    #[test]
    fn the_status_is_never_said_and_the_permission_is_the_editors() {
        assert_eq!(super::read_only("ARCHIVED"), "This club is archived.");
        for status in ["PENDING_APPROVAL", "REJECTED"] {
            assert_eq!(super::read_only(status), "This club is read-only for now.");
        }
        let p = super::denied("MEMBER_APPROVE", "Robot Lab");
        assert_eq!((p.status, p.code.as_str()), (403, "PERMISSION_DENIED"));
        assert_eq!(p.detail.as_deref(), Some("You need the “Approve members” permission in Robot Lab for this."));
        assert_eq!(p.extensions.get("permission").map(String::as_str), Some("MEMBER_APPROVE"));
    }
}
