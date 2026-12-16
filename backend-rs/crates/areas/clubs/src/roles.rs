//! Club roles (#596 slice C; Java's `RoleService`, `RoleController`, `ClubRole`, `MemberRank`, `PermissionCatalog`).
//! `ROLE_MANAGE` in an active club for every change, and never beyond your own permissions (BR-14). U-299 A: a role
//! someone makes, changes or hands out stays strictly below their own level (every permission it has, and at least
//! one more); owners and administrators are above every role. The Owner role is immutable and never assignable here;
//! system roles keep their names and can't be deleted (BR-10). Java's codes, words and order.

use std::collections::{BTreeSet, HashMap, HashSet};

use domain::problem::Problem;
use platform::realtime::{self, Push};
use serde::Serialize;
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Actor;

/// Every club permission, in Java's `ClubPermission` order (owners and administrators hold them all).
pub const ALL: [&str; 11] = [
    "CLUB_SETTINGS_MANAGE",
    "MEMBER_APPROVE",
    "MEMBER_REMOVE",
    "ROLE_MANAGE",
    "GROUP_MANAGE",
    "SPACE_MANAGE",
    "SPACE_ACCESS_ALL",
    "CONTENT_MODERATE",
    "EVENT_MANAGE",
    "GOALS_MANAGE",
    "EMOJI_MANAGE",
];

/// Where a role change is pushed (#1367, R2C-7): the person's open screens refetch what they may do.
pub const QUEUE: &str = "/queue/membership";
pub const CHANGED: &str = "membership.changed";

/// One permission with the words the role editor shows (`GET /api/permissions`).
#[derive(Debug, Clone, Serialize)]
pub struct PermissionInfo {
    pub code: &'static str,
    pub label: &'static str,
    pub description: &'static str,
}

/// Java's `PermissionCatalog.entries()`, word for word.
#[must_use]
pub fn catalog() -> Vec<PermissionInfo> {
    let entry = |code, label, description| PermissionInfo { code, label, description };
    vec![
        entry("CLUB_SETTINGS_MANAGE", "Edit the club", "Change the profile, the images and how people join."),
        entry("MEMBER_APPROVE", "Approve members", "Accept or decline join requests."),
        entry("MEMBER_REMOVE", "Remove members", "Remove members who aren't owners."),
        entry("ROLE_MANAGE", "Manage roles", "Create roles and give them to members, within your own permissions."),
        entry("GROUP_MANAGE", "Manage groups", "Create groups and choose who is in them."),
        entry("SPACE_MANAGE", "Manage spaces", "Create spaces and channels, and decide who can read and write."),
        entry("SPACE_ACCESS_ALL", "See every space", "Read and write in every space, whatever its rules."),
        entry(
            "CONTENT_MODERATE",
            "Moderate",
            "Remove and pin posts, comments and chat messages in channels you can read.",
        ),
        entry("EVENT_MANAGE", "Manage events", "Schedule, edit and cancel club events."),
        entry("GOALS_MANAGE", "Manage goals", "Start, edit, feature and archive the club's goals."),
        entry("EMOJI_MANAGE", "Manage emoji", "Add and remove the club's custom emoji."),
    ]
}

