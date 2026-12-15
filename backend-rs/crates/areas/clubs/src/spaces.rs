//! Who may read, post and moderate in a space: Java's `SpaceAccessEvaluator`, read-only over the `space`, `membership`
//! and `groups` tables, for the areas that ask it (calendar from E61-S07). Java's rules, in order:
//! - a space's read rule is `PUBLIC` (anyone signed in), `CLUB_MEMBERS` (the club's active members) or `GROUPS` (the
//!   club's active members who are in any of its groups: a rule only narrows who reads among members, #1082; a
//!   `GROUPS` rule without groups lets no one in);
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
#[allow(clippy::struct_excessive_bools)] // Java's record, answer for answer
pub struct SpaceAccess {
    pub space: Uuid,
    pub club: Uuid,
    /// The club's current era: what's made now belongs to it.
    pub current_era: i32,
    pub can_read: bool,
    pub can_write: bool,
    pub can_moderate: bool,
    /// Administrators, the club's owners and `SPACE_MANAGE` see what was archived (E47-S03).
    pub sees_archived: bool,
    /// The read rule lets them in (or `SPACE_ACCESS_ALL`), archived or not (Java's `passesReadRule`).
    pub passes_read_rule: bool,
    /// #1119: the club is public, or they're a member or an administrator. When it isn't, the space doesn't exist for
    /// them: [`access`] and [`channel`] answer None, so a hidden club's space can't be told from a missing one.
    pub shown: bool,
}

/// A channel's kind (Java's `ChannelType`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChannelKind {
    Forum,
    Chat,
}

impl ChannelKind {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Forum => "FORUM",
            Self::Chat => "CHAT",
        }
    }
}

/// The answer to "what may this person do in this channel?" (Java's `ChannelAccess`): its space's access, narrowed by
/// the channel's own archival. An archived channel is read only by those who see archived spaces, and written by no
/// one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChannelAccess {
    pub channel: Uuid,
    /// "FORUM" or "CHAT", as stored.
    pub kind: String,
    pub space: Uuid,
    pub club: Uuid,
    pub current_era: i32,
    pub can_read: bool,
    pub can_write: bool,
    pub can_moderate: bool,
}

impl ChannelAccess {
    #[must_use]
    pub fn is(&self, kind: ChannelKind) -> bool {
        self.kind == kind.as_str()
    }

    /// BR-15: content of earlier eras is read-only.
    #[must_use]
    pub fn is_current_era(&self, era: i32) -> bool {
        era == self.current_era
    }
}

/// The access of one channel; None when there's no such channel or space (Java's `CHANNEL_NOT_FOUND`,
/// `SPACE_NOT_FOUND`: the channel's space always exists).
///
/// # Errors
/// The database's.
pub async fn channel(
    conn: &mut PgConnection,
    channel: Uuid,
    actor: Actor,
) -> Result<Option<ChannelAccess>, sqlx::Error> {
    let Some(row) = sqlx::query!(
        r#"SELECT space_id, type AS kind, archived_at IS NOT NULL AS "archived!" FROM space.channels WHERE id = $1"#,
        channel
    )
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(None);
    };
    // a hidden club's channel is no channel (access answers None for its space)
    let Some(space) = access(conn, row.space_id, actor).await? else {
        return Ok(None);
    };
    Ok(Some(narrowed(channel, row.kind, row.archived, &space)))
}

/// A space's access narrowed by its channel's own archival: an archived channel is read only by those who see
/// archived things, and written and moderated by no one.
fn narrowed(channel: Uuid, kind: String, archived: bool, space: &SpaceAccess) -> ChannelAccess {
    let can_read = space.can_read && (!archived || space.sees_archived);
    ChannelAccess {
        channel,
        kind,
        space: space.space,
        club: space.club,
        current_era: space.current_era,
        can_read,
        can_write: can_read && space.can_write && !archived,
        can_moderate: can_read && space.can_moderate && !archived,
    }
}

