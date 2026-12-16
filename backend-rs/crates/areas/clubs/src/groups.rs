//! Groups (#596 slice C; Java's `ClubGroupService` and `CampusGroupService`). A club's groups: members (and admins) see
//! them, `GROUP_MANAGE` in an active club changes them, only active members can be in them (BR-13), and (#1519) a
//! group behind a space's rules is changed only by someone the space's rules already let in. Campus groups: everyone
//! lists them for access rules; admins keep the manual ones (the admin crate's routes, which audit), the 42 sync keeps
//! the synced ones (`GROUP_SYNCED`). Deleting a group takes it out of every space rule that named it.

use std::collections::{HashMap, HashSet};

use domain::problem::Problem;
use identity::UserSummary;
use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Actor;
use crate::roles;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    ClubNotFound,
    ClubNotActive(String),
    PermissionDenied,
    MembersOnly,
    NotFound,
    /// The club's (`club`) or the campus's wording.
    NameTaken {
        campus: bool,
    },
    NameRequired,
    /// The group's name.
    GivesMoreThanYouHave(String),
    NotAMember,
    Synced,
    UserNotFound,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        let (status, code, detail): (u16, &str, String) = match self {
            Self::ClubNotFound => (404, "CLUB_NOT_FOUND", "This club isn't available.".into()),
            Self::ClubNotActive(status) => (422, "CLUB_NOT_ACTIVE", format!("This club is {status} and is read-only.")),
            Self::PermissionDenied => {
                (403, "PERMISSION_DENIED", "You need the club's Manage groups permission (GROUP_MANAGE).".into())
            }
            Self::MembersOnly => (403, "MEMBERS_ONLY", "Only members can see the club's groups.".into()),
            Self::NotFound => (404, "GROUP_NOT_FOUND", "This group isn't available.".into()),
            Self::NameTaken { campus: false } => {
                (409, "GROUP_NAME_TAKEN", "A group with this name already exists.".into())
            }
            Self::NameTaken { campus: true } => {
                (409, "GROUP_NAME_TAKEN", "A campus group with this name already exists.".into())
            }
            Self::NameRequired => (400, "GROUP_NAME_REQUIRED", "A group needs a name.".into()),
            Self::GivesMoreThanYouHave(name) => (
                403,
                "GROUP_GIVES_MORE_THAN_YOU_HAVE",
                format!(
                    "{name} opens spaces you can't see, so only an owner or someone who can see every space it opens can change it."
                ),
            ),
            Self::NotAMember => (422, "NOT_A_MEMBER", "Only members of the club can be in its groups.".into()),
            Self::Synced => (422, "GROUP_SYNCED", "This group is synchronised from 42 and cannot be edited.".into()),
            Self::UserNotFound => (422, "USER_NOT_FOUND", "We couldn't find that person.".into()),
        };
        Problem::new(status, code, detail)
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl From<Refusal> for Error {
    fn from(r: Refusal) -> Self {
        Self::Refused(r)
    }
}

/// A club group in the settings and the access-rule picker (Java's `ClubGroupView`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClubGroupView {
    pub id: Uuid,
    pub name: String,
    pub slug: String,
    pub description: Option<String>,
    pub member_count: i64,
    /// #1367 (R2C-21): the viewer is in it.
    pub mine: bool,
    /// #1519: the viewer may change it.
    pub can_edit: bool,
}

/// A campus group (Java's `CampusGroupView`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CampusGroupView {
    pub id: Uuid,
    pub name: String,
    pub slug: String,
    pub description: Option<String>,
    pub synced: bool,
    pub member_count: i64,
}

/// Someone in a group, and since when.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupMemberView {
    pub user: UserSummary,
    #[serde(with = "platform::instant")]
    pub added_at: OffsetDateTime,
}

struct Group {
    id: Uuid,
    name: String,
    slug: String,
    description: Option<String>,
    source: String,
}

/// Java's `String.trim`.
fn java_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c <= ' ')
}

/// Java's `blankToNull`: blank is none, else trimmed.
fn blank_to_none(s: Option<&str>) -> Option<String> {
    s.filter(|d| !d.trim().is_empty()).map(|d| java_trim(d).to_owned())
}