/// Why roles said no: Java's codes, statuses and words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    ClubNotFound,
    ClubNotActive(String),
    PermissionDenied,
    MembersOnly,
    RoleNotFound,
    RoleNameTaken,
    RoleIncomplete,
    /// Each of BR-10's three sentences.
    SystemRoleImmutable(&'static str),
    PermissionEscalation,
    /// The role's name.
    RoleNotBelowYou(String),
    /// The role's name.
    RoleWouldEqualYou(String),
    /// The member's name, or "them".
    MemberWouldEqualYou(String),
    MemberNotFound,
    /// The second sentence names the member; the first doesn't.
    MemberAboveYou(Option<String>),
    RoleNotAssignable,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        let (status, code, detail): (u16, &str, String) = match self {
            Self::ClubNotFound => (404, "CLUB_NOT_FOUND", "This club isn't available.".into()),
            Self::ClubNotActive(status) => (422, "CLUB_NOT_ACTIVE", format!("This club is {status} and is read-only.")),
            Self::PermissionDenied => {
                (403, "PERMISSION_DENIED", "You need the club's Manage roles permission (ROLE_MANAGE).".into())
            }
            Self::MembersOnly => (403, "MEMBERS_ONLY", "Only members can see the club's roles.".into()),
            Self::RoleNotFound => (404, "ROLE_NOT_FOUND", "This role isn't available.".into()),
            Self::RoleNameTaken => (409, "ROLE_NAME_TAKEN", "A role with this name already exists.".into()),
            Self::RoleIncomplete => (400, "ROLE_INCOMPLETE", "A new role needs a name and its permissions.".into()),
            Self::SystemRoleImmutable(why) => (422, "SYSTEM_ROLE_IMMUTABLE", (*why).into()),
            Self::PermissionEscalation => {
                (403, "PERMISSION_ESCALATION", "You can only give powers you have yourself.".into())
            }
            Self::RoleNotBelowYou(role) => {
                (403, "ROLE_NOT_BELOW_YOU", format!("{role} has every power you have, so only an owner can change it."))
            }
            Self::RoleWouldEqualYou(role) => (
                403,
                "ROLE_WOULD_EQUAL_YOU",
                format!("{role} would have every power you have, so only an owner can do that."),
            ),
            Self::MemberWouldEqualYou(who) => (
                403,
                "MEMBER_WOULD_EQUAL_YOU",
                format!("That would give {who} every power you have, so only an owner can do that."),
            ),
            Self::MemberNotFound => (404, "MEMBER_NOT_FOUND", "This person is not a member of the club.".into()),
            Self::MemberAboveYou(None) => {
                (403, "MEMBER_ABOVE_YOU", "You can only act on members whose permissions you also have.".into())
            }
            Self::MemberAboveYou(Some(who)) => (
                403,
                "MEMBER_ABOVE_YOU",
                format!("{who} has the same powers as you, so only an owner can change their roles or remove them."),
            ),
            Self::RoleNotAssignable => {
                (422, "ROLE_NOT_ASSIGNABLE", "Only the club's custom roles can be given here.".into())
            }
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

/// A role as the role editor shows it (Java's `ClubRoleView`). `canAct` (U-299 A): whether the viewer's rank lets
/// them change it; `ROLE_MANAGE` is checked apart.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleView {
    pub id: Uuid,
    pub name: String,
    pub color: Option<String>,
    pub system: bool,
    pub owner: bool,
    pub permissions: Vec<&'static str>,
    pub member_count: i64,
    pub can_act: bool,
}

#[derive(Debug, Clone)]
struct Role {
    id: Uuid,
    name: String,
    color: Option<String>,
    system: Option<String>,
    permissions: Vec<String>,
    position: i32,
}

impl Role {
    fn is_owner(&self) -> bool {
        self.system.as_deref() == Some("OWNER")
    }

    fn is_member(&self) -> bool {
        self.system.as_deref() == Some("MEMBER")
    }

    fn is_system(&self) -> bool {
        self.system.is_some()
    }

    /// BR-10: Owner always has every permission, whatever is stored.
    fn effective(&self) -> Perms {
        if self.is_owner() { Perms::all() } else { Perms::of(self.permissions.iter().map(String::as_str)) }
    }
}

/// A set of permissions, kept in Java's enum order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Perms(BTreeSet<usize>);

impl Perms {
    #[must_use]
    pub fn all() -> Self {
        Self((0..ALL.len()).collect())
    }

    /// The known ones of these names (an unknown name is no permission, as Java's enum would refuse it on the way in).
    pub fn of<'a>(names: impl IntoIterator<Item = &'a str>) -> Self {
        Self(names.into_iter().filter_map(|n| ALL.iter().position(|p| *p == n)).collect())
    }

    /// Whether this permission is among them.
    #[must_use]
    pub fn has(&self, name: &str) -> bool {
        ALL.iter().position(|p| *p == name).is_some_and(|i| self.0.contains(&i))
    }

    fn extend(&mut self, other: &Self) {
        self.0.extend(other.0.iter().copied());
    }

    fn covers(&self, other: &Self) -> bool {
        other.0.is_subset(&self.0)
    }

    /// U-299 A: every permission of `theirs`, and at least one more.
    #[must_use]
    pub fn strictly_more(&self, theirs: &Self) -> bool {
        self.covers(theirs) && !theirs.covers(self)
    }

    fn names(&self) -> Vec<&'static str> {
        self.0.iter().map(|i| ALL[*i]).collect()
    }

    /// Stored as Java stores them: names, sorted.
    fn stored(&self) -> Vec<String> {
        let mut names: Vec<String> = self.names().into_iter().map(str::to_owned).collect();
        names.sort();
        names
    }
}

