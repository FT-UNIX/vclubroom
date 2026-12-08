//! Who may read, post and moderate in a space: Java's `SpaceAccessEvaluator`, read-only over the `space`, `membership`
//! and `groups` tables, for the areas that ask it (calendar from E61-S07). Java's rules, in order:
//! - a space's read rule is `PUBLIC` (anyone signed in), `CLUB_MEMBERS` (the club's active members) or `GROUPS` (members
//!   of any of its groups; a `GROUPS` rule without groups lets no one in);
//! - `SPACE_ACCESS_ALL` passes every rule, and administrators hold every permission (R-08);
//! - an archived space is read only by administrators, the club's owners and those with `SPACE_MANAGE` (E47-S03);
//! - writing needs an active club and a space that isn't archived (BR-02), then the write rule as well as the read
//!   rule (BR-11); moderating needs `CONTENT_MODERATE` where one can read.

use std::collections::{HashMap, HashSet};

use sqlx::PgConnection;
use uuid::Uuid;

use crate::Actor;

/// The answer to "what may this person do in this space?" (Java's `SpaceAccess`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SpaceAccess {
    pub space: Uuid,
    pub club: Uuid,
    /// The club's current era: what's made now belongs to it.
    pub current_era: i32,
    pub can_read: bool,
    pub can_write: bool,
    pub can_moderate: bool,
}

/// The permissions someone holds in a club through an active membership's roles.
#[derive(Debug, Clone, Default)]
struct Held {
    member: bool,
    owner: bool,
    permissions: HashSet<String>,
}

impl Held {
    fn has(&self, actor: Actor, permission: &str) -> bool {
        actor.admin || self.owner || self.permissions.contains(permission)
    }
}

struct Rule<'a> {
    level: &'a str,
    groups: &'a [Uuid],
}

struct Space {
    id: Uuid,
    club: Uuid,
    read: (String, Vec<Uuid>),
    write: (String, Vec<Uuid>),
    archived: bool,
    club_active: bool,
    current_era: i32,
}

/// The access of one space; None when there's no such space (Java's `SPACE_NOT_FOUND`).
///
/// # Errors
/// The database's.
pub async fn access(conn: &mut PgConnection, space: Uuid, actor: Actor) -> Result<Option<SpaceAccess>, sqlx::Error> {
    Ok(evaluate_all(conn, &[space], actor).await?.remove(&space))
}

/// Of these spaces, those this person can read (Java's `filterReadableSpaces`). Unknown ids are left out.
///
/// # Errors
/// The database's.
pub async fn readable(conn: &mut PgConnection, spaces: &[Uuid], actor: Actor) -> Result<HashSet<Uuid>, sqlx::Error> {
    Ok(evaluate_all(conn, spaces, actor).await?.into_values().filter(|a| a.can_read).map(|a| a.space).collect())
}

async fn evaluate_all(
    conn: &mut PgConnection,
    ids: &[Uuid],
    actor: Actor,
) -> Result<HashMap<Uuid, SpaceAccess>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let spaces: Vec<Space> = sqlx::query!(
        r#"SELECT s.id, s.club_id, s.read_level, s.read_group_ids, s.write_level, s.write_group_ids,
                  s.archived_at IS NOT NULL AS "archived!", c.status = 'ACTIVE' AS "club_active!", c.current_era
           FROM space.spaces s JOIN club.clubs c ON c.id = s.club_id
           WHERE s.id = ANY($1)"#,
        ids
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|r| Space {
        id: r.id,
        club: r.club_id,
        read: (r.read_level, r.read_group_ids),
        write: (r.write_level, r.write_group_ids),
        archived: r.archived,
        club_active: r.club_active,
        current_era: r.current_era,
    })
    .collect();
    let clubs: Vec<Uuid> = spaces.iter().map(|s| s.club).collect::<HashSet<_>>().into_iter().collect();
    let held = held(conn, actor.user, &clubs).await?;
    let named: Vec<Uuid> = spaces
        .iter()
        .flat_map(|s| s.read.1.iter().chain(&s.write.1))
        .copied()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let groups = groups_of(conn, actor.user, &named).await?;
    let none = Held::default();
    Ok(spaces
        .iter()
        .map(|s| {
            let held = held.get(&s.club).unwrap_or(&none);
            (s.id, evaluate(s, actor, held, &groups))
        })
        .collect())
}

fn evaluate(space: &Space, actor: Actor, held: &Held, groups: &HashSet<Uuid>) -> SpaceAccess {
    let passes = |rule: Rule<'_>| match rule.level {
        "PUBLIC" => true,
        "CLUB_MEMBERS" => held.member,
        "GROUPS" => rule.groups.iter().any(|g| groups.contains(g)),
        _ => false,
    };
    let bypass = held.has(actor, "SPACE_ACCESS_ALL");
    let sees_archived = actor.admin || held.owner || held.has(actor, "SPACE_MANAGE");
    let can_read =
        (bypass || passes(Rule { level: &space.read.0, groups: &space.read.1 })) && (!space.archived || sees_archived);
    let writable = space.club_active && !space.archived;
    let can_write =
        writable && (bypass || (can_read && passes(Rule { level: &space.write.0, groups: &space.write.1 })));
    let can_moderate = writable && can_read && held.has(actor, "CONTENT_MODERATE");
    SpaceAccess { space: space.id, club: space.club, current_era: space.current_era, can_read, can_write, can_moderate }
}