/// "Board" → "board", then "board-2", "board-3"… (Java's `uniqueSlug`); `prefix` and `max` for campus groups.
fn base_slug(name: &str, prefix: &str, max: usize) -> String {
    let slug = slug_of(name);
    let base = if slug.is_empty() { "group".to_owned() } else { slug.chars().take(max).collect() };
    format!("{prefix}{base}")
}

/// Java's slug: lower case, runs of anything but a-z and 0-9 as one "-", none at either end.
fn slug_of(name: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for c in name.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if dash && !out.is_empty() {
                out.push('-');
            }
            dash = false;
            out.push(c);
        } else {
            dash = true;
        }
    }
    out
}

fn micros(now: OffsetDateTime) -> OffsetDateTime {
    now.replace_nanosecond(now.nanosecond() / 1000 * 1000).unwrap_or(now)
}

async fn counts(conn: &mut PgConnection, groups: &[Uuid]) -> Result<HashMap<Uuid, i64>, sqlx::Error> {
    Ok(sqlx::query!(
        r#"SELECT group_id, count(*) AS "n!" FROM groups.group_members WHERE group_id = ANY($1) GROUP BY group_id"#,
        groups
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|r| (r.group_id, r.n))
    .collect())
}

async fn members_of(conn: &mut PgConnection, group: Uuid) -> Result<Vec<GroupMemberView>, sqlx::Error> {
    let rows =
        sqlx::query!("SELECT user_id, added_at FROM groups.group_members WHERE group_id = $1 ORDER BY added_at", group)
            .fetch_all(&mut *conn)
            .await?;
    let ids: Vec<Uuid> = rows.iter().map(|r| r.user_id).collect();
    let people = identity::summaries(&mut *conn, &ids).await?;
    let mut out: Vec<GroupMemberView> = rows
        .into_iter()
        .filter_map(|r| people.get(&r.user_id).map(|u| GroupMemberView { user: u.clone(), added_at: r.added_at }))
        .collect();
    out.sort_by_key(|m| m.user.display_name.to_lowercase()); // Java's CASE_INSENSITIVE_ORDER
    Ok(out)
}

async fn require_manage(conn: &mut PgConnection, club: Uuid, actor: Actor) -> Result<(), Error> {
    let found = crate::find(&mut *conn, club).await?.ok_or(Refusal::ClubNotFound)?;
    if !found.is_active() {
        return Err(Refusal::ClubNotActive(found.status).into());
    }
    if !roles::permissions_of(conn, club, actor).await?.has("GROUP_MANAGE") {
        return Err(Refusal::PermissionDenied.into());
    }
    Ok(())
}

async fn require_member(conn: &mut PgConnection, club: Uuid, actor: Actor) -> Result<(), Error> {
    if actor.admin || crate::is_active_member(&mut *conn, club, actor.user).await? {
        Ok(())
    } else {
        Err(Refusal::MembersOnly.into())
    }
}

async fn load_club_group(conn: &mut PgConnection, club: Uuid, id: Uuid) -> Result<Group, Error> {
    sqlx::query_as!(
        Group,
        "SELECT id, name, slug, description, source FROM groups.groups WHERE id = $1 AND scope = 'CLUB' AND club_id = $2",
        id,
        club
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| Refusal::NotFound.into())
}

/// #1519 (Java's `holdsWhatItGives`): owners and admins; otherwise, every space of the club whose rules name the group
/// lets this person in already (its read rule, and its write rule when the group is in it), whatever the space's or
/// club's state. `SPACE_ACCESS_ALL` lets them in everywhere.
///
/// # Errors
/// The database's.
pub async fn holds_what_it_gives(
    conn: &mut PgConnection,
    club: Uuid,
    group: Uuid,
    actor: Actor,
) -> Result<bool, sqlx::Error> {
    if actor.admin || roles::is_owner(conn, club, actor.user).await? {
        return Ok(true);
    }
    if roles::permissions_of(conn, club, actor).await?.has("SPACE_ACCESS_ALL") {
        return Ok(true);
    }
    let spaces = sqlx::query!(
        "SELECT read_level, read_group_ids, write_level, write_group_ids FROM space.spaces
         WHERE club_id = $1 AND ($2 = ANY(read_group_ids) OR $2 = ANY(write_group_ids))",
        club,
        group
    )
    .fetch_all(&mut *conn)
    .await?;
    if spaces.is_empty() {
        return Ok(true);
    }
    let member = crate::is_active_member(&mut *conn, club, actor.user).await?;
    let mine: HashSet<Uuid> =
        sqlx::query_scalar!("SELECT group_id FROM groups.group_members WHERE user_id = $1", actor.user)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
    let passes = |level: &str, groups: &[Uuid]| match level {
        "PUBLIC" => true,
        "CLUB_MEMBERS" => member,
        "GROUPS" => member && groups.iter().any(|g| mine.contains(g)),
        _ => false,
    };
    Ok(spaces.iter().all(|s| {
        let in_write = s.write_group_ids.contains(&group);
        passes(&s.read_level, &s.read_group_ids) && (!in_write || passes(&s.write_level, &s.write_group_ids))
    }))
}