async fn roles_of(conn: &mut PgConnection, club: Uuid) -> Result<Vec<Role>, sqlx::Error> {
    sqlx::query_as!(
        Role,
        r#"SELECT id, name, color, system_role AS system, permissions, position FROM membership.club_roles
           WHERE club_id = $1 ORDER BY position, id"#,
        club
    )
    .fetch_all(&mut *conn)
    .await
}

/// The roles someone holds in the club through an active membership.
async fn held(conn: &mut PgConnection, club: Uuid, user: Uuid) -> Result<Vec<Role>, sqlx::Error> {
    sqlx::query_as!(
        Role,
        r#"SELECT r.id, r.name, r.color, r.system_role AS system, r.permissions, r.position
           FROM membership.club_roles r
           JOIN membership.membership_roles mr ON mr.role_id = r.id
           JOIN membership.memberships m ON m.id = mr.membership_id
           WHERE m.club_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE'"#,
        club,
        user
    )
    .fetch_all(&mut *conn)
    .await
}

/// Everything a person's roles give them in the club; administrators hold every permission (R-08).
///
/// # Errors
/// The database's.
pub async fn permissions_of(conn: &mut PgConnection, club: Uuid, actor: Actor) -> Result<Perms, sqlx::Error> {
    if actor.admin {
        return Ok(Perms::all());
    }
    Ok(roles_perms(&held(conn, club, actor.user).await?))
}

fn roles_perms(roles: &[Role]) -> Perms {
    let mut all = Perms::default();
    for r in roles {
        all.extend(&r.effective());
    }
    all
}

/// Whether someone holds the Owner role in the club.
///
/// # Errors
/// The database's.
pub async fn is_owner(conn: &mut PgConnection, club: Uuid, user: Uuid) -> Result<bool, sqlx::Error> {
    Ok(held(conn, club, user).await?.iter().any(Role::is_owner))
}