/// What someone holds in each of these clubs, through active memberships.
async fn held(conn: &mut PgConnection, user: Uuid, clubs: &[Uuid]) -> Result<HashMap<Uuid, Held>, sqlx::Error> {
    if clubs.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query!(
        r#"SELECT m.club_id, r.system_role AS "system_role?", r.permissions AS "permissions?"
           FROM membership.memberships m
           LEFT JOIN membership.membership_roles mr ON mr.membership_id = m.id
           LEFT JOIN membership.club_roles r ON r.id = mr.role_id
           WHERE m.user_id = $1 AND m.status = 'ACTIVE' AND m.club_id = ANY($2)"#,
        user,
        clubs
    )
    .fetch_all(conn)
    .await?;
    let mut held: HashMap<Uuid, Held> = HashMap::new();
    for r in rows {
        let h = held.entry(r.club_id).or_default();
        h.member = true;
        h.owner |= r.system_role.as_deref() == Some("OWNER");
        h.permissions.extend(r.permissions.unwrap_or_default());
    }
    Ok(held)
}

/// Of these groups, those the person is in.
async fn groups_of(conn: &mut PgConnection, user: Uuid, groups: &[Uuid]) -> Result<HashSet<Uuid>, sqlx::Error> {
    if groups.is_empty() {
        return Ok(HashSet::new());
    }
    let found = sqlx::query_scalar!(
        "SELECT group_id FROM groups.group_members WHERE user_id = $1 AND group_id = ANY($2)",
        user,
        groups
    )
    .fetch_all(conn)
    .await?;
    Ok(found.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn space(read: &str, read_groups: Vec<Uuid>, archived: bool) -> Space {
        Space {
            id: Uuid::nil(),
            club: Uuid::nil(),
            read: (read.to_owned(), read_groups),
            write: ("CLUB_MEMBERS".to_owned(), vec![]),
            archived,
            club_active: true,
            current_era: 1,
        }
    }

    fn person(admin: bool) -> Actor {
        Actor { user: Uuid::from_u128(7), admin }
    }

    fn member(permissions: &[&str]) -> Held {
        Held { member: true, owner: false, permissions: permissions.iter().map(|p| (*p).to_owned()).collect() }
    }

    #[test]
    fn read_rules_are_java_s() {
        let g = Uuid::from_u128(1);
        let none = HashSet::new();
        let in_g = HashSet::from([g]);
        let outsider = Held::default();
        assert!(evaluate(&space("PUBLIC", vec![], false), person(false), &outsider, &none).can_read);
        assert!(!evaluate(&space("CLUB_MEMBERS", vec![], false), person(false), &outsider, &none).can_read);
        assert!(evaluate(&space("CLUB_MEMBERS", vec![], false), person(false), &member(&[]), &none).can_read);
        assert!(!evaluate(&space("GROUPS", vec![g], false), person(false), &member(&[]), &none).can_read);
        assert!(evaluate(&space("GROUPS", vec![g], false), person(false), &member(&[]), &in_g).can_read);
        // A GROUPS rule without groups lets no one in, but SPACE_ACCESS_ALL and administrators pass every rule.
        assert!(!evaluate(&space("GROUPS", vec![], false), person(false), &member(&[]), &in_g).can_read);
        assert!(
            evaluate(&space("GROUPS", vec![], false), person(false), &member(&["SPACE_ACCESS_ALL"]), &none).can_read
        );
        assert!(evaluate(&space("GROUPS", vec![], false), person(true), &outsider, &none).can_read);
    }

    #[test]
    fn archived_spaces_are_for_owners_managers_and_administrators() {
        let none = HashSet::new();
        let archived = space("PUBLIC", vec![], true);
        assert!(!evaluate(&archived, person(false), &member(&[]), &none).can_read);
        assert!(evaluate(&archived, person(false), &member(&["SPACE_MANAGE"]), &none).can_read);
        let owner = Held { member: true, owner: true, permissions: HashSet::new() };
        let seen = evaluate(&archived, person(false), &owner, &none);
        assert!(seen.can_read && !seen.can_write && !seen.can_moderate, "archived: read-only");
        assert!(evaluate(&archived, person(true), &Held::default(), &none).can_read);
    }

    #[test]
    fn writing_needs_an_active_club_and_both_rules() {
        let none = HashSet::new();
        let mut s = space("PUBLIC", vec![], false);
        assert!(!evaluate(&s, person(false), &Held::default(), &none).can_write, "the write rule is CLUB_MEMBERS");
        assert!(evaluate(&s, person(false), &member(&[]), &none).can_write);
        assert!(evaluate(&s, person(false), &member(&["CONTENT_MODERATE"]), &none).can_moderate);
        s.club_active = false;
        assert!(!evaluate(&s, person(false), &member(&["SPACE_ACCESS_ALL"]), &none).can_write);
    }
}