/// The access of each of these channels, with one evaluation of their spaces; a channel that doesn't exist, or whose
/// club hides it from them (#1119), is left out.
///
/// # Errors
/// The database's.
pub async fn channels(
    conn: &mut PgConnection,
    ids: &[Uuid],
    actor: Actor,
) -> Result<HashMap<Uuid, ChannelAccess>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query!(
        r#"SELECT id, space_id, type AS kind, archived_at IS NOT NULL AS "archived!" FROM space.channels
           WHERE id = ANY($1)"#,
        ids
    )
    .fetch_all(&mut *conn)
    .await?;
    let spaces: Vec<Uuid> = rows.iter().map(|r| r.space_id).collect::<HashSet<_>>().into_iter().collect();
    let access = evaluate_all(conn, &spaces, actor).await?;
    Ok(rows
        .into_iter()
        .filter_map(|r| {
            let space = access.get(&r.space_id).filter(|a| a.shown)?; // a hidden club's channel is left out too
            Some((r.id, narrowed(r.id, r.kind, r.archived, space)))
        })
        .collect())
}

/// The club's channels of this kind this person can read (Java's `readableChannels`): an archived channel only for
/// those who see archived things (#1078).
///
/// # Errors
/// The database's.
pub async fn readable_channels(
    conn: &mut PgConnection,
    club: Uuid,
    actor: Actor,
    kind: ChannelKind,
) -> Result<HashSet<Uuid>, sqlx::Error> {
    let ids: Vec<Uuid> = sqlx::query_scalar!(
        "SELECT c.id FROM space.channels c JOIN space.spaces s ON s.id = c.space_id
         WHERE s.club_id = $1 AND c.type = $2",
        club,
        kind.as_str()
    )
    .fetch_all(&mut *conn)
    .await?;
    // #1078: the channel's own archival counts, not only its space's.
    Ok(channels(conn, &ids, actor).await?.into_values().filter(|c| c.can_read).map(|c| c.channel).collect())
}

/// The permissions someone holds in a club through an active membership's roles.
#[derive(Debug, Clone, Default)]
struct Held {
    member: bool,
    owner: bool,
    /// #1142: blocked from the club, so nothing there is writable to them, whatever the space's rule.
    blocked: bool,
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
    /// Active or archived: its existence isn't a secret (#1119).
    club_public: bool,
    current_era: i32,
}

/// The access of one space; None when there's no such space, or none for them: a club that isn't public hides its
/// spaces from anyone but its members and administrators (#1119; Java's `SPACE_NOT_FOUND` either way).
///
/// # Errors
/// The database's.
pub async fn access(conn: &mut PgConnection, space: Uuid, actor: Actor) -> Result<Option<SpaceAccess>, sqlx::Error> {
    Ok(evaluate_all(conn, &[space], actor).await?.remove(&space).filter(|a| a.shown))
}

/// Of these spaces, those this person can read (Java's `filterReadableSpaces`). Unknown ids are left out.
///
/// # Errors
/// The database's.
pub async fn readable(conn: &mut PgConnection, spaces: &[Uuid], actor: Actor) -> Result<HashSet<Uuid>, sqlx::Error> {
    Ok(evaluate_all(conn, spaces, actor).await?.into_values().filter(|a| a.can_read).map(|a| a.space).collect())
}