/// A person as Java's `UserSummary.displayName` names them (their display name, or their login).
async fn display_name(conn: &mut PgConnection, user: Uuid) -> Result<Option<String>, sqlx::Error> {
    let found = sqlx::query!(r#"SELECT handle, display_name FROM identity.users WHERE id = $1"#, user)
        .fetch_optional(&mut *conn)
        .await?;
    Ok(found.map(|u| if u.display_name.trim().is_empty() { u.handle } else { u.display_name }))
}

/// #1070 (LM-4, Java's `MembershipNotificationListener` on `MemberRolesChanged`): a member whose roles someone else
/// changed is told which, "You now have the Moderator role in Robot Lab" or "You no longer have…"; nothing for one's
/// own change, nor when nothing changed.
async fn tell_roles_changed(
    conn: &mut PgConnection,
    club: Uuid,
    user: Uuid,
    by: Uuid,
    gained: &[String],
    lost: &[String],
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    if (gained.is_empty() && lost.is_empty()) || user == by {
        return Ok(());
    }
    let Some(found) = crate::find(&mut *conn, club).await? else { return Ok(()) };
    let title = if gained.is_empty() {
        format!("You no longer have {} in {}", role_words(lost), found.name)
    } else {
        format!("You now have {} in {}", role_words(gained), found.name)
    };
    // the people rule (display name, else @login); an account that's gone isn't named at all
    let body = match sqlx::query!("SELECT handle, display_name FROM identity.users WHERE id = $1", by)
        .fetch_optional(&mut *conn)
        .await?
    {
        Some(u) if !u.display_name.trim().is_empty() => format!("{} changed your roles.", u.display_name),
        Some(u) => format!("@{} changed your roles.", u.handle),
        None => "Your roles were changed.".to_owned(),
    };
    let millis = now.unix_timestamp_nanos() / 1_000_000;
    let request = json!({
        "draft": {
            "type": "CLUB_ROLES_CHANGED", "title": title, "body": body, "link": format!("/c/{}", found.slug),
            "data": { "clubId": club }, "dedupKey": format!("CLUB_ROLES_CHANGED:{club}:{user}:{millis}"),
        },
        "recipients": [user],
        "actorId": serde_json::Value::Null,
        "throughBusy": false,
    });
    platform::outbox::append(conn, platform::outbox::Target::Rust, "notify.requested", &request).await.map(|_| ())
}

/// The design lead: "the Moderator role", "the Moderator and Event lead roles", "the A, B and C roles", as the club
/// wrote them.
fn role_words(names: &[String]) -> String {
    match names {
        [one] => format!("the {one} role"),
        [rest @ .., last] => format!("the {} and {last} roles", rest.join(", ")),
        [] => String::new(),
    }
}

/// Java's `ClubAuthorization.require(club, actor, ROLE_MANAGE)`.
async fn require_manage(conn: &mut PgConnection, club: Uuid, actor: Actor) -> Result<(), Error> {
    let found = crate::find(&mut *conn, club).await?.ok_or(Refusal::ClubNotFound)?;
    if !found.is_active() {
        return Err(Refusal::ClubNotActive(found.status).into());
    }
    if !permissions_of(conn, club, actor).await?.covers(&Perms::of(["ROLE_MANAGE"])) {
        return Err(Refusal::PermissionDenied.into());
    }
    Ok(())
}

/// Owners and administrators are above every role and every member.
async fn above_all(conn: &mut PgConnection, club: Uuid, actor: Actor) -> Result<bool, sqlx::Error> {
    Ok(actor.admin || is_owner(conn, club, actor.user).await?)
}

/// BR-14b, U-299 A (Java's `MemberRank.ensureNotAbove`): acting on another member needs every permission they hold and
/// at least one more. Yourself, owners and administrators pass.
///
/// # Errors
/// `MEMBER_ABOVE_YOU`; the database's.
pub async fn ensure_not_above(conn: &mut PgConnection, club: Uuid, actor: Actor, user: Uuid) -> Result<(), Error> {
    if actor.user == user || above_all(conn, club, actor).await? {
        return Ok(());
    }
    let mine = permissions_of(conn, club, actor).await?;
    let theirs = roles_perms(&held(conn, club, user).await?);
    if !mine.covers(&theirs) {
        return Err(Refusal::MemberAboveYou(None).into());
    }
    if !mine.strictly_more(&theirs) {
        let who = display_name(conn, user).await?.unwrap_or_else(|| "This member".to_owned());
        return Err(Refusal::MemberAboveYou(Some(who)).into());
    }
    Ok(())
}

async fn count_holders(conn: &mut PgConnection, club: Uuid, role: Uuid) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM membership.memberships m JOIN membership.membership_roles mr ON mr.membership_id = m.id
           WHERE m.club_id = $1 AND m.status = 'ACTIVE' AND mr.role_id = $2"#,
        club,
        role
    )
    .fetch_one(&mut *conn)
    .await
}