async fn require_what_it_gives(conn: &mut PgConnection, club: Uuid, group: &Group, actor: Actor) -> Result<(), Error> {
    if holds_what_it_gives(conn, club, group.id, actor).await? {
        Ok(())
    } else {
        Err(Refusal::GivesMoreThanYouHave(group.name.clone()).into())
    }
}

async fn club_names_taken(
    conn: &mut PgConnection,
    club: Uuid,
    name: &str,
    except: Option<Uuid>,
) -> Result<bool, sqlx::Error> {
    let names = sqlx::query!("SELECT id, name FROM groups.groups WHERE scope = 'CLUB' AND club_id = $1", club)
        .fetch_all(&mut *conn)
        .await?;
    Ok(names.iter().any(|g| Some(g.id) != except && g.name.to_lowercase() == name.to_lowercase()))
}

/// A club's groups, by name, with their member counts.
///
/// # Errors
/// `MEMBERS_ONLY`; the database's.
pub async fn list(conn: &mut PgConnection, actor: Actor, club: Uuid) -> Result<Vec<ClubGroupView>, Error> {
    require_member(conn, club, actor).await?;
    let found = sqlx::query_as!(
        Group,
        "SELECT id, name, slug, description, source FROM groups.groups WHERE scope = 'CLUB' AND club_id = $1 ORDER BY name",
        club
    )
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = found.iter().map(|g| g.id).collect();
    let counts = counts(conn, &ids).await?;
    let mine: HashSet<Uuid> = sqlx::query_scalar!(
        "SELECT group_id FROM groups.group_members WHERE user_id = $1 AND group_id = ANY($2)",
        actor.user,
        &ids
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    let manages = has(conn, club, actor, "GROUP_MANAGE").await?;
    let mut out = Vec::new();
    for g in found {
        let can_edit = manages && holds_what_it_gives(conn, club, g.id, actor).await?;
        out.push(ClubGroupView {
            id: g.id,
            member_count: counts.get(&g.id).copied().unwrap_or(0),
            mine: mine.contains(&g.id),
            can_edit,
            name: g.name,
            slug: g.slug,
            description: g.description,
        });
    }
    Ok(out)
}

async fn has(conn: &mut PgConnection, club: Uuid, actor: Actor, permission: &str) -> Result<bool, sqlx::Error> {
    Ok(roles::permissions_of(conn, club, actor).await?.has(permission))
}

/// A new club group.
///
/// # Errors
/// As Java's `ClubGroupService.create`; the database's.
pub async fn create(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    name: &str,
    description: Option<&str>,
    now: OffsetDateTime,
) -> Result<ClubGroupView, Error> {
    require_manage(conn, club, actor).await?;
    let name = java_trim(name);
    if club_names_taken(conn, club, name, None).await? {
        return Err(Refusal::NameTaken { campus: false }.into());
    }
    let base = base_slug(name, "", 70);
    let mut slug = base.clone();
    let mut n = 2;
    while sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM groups.groups WHERE scope = 'CLUB' AND club_id = $1 AND slug = $2) AS "taken!""#,
        club,
        slug
    )
    .fetch_one(&mut *conn)
    .await?
    {
        slug = format!("{base}-{n}");
        n += 1;
    }
    let id = Uuid::new_v4();
    let description = blank_to_none(description);
    sqlx::query!(
        "INSERT INTO groups.groups (id, scope, club_id, name, slug, description, source, created_by, created_at)
         VALUES ($1, 'CLUB', $2, $3, $4, $5, 'MANUAL', $6, $7)",
        id,
        club,
        name,
        slug,
        description,
        actor.user,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    Ok(ClubGroupView { id, name: name.to_owned(), slug, description, member_count: 0, mine: false, can_edit: true })
}