/// Each of these spaces' access, by id (unknown ids are left out).
///
/// # Errors
/// The database's.
pub async fn evaluate_many(
    conn: &mut PgConnection,
    ids: &[Uuid],
    actor: Actor,
) -> Result<HashMap<Uuid, SpaceAccess>, sqlx::Error> {
    evaluate_all(conn, ids, actor).await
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
                  s.archived_at IS NOT NULL AS "archived!", c.status = 'ACTIVE' AS "club_active!", c.current_era,
                  c.status IN ('ACTIVE', 'ARCHIVED') AS "club_public!"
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
        club_public: r.club_public,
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
        "GROUPS" => held.member && rule.groups.iter().any(|g| groups.contains(g)),
        _ => false,
    };
    // #1119's rule for every space (the code review's 1.5.0 Must): a club that isn't public (waiting, rejected, hidden)
    // is known only to its members and administrators; to anyone else its spaces read as no such space, PUBLIC or not
    let shown = actor.admin || space.club_public || held.member;
    let bypass = held.has(actor, "SPACE_ACCESS_ALL");
    let sees_archived = actor.admin || held.owner || held.has(actor, "SPACE_MANAGE");
    let passes_read_rule = shown && (bypass || passes(Rule { level: &space.read.0, groups: &space.read.1 }));
    let can_read = passes_read_rule && (!space.archived || sees_archived);
    let writable = space.club_active && !space.archived && !held.blocked;
    let can_write =
        writable && (bypass || (can_read && passes(Rule { level: &space.write.0, groups: &space.write.1 })));
    let can_moderate = writable && can_read && held.has(actor, "CONTENT_MODERATE");
    SpaceAccess {
        space: space.id,
        club: space.club,
        current_era: space.current_era,
        can_read,
        can_write,
        can_moderate,
        sees_archived,
        passes_read_rule,
        shown,
    }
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
    .fetch_all(&mut *conn)
    .await?;
    let mut held: HashMap<Uuid, Held> = HashMap::new();
    let blocked = sqlx::query_scalar!(
        "SELECT club_id FROM membership.club_blocks WHERE user_id = $1 AND club_id = ANY($2)",
        user,
        clubs
    )
    .fetch_all(&mut *conn)
    .await?;
    for club in blocked {
        held.entry(club).or_default().blocked = true;
    }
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
            club_public: true,
            current_era: 1,
        }
    }

    fn person(admin: bool) -> Actor {
        Actor { user: Uuid::from_u128(7), admin }
    }

    fn member(permissions: &[&str]) -> Held {
        Held {
            member: true,
            owner: false,
            blocked: false,
            permissions: permissions.iter().map(|p| (*p).to_owned()).collect(),
        }
    }

    /// #1142 (#493): someone blocked from the club still reads its public spaces, but writes nowhere in it.
    #[test]
    fn a_club_block_leaves_public_spaces_readable_and_nothing_writable() {
        let none = HashSet::new();
        let mut open = space("PUBLIC", vec![], false);
        open.write = ("PUBLIC".to_owned(), vec![]);
        let blocked = Held { blocked: true, ..Held::default() };
        assert!(evaluate(&open, person(false), &Held::default(), &none).can_write, "public write: anyone logged in");
        let seen = evaluate(&open, person(false), &blocked, &none);
        assert!(seen.can_read && !seen.can_write, "blocked: reads, can't write");
    }

    /// #1119's rule for every space (the code review's 1.5.0 Must): a club waiting for approval, rejected or hidden is
    /// known only to its members and administrators: its PUBLIC spaces are no one else's to read.
    #[test]
    fn a_club_that_isnt_public_keeps_even_its_public_spaces_to_members() {
        let none = HashSet::new();
        let mut waiting = space("PUBLIC", vec![], false);
        waiting.club_active = false;
        waiting.club_public = false;
        let outsider = evaluate(&waiting, person(false), &Held::default(), &none);
        assert!(!outsider.can_read && !outsider.passes_read_rule && !outsider.can_write, "{outsider:?}");
        assert!(!outsider.shown, "to an outsider it doesn't exist: access() answers None");
        assert!(evaluate(&waiting, person(false), &member(&[]), &none).shown);
        assert!(evaluate(&waiting, person(false), &member(&[]), &none).can_read, "its members read it");
        assert!(evaluate(&waiting, person(true), &Held::default(), &none).can_read, "administrators do");
        // an archived club is public: anyone reads its PUBLIC spaces
        let mut archived = space("PUBLIC", vec![], false);
        archived.club_active = false;
        assert!(evaluate(&archived, person(false), &Held::default(), &none).can_read);
        assert!(evaluate(&archived, person(false), &Held::default(), &none).shown);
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
        // #1082: a campus group doesn't let someone who isn't in the club in.
        assert!(!evaluate(&space("GROUPS", vec![g], false), person(false), &outsider, &in_g).can_read);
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
        let owner = Held { member: true, owner: true, ..Held::default() };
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