async fn holders(conn: &mut PgConnection, club: Uuid, role: Uuid) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT m.user_id FROM membership.memberships m JOIN membership.membership_roles mr ON mr.membership_id = m.id
         WHERE m.club_id = $1 AND m.status = 'ACTIVE' AND mr.role_id = $2",
        club,
        role
    )
    .fetch_all(&mut *conn)
    .await
}

async fn view(conn: &mut PgConnection, club: Uuid, actor: Actor, r: &Role) -> Result<RoleView, sqlx::Error> {
    let can_act = !r.is_owner()
        && (above_all(conn, club, actor).await?
            || permissions_of(conn, club, actor).await?.strictly_more(&r.effective()));
    Ok(RoleView {
        id: r.id,
        name: r.name.clone(),
        color: r.color.clone(),
        system: r.is_system(),
        owner: r.is_owner(),
        permissions: r.effective().names(),
        member_count: count_holders(conn, club, r.id).await?,
        can_act,
    })
}

async fn push_changed(conn: &mut PgConnection, club: Uuid, people: &[Uuid]) -> Result<(), sqlx::Error> {
    for person in people {
        realtime::queue(&mut *conn, &Push::to_user(*person, QUEUE, CHANGED, json!({ "clubId": club }))).await?;
    }
    Ok(())
}

/// Members (and administrators) see the club's roles, by position: Owner, custom roles, Member.
///
/// # Errors
/// `MEMBERS_ONLY`; the database's.
pub async fn list(conn: &mut PgConnection, actor: Actor, club: Uuid) -> Result<Vec<RoleView>, Error> {
    if !actor.admin && !crate::is_active_member(&mut *conn, club, actor.user).await? {
        return Err(Refusal::MembersOnly.into());
    }
    let mut out = Vec::new();
    for r in roles_of(conn, club).await? {
        out.push(view(conn, club, actor, &r).await?);
    }
    Ok(out)
}

/// BR-14: owners and administrators hold every permission, so they're never stopped here.
async fn ensure_no_escalation(conn: &mut PgConnection, club: Uuid, actor: Actor, asked: &Perms) -> Result<(), Error> {
    if permissions_of(conn, club, actor).await?.covers(asked) {
        Ok(())
    } else {
        Err(Refusal::PermissionEscalation.into())
    }
}

/// U-299 A: a role someone makes or changes stays below their own level.
async fn ensure_made_below_you(
    conn: &mut PgConnection,
    club: Uuid,
    actor: Actor,
    name: &str,
    asked: &Perms,
) -> Result<(), Error> {
    if above_all(conn, club, actor).await? || permissions_of(conn, club, actor).await?.strictly_more(asked) {
        Ok(())
    } else {
        Err(Refusal::RoleWouldEqualYou(name.to_owned()).into())
    }
}

/// U-299 A: `ROLE_MANAGE` changes or deletes only roles strictly below one's own.
async fn ensure_below_you(conn: &mut PgConnection, club: Uuid, actor: Actor, role: &Role) -> Result<(), Error> {
    if above_all(conn, club, actor).await? {
        return Ok(());
    }
    let mine = permissions_of(conn, club, actor).await?;
    if !mine.covers(&role.effective()) {
        return Err(Refusal::PermissionEscalation.into());
    }
    if !mine.strictly_more(&role.effective()) {
        return Err(Refusal::RoleNotBelowYou(role.name.clone()).into());
    }
    Ok(())
}