/// Renames or redescribes a club group: whatever is present changes. A blank description changes nothing (Java's
/// `describe` after `blankToNull`).
///
/// # Errors
/// As Java's `ClubGroupService.update`; the database's.
pub async fn update(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    id: Uuid,
    name: Option<&str>,
    description: Option<&str>,
) -> Result<ClubGroupView, Error> {
    require_manage(conn, club, actor).await?;
    let group = load_club_group(conn, club, id).await?;
    let name = name.map(java_trim);
    if let Some(name) = name
        && club_names_taken(conn, club, name, Some(id)).await?
    {
        return Err(Refusal::NameTaken { campus: false }.into());
    }
    let description = blank_to_none(description);
    sqlx::query!(
        "UPDATE groups.groups SET name = COALESCE($2, name), description = COALESCE($3, description),
                version = version + 1
         WHERE id = $1",
        id,
        name,
        description
    )
    .execute(&mut *conn)
    .await?;
    let count = counts(conn, &[id]).await?.get(&id).copied().unwrap_or(0);
    let mine = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM groups.group_members WHERE group_id = $1 AND user_id = $2) AS "mine!""#,
        id,
        actor.user
    )
    .fetch_one(&mut *conn)
    .await?;
    let can_edit = holds_what_it_gives(conn, club, id, actor).await?;
    Ok(ClubGroupView {
        id,
        name: name.map_or(group.name, str::to_owned),
        slug: group.slug,
        description: description.or(group.description),
        member_count: count,
        mine,
        can_edit,
    })
}