/// #525 (U-299 A): a role's new permissions, with each holder's other roles, leave nobody but you level with you.
async fn ensure_holders_stay_below_you(
    conn: &mut PgConnection,
    club: Uuid,
    actor: Actor,
    role: &Role,
    asked: &Perms,
) -> Result<(), Error> {
    if above_all(conn, club, actor).await? {
        return Ok(());
    }
    let by_id: HashMap<Uuid, Role> = roles_of(conn, club).await?.into_iter().map(|r| (r.id, r)).collect();
    let pairs = sqlx::query!(
        r#"SELECT m.user_id, mr2.role_id FROM membership.memberships m
           JOIN membership.membership_roles mr ON mr.membership_id = m.id AND mr.role_id = $2
           JOIN membership.membership_roles mr2 ON mr2.membership_id = m.id
           WHERE m.club_id = $1 AND m.status = 'ACTIVE'"#,
        club,
        role.id
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut after: HashMap<Uuid, Perms> = HashMap::new();
    let mut owners: HashSet<Uuid> = HashSet::new();
    for p in pairs {
        if p.user_id == actor.user {
            continue; // your own roles: ensure_made_below_you
        }
        let theirs = after.entry(p.user_id).or_default();
        if p.role_id == role.id {
            theirs.extend(asked);
        } else if let Some(other) = by_id.get(&p.role_id) {
            theirs.extend(&other.effective());
            if other.is_owner() {
                owners.insert(p.user_id);
            }
        }
    }
    let mine = permissions_of(conn, club, actor).await?;
    let mut people: Vec<(&Uuid, &Perms)> = after.iter().collect();
    people.sort_by_key(|(id, _)| **id);
    for (holder, theirs) in people {
        if !owners.contains(holder) && !mine.strictly_more(theirs) {
            let who = display_name(conn, *holder).await?.unwrap_or_else(|| "them".to_owned());
            return Err(Refusal::MemberWouldEqualYou(who).into());
        }
    }
    Ok(())
}

fn name_free(existing: &[Role], name: &str, except: Option<Uuid>) -> Result<(), Error> {
    let taken = existing.iter().any(|r| Some(r.id) != except && r.name.to_lowercase() == name.to_lowercase());
    if taken { Err(Refusal::RoleNameTaken.into()) } else { Ok(()) }
}

async fn load(conn: &mut PgConnection, club: Uuid, id: Uuid) -> Result<Role, Error> {
    roles_of(conn, club).await?.into_iter().find(|r| r.id == id).ok_or_else(|| Refusal::RoleNotFound.into())
}

/// Java's `String.trim`.
fn java_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c <= ' ')
}

/// A new custom role, after the club's others (before Member).
///
/// # Errors
/// As Java's `RoleService.create`, in its order; the database's.
pub async fn create(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    name: &str,
    color: Option<&str>,
    permissions: &Perms,
    now: OffsetDateTime,
) -> Result<RoleView, Error> {
    require_manage(conn, club, actor).await?;
    ensure_no_escalation(conn, club, actor, permissions).await?;
    let name = java_trim(name);
    ensure_made_below_you(conn, club, actor, name, permissions).await?;
    let existing = roles_of(conn, club).await?;
    name_free(&existing, name, None)?;
    let position = existing.iter().filter(|r| !r.is_member()).map(|r| r.position).max().unwrap_or(0) + 1;
    let id = Uuid::new_v4();
    sqlx::query!(
        "INSERT INTO membership.club_roles (id, club_id, name, color, permissions, position, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
        id,
        club,
        name,
        color,
        &permissions.stored(),
        position,
        now.replace_nanosecond(now.nanosecond() / 1000 * 1000).unwrap_or(now)
    )
    .execute(&mut *conn)
    .await?;
    let role = load(conn, club, id).await?;
    Ok(view(conn, club, actor, &role).await?)
}

/// A role's change: name and color for custom roles only, permissions for any but Owner (absent: kept).
#[derive(Debug, Clone, Default)]
pub struct Change {
    pub name: Option<String>,
    pub color: Option<String>,
    pub permissions: Option<Perms>,
}

/// Changes a role.
///
/// # Errors
/// As Java's `RoleService.update`, in its order; the database's.
pub async fn update(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    id: Uuid,
    change: &Change,
) -> Result<RoleView, Error> {
    require_manage(conn, club, actor).await?;
    let role = load(conn, club, id).await?;
    ensure_below_you(conn, club, actor, &role).await?;
    if let Some(name) = change.name.as_deref().map(java_trim)
        && (name != role.name || change.color != role.color)
    {
        name_free(&roles_of(conn, club).await?, name, Some(id))?;
        if role.is_system() {
            return Err(Refusal::SystemRoleImmutable("System roles cannot be renamed.").into());
        }
        sqlx::query!(
            "UPDATE membership.club_roles SET name = $2, color = $3, version = version + 1 WHERE id = $1",
            id,
            name,
            change.color
        )
        .execute(&mut *conn)
        .await?;
    }
    if let Some(asked) = &change.permissions {
        ensure_no_escalation(conn, club, actor, asked).await?;
        let name = change.name.as_deref().map_or(role.name.as_str(), java_trim).to_owned();
        ensure_made_below_you(conn, club, actor, &name, asked).await?;
        ensure_holders_stay_below_you(conn, club, actor, &role, asked).await?;
        if role.is_owner() {
            return Err(Refusal::SystemRoleImmutable("The Owner role always has every permission.").into());
        }
        let changed = *asked != role.effective();
        sqlx::query!(
            "UPDATE membership.club_roles SET permissions = $2, version = version + 1 WHERE id = $1",
            id,
            &asked.stored()
        )
        .execute(&mut *conn)
        .await?;
        if changed {
            // #1367 (R2C-7): its holders refetch what they may do
            let people = holders(conn, club, id).await?;
            push_changed(conn, club, &people).await?;
        }
    }
    let role = load(conn, club, id).await?;
    Ok(view(conn, club, actor, &role).await?)
}

/// Deletes a custom role: whoever held it loses it, and each is told (#1367, R2C-16).
///
/// # Errors
/// As Java's `RoleService.delete`, in its order; the database's.
pub async fn delete(conn: &mut PgConnection, actor: Actor, club: Uuid, id: Uuid) -> Result<(), Error> {
    require_manage(conn, club, actor).await?;
    let role = load(conn, club, id).await?;
    if role.is_system() {
        return Err(Refusal::SystemRoleImmutable("System roles cannot be deleted.").into());
    }
    ensure_below_you(conn, club, actor, &role).await?;
    let people = holders(conn, club, id).await?;
    sqlx::query!("DELETE FROM membership.membership_roles WHERE role_id = $1", id).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM membership.club_roles WHERE id = $1", id).execute(&mut *conn).await?;
    push_changed(conn, club, &people).await?;
    let now = OffsetDateTime::now_utc();
    for person in &people {
        tell_roles_changed(conn, club, *person, actor.user, &[], std::slice::from_ref(&role.name), now).await?;
    }
    Ok(())
}