/// A deleted group leaves every space rule that named it; a `GROUPS` rule left without groups lets nobody in until a
/// manager picks others (Java's `GroupDeletedListener`).
async fn leave_rules(conn: &mut PgConnection, group: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE space.spaces SET read_group_ids = array_remove(read_group_ids, $1),
                write_group_ids = array_remove(write_group_ids, $1), version = version + 1
         WHERE $1 = ANY(read_group_ids) OR $1 = ANY(write_group_ids)",
        group
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Deletes a club group (its members go with it).
///
/// # Errors
/// As Java's `ClubGroupService.delete`; the database's.
pub async fn delete(conn: &mut PgConnection, actor: Actor, club: Uuid, id: Uuid) -> Result<(), Error> {
    require_manage(conn, club, actor).await?;
    let group = load_club_group(conn, club, id).await?;
    require_what_it_gives(conn, club, &group, actor).await?;
    sqlx::query!("DELETE FROM groups.groups WHERE id = $1", id).execute(&mut *conn).await?;
    leave_rules(conn, id).await?;
    Ok(())
}

/// A club group's members, by name.
///
/// # Errors
/// `MEMBERS_ONLY`, `GROUP_NOT_FOUND`; the database's.
pub async fn members(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    id: Uuid,
) -> Result<Vec<GroupMemberView>, Error> {
    require_member(conn, club, actor).await?;
    load_club_group(conn, club, id).await?;
    Ok(members_of(conn, id).await?)
}

/// Adds a member to a club group (someone already in it changes nothing).
///
/// # Errors
/// As Java's `ClubGroupService.addMember`; the database's.
pub async fn add_member(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    id: Uuid,
    user: Uuid,
    now: OffsetDateTime,
) -> Result<(), Error> {
    require_manage(conn, club, actor).await?;
    let group = load_club_group(conn, club, id).await?;
    require_what_it_gives(conn, club, &group, actor).await?;
    if !crate::is_active_member(&mut *conn, club, user).await? {
        return Err(Refusal::NotAMember.into());
    }
    insert_member(conn, id, user, actor.user, now).await?;
    Ok(())
}

async fn insert_member(
    conn: &mut PgConnection,
    group: Uuid,
    user: Uuid,
    by: Uuid,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "INSERT INTO groups.group_members (group_id, user_id, added_by, added_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING",
        group,
        user,
        by,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Takes someone out of a club group; someone else needs to be below you (BR-14b).
///
/// # Errors
/// As Java's `ClubGroupService.removeMember`; `MEMBER_ABOVE_YOU` comes as roles' refusal; the database's.
pub async fn remove_member(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    id: Uuid,
    user: Uuid,
) -> Result<(), RemoveError> {
    require_manage(conn, club, actor).await.map_err(RemoveError::Groups)?;
    let group = load_club_group(conn, club, id).await.map_err(RemoveError::Groups)?;
    require_what_it_gives(conn, club, &group, actor).await.map_err(RemoveError::Groups)?;
    if user != actor.user {
        roles::ensure_not_above(conn, club, actor, user).await.map_err(RemoveError::Roles)?;
    }
    sqlx::query!("DELETE FROM groups.group_members WHERE group_id = $1 AND user_id = $2", id, user)
        .execute(&mut *conn)
        .await
        .map_err(|e| RemoveError::Groups(e.into()))?;
    Ok(())
}

/// Removing a member can be refused by groups or by roles (`MEMBER_ABOVE_YOU`).
#[derive(Debug)]
pub enum RemoveError {
    Groups(Error),
    Roles(roles::Error),
}

// Campus groups.

async fn load_campus(conn: &mut PgConnection, id: Uuid) -> Result<Group, Error> {
    sqlx::query_as!(
        Group,
        "SELECT id, name, slug, description, source FROM groups.groups WHERE id = $1 AND scope = 'CAMPUS'",
        id
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| Refusal::NotFound.into())
}

async fn load_manual(conn: &mut PgConnection, id: Uuid) -> Result<Group, Error> {
    let group = load_campus(conn, id).await?;
    if group.source == "SYNCED" { Err(Refusal::Synced.into()) } else { Ok(group) }
}

async fn campus_name_taken(conn: &mut PgConnection, name: &str, except: Option<Uuid>) -> Result<bool, sqlx::Error> {
    let names = sqlx::query!("SELECT id, name FROM groups.groups WHERE scope = 'CAMPUS'").fetch_all(&mut *conn).await?;
    Ok(names.iter().any(|g| Some(g.id) != except && g.name.to_lowercase() == name.to_lowercase()))
}

fn campus_view(g: Group, count: i64) -> CampusGroupView {
    CampusGroupView {
        id: g.id,
        synced: g.source == "SYNCED",
        name: g.name,
        slug: g.slug,
        description: g.description,
        member_count: count,
    }
}

/// Every campus group, by name, with their member counts (anyone signed in: the access-rule picker).
///
/// # Errors
/// The database's.
pub async fn campus_list(conn: &mut PgConnection) -> Result<Vec<CampusGroupView>, sqlx::Error> {
    let found = sqlx::query_as!(
        Group,
        "SELECT id, name, slug, description, source FROM groups.groups WHERE scope = 'CAMPUS' ORDER BY name"
    )
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = found.iter().map(|g| g.id).collect();
    let counts = counts(conn, &ids).await?;
    Ok(found
        .into_iter()
        .map(|g| {
            let n = counts.get(&g.id).copied().unwrap_or(0);
            campus_view(g, n)
        })
        .collect())
}

/// A new manual campus group ("Tutors" → "manual-tutors": never a slug the 42 sync could need).
///
/// # Errors
/// `GROUP_NAME_TAKEN`; the database's.
pub async fn campus_create(
    conn: &mut PgConnection,
    admin: Uuid,
    name: &str,
    description: Option<&str>,
    now: OffsetDateTime,
) -> Result<CampusGroupView, Error> {
    let name = java_trim(name);
    if campus_name_taken(conn, name, None).await? {
        return Err(Refusal::NameTaken { campus: true }.into());
    }
    let base = base_slug(name, "manual-", 60);
    let mut slug = base.clone();
    let mut n = 2;
    while sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM groups.groups WHERE scope = 'CAMPUS' AND slug = $1) AS "taken!""#,
        slug
    )
    .fetch_one(&mut *conn)
    .await?
    {
        slug = format!("{base}-{n}");
        n += 1;
    }
    let id = Uuid::new_v4();
    let description = blank_to_none(description);
    sqlx::query!(
        "INSERT INTO groups.groups (id, scope, name, slug, description, source, created_by, created_at)
         VALUES ($1, 'CAMPUS', $2, $3, $4, 'MANUAL', $5, $6)",
        id,
        name,
        slug,
        description,
        admin,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    Ok(CampusGroupView { id, name: name.to_owned(), slug, description, synced: false, member_count: 0 })
}

/// Renames or redescribes a manual campus group.
///
/// # Errors
/// `GROUP_NOT_FOUND`, `GROUP_SYNCED`, `GROUP_NAME_TAKEN`; the database's.
pub async fn campus_update(
    conn: &mut PgConnection,
    id: Uuid,
    name: Option<&str>,
    description: Option<&str>,
) -> Result<CampusGroupView, Error> {
    load_manual(conn, id).await?;
    let name = name.map(java_trim);
    if let Some(name) = name
        && campus_name_taken(conn, name, Some(id)).await?
    {
        return Err(Refusal::NameTaken { campus: true }.into());
    }
    sqlx::query!(
        "UPDATE groups.groups SET name = COALESCE($2, name), description = COALESCE($3, description),
                version = version + 1
         WHERE id = $1",
        id,
        name,
        blank_to_none(description)
    )
    .execute(&mut *conn)
    .await?;
    let group = load_campus(conn, id).await?;
    let n = counts(conn, &[id]).await?.get(&id).copied().unwrap_or(0);
    Ok(campus_view(group, n))
}

/// What a deleted campus group was, for the audit log (#1251, R9A-7): its name and its members' logins.
#[derive(Debug, Clone)]
pub struct Deleted {
    pub name: String,
    pub members: Vec<String>,
}

/// Deletes a manual campus group; its members go with it, and it leaves every space rule.
///
/// # Errors
/// `GROUP_NOT_FOUND`, `GROUP_SYNCED`; the database's.
pub async fn campus_delete(conn: &mut PgConnection, id: Uuid) -> Result<Deleted, Error> {
    let group = load_manual(conn, id).await?;
    let ids: Vec<Uuid> =
        sqlx::query_scalar!("SELECT user_id FROM groups.group_members WHERE group_id = $1 ORDER BY added_at", id)
            .fetch_all(&mut *conn)
            .await?;
    let people = identity::summaries(&mut *conn, &ids).await?;
    let logins = ids.iter().filter_map(|i| people.get(i).map(|u| u.login.clone())).collect();
    sqlx::query!("DELETE FROM groups.groups WHERE id = $1", id).execute(&mut *conn).await?;
    leave_rules(conn, id).await?;
    Ok(Deleted { name: group.name, members: logins })
}

/// A campus group's members, by name.
///
/// # Errors
/// `GROUP_NOT_FOUND`; the database's.
pub async fn campus_members(conn: &mut PgConnection, id: Uuid) -> Result<Vec<GroupMemberView>, Error> {
    load_campus(conn, id).await?;
    Ok(members_of(conn, id).await?)
}

/// Adds anyone with an account to a manual campus group.
///
/// # Errors
/// `GROUP_NOT_FOUND`, `GROUP_SYNCED`, `USER_NOT_FOUND`; the database's.
pub async fn campus_add(
    conn: &mut PgConnection,
    admin: Uuid,
    id: Uuid,
    user: Uuid,
    now: OffsetDateTime,
) -> Result<(), Error> {
    load_manual(conn, id).await?;
    if identity::summaries(&mut *conn, &[user]).await?.is_empty() {
        return Err(Refusal::UserNotFound.into());
    }
    insert_member(conn, id, user, admin, now).await?;
    Ok(())
}

/// Takes someone out of a manual campus group.
///
/// # Errors
/// `GROUP_NOT_FOUND`, `GROUP_SYNCED`; the database's.
pub async fn campus_remove(conn: &mut PgConnection, id: Uuid, user: Uuid) -> Result<(), Error> {
    load_manual(conn, id).await?;
    sqlx::query!("DELETE FROM groups.group_members WHERE group_id = $1 AND user_id = $2", id, user)
        .execute(&mut *conn)
        .await?;
    Ok(())
}