/// A member's custom roles become exactly `roles`; their Owner and Member roles stay. You need every permission they
/// already hold (BR-14b) and every permission of the roles you add (BR-14). The member's roles after, all of them.
///
/// # Errors
/// As Java's `RoleService.assign`, in its order; the database's.
pub async fn assign<S: std::hash::BuildHasher>(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    user: Uuid,
    roles: &HashSet<Uuid, S>,
) -> Result<Vec<Uuid>, Error> {
    require_manage(conn, club, actor).await?;
    let membership = sqlx::query_scalar!(
        "SELECT id FROM membership.memberships WHERE club_id = $1 AND user_id = $2 AND status = 'ACTIVE'",
        club,
        user
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Refusal::MemberNotFound)?;
    ensure_not_above(conn, club, actor, user).await?;
    let club_roles: HashMap<Uuid, Role> = roles_of(conn, club).await?.into_iter().map(|r| (r.id, r)).collect();
    if !roles.iter().all(|id| club_roles.get(id).is_some_and(|r| !r.is_system())) {
        return Err(Refusal::RoleNotAssignable.into());
    }
    let current: HashSet<Uuid> =
        sqlx::query_scalar!("SELECT role_id FROM membership.membership_roles WHERE membership_id = $1", membership)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
    let mut added = Perms::default();
    for id in roles.iter().filter(|id| !current.contains(id)) {
        added.extend(&club_roles[id].effective());
    }
    ensure_no_escalation(conn, club, actor, &added).await?;
    if user != actor.user && !above_all(conn, club, actor).await? {
        // U-299 A: nobody is made level with the one who gives the roles (their Owner and Member roles stay theirs)
        let mut after = Perms::default();
        for r in current.iter().filter_map(|id| club_roles.get(id)).filter(|r| r.is_system()) {
            after.extend(&r.effective());
        }
        for id in roles {
            after.extend(&club_roles[id].effective());
        }
        if !permissions_of(conn, club, actor).await?.strictly_more(&after) {
            let who = display_name(conn, user).await?.unwrap_or_else(|| "them".to_owned());
            return Err(Refusal::MemberWouldEqualYou(who).into());
        }
    }
    let keep: Vec<Uuid> =
        current.iter().copied().filter(|id| club_roles.get(id).is_some_and(Role::is_system)).collect();
    sqlx::query!(
        "DELETE FROM membership.membership_roles WHERE membership_id = $1 AND NOT (role_id = ANY($2))",
        membership,
        &keep
    )
    .execute(&mut *conn)
    .await?;
    let wanted: Vec<Uuid> = roles.iter().copied().collect();
    sqlx::query!(
        "INSERT INTO membership.membership_roles (membership_id, role_id) SELECT $1, r FROM UNNEST($2::uuid[]) r
         ON CONFLICT DO NOTHING",
        membership,
        &wanted
    )
    .execute(&mut *conn)
    .await?;
    push_changed(conn, club, &[user]).await?;
    // #1070 (LM-4): the custom roles gained and lost, in the club's order
    let custom = roles_of(conn, club).await?.into_iter().filter(|r| !r.is_system());
    let (mut gained, mut lost) = (Vec::new(), Vec::new());
    for r in custom {
        match (current.contains(&r.id), roles.contains(&r.id)) {
            (false, true) => gained.push(r.name),
            (true, false) => lost.push(r.name),
            _ => {}
        }
    }
    tell_roles_changed(conn, club, user, actor.user, &gained, &lost, OffsetDateTime::now_utc()).await?;
    let mut all: Vec<Uuid> = keep.into_iter().chain(wanted).collect();
    all.sort_unstable();
    all.dedup();
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roles_are_named_without_an_article_as_the_club_wrote_them() {
        let n = |v: &[&str]| v.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert_eq!(role_words(&n(&["Moderator"])), "the Moderator role");
        assert_eq!(role_words(&n(&["Moderator", "Event lead"])), "the Moderator and Event lead roles");
        assert_eq!(role_words(&n(&["A", "B", "C"])), "the A, B and C roles");
    }

    #[test]
    fn ranks_are_u299_a() {
        let mine = Perms::of(["ROLE_MANAGE", "MEMBER_REMOVE"]);
        assert!(mine.strictly_more(&Perms::of(["MEMBER_REMOVE"])));
        assert!(!mine.strictly_more(&mine.clone()), "level with me is not below me");
        assert!(!mine.strictly_more(&Perms::of(["EVENT_MANAGE"])), "one I don't have");
        assert_eq!(Perms::all().names(), ALL.to_vec(), "Java's enum order");
        assert_eq!(
            Perms::of(["EMOJI_MANAGE", "CLUB_SETTINGS_MANAGE"]).stored(),
            ["CLUB_SETTINGS_MANAGE", "EMOJI_MANAGE"]
        );
        assert_eq!(catalog().len(), ALL.len());
    }
}
