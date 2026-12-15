//! Spaces and channels (E61 #596 slice A; Java's `SpaceQueryService`, `SpaceService`, `SpaceController` and
//! `ChannelController`): reading the ones a person can read, and managing them with `SPACE_MANAGE` in an active club.
//! Rules name this club's groups or campus groups only (BR-12), and a `GROUPS` rule names at least one. Nothing is
//! deleted: spaces and channels are archived. Slugs never change (they are in URLs). Java's codes, words and order.

use std::collections::{HashMap, HashSet};

use domain::problem::Problem;
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Actor;
use crate::spaces::{self, SpaceAccess};

/// "Busy now" lists at most this many channels (Java's `BUSY_LIMIT`).
pub const BUSY_LIMIT: usize = 5;

/// Why spaces said no: Java's codes, statuses and words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    ClubNotFound,
    /// The club's status, as Java names it (`ARCHIVED`).
    ClubNotActive(String),
    PermissionDenied,
    SpaceNotFound,
    ChannelNotFound,
    SpaceReadDenied,
    ChannelReadDenied,
    SpaceNameTaken,
    ChannelNameTaken,
    EmptyGroupRule,
    GroupNotUsable,
    NameNeedsLetters,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        let (status, code, detail): (u16, &str, String) = match self {
            Self::ClubNotFound => (404, "CLUB_NOT_FOUND", "This club isn't available.".into()),
            Self::ClubNotActive(status) => (422, "CLUB_NOT_ACTIVE", format!("This club is {status} and is read-only.")),
            Self::PermissionDenied => {
                (403, "PERMISSION_DENIED", "You need the club's Manage spaces permission (SPACE_MANAGE).".into())
            }
            Self::SpaceNotFound => (404, "SPACE_NOT_FOUND", "This space isn't available.".into()),
            Self::ChannelNotFound => (404, "CHANNEL_NOT_FOUND", "This channel isn't available.".into()),
            Self::SpaceReadDenied => {
                (403, "SPACE_READ_DENIED", "You don't have access to this space. Ask an owner if you need it.".into())
            }
            Self::ChannelReadDenied => (403, "CHANNEL_READ_DENIED", "You cannot read this channel.".into()),
            Self::SpaceNameTaken => (409, "SPACE_NAME_TAKEN", "A space with this name already exists.".into()),
            Self::ChannelNameTaken => {
                (409, "CHANNEL_NAME_TAKEN", "A channel with this name already exists in this space.".into())
            }
            Self::EmptyGroupRule => (400, "EMPTY_GROUP_RULE", "Choose at least one group.".into()),
            Self::GroupNotUsable => {
                (422, "GROUP_NOT_USABLE", "Spaces can only use this club's groups or campus groups.".into())
            }
            Self::NameNeedsLetters => {
                (400, "NAME_NEEDS_LETTERS", "Use at least one letter or digit in the name.".into())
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
    /// The code review: two people creating (or renaming to) the same name at once both pass the check, and the second
    /// insert meets the unique index; it answers as the check would have, never 500.
    fn from(e: sqlx::Error) -> Self {
        match e.as_database_error().and_then(|d| d.constraint()) {
            Some("ux_spaces_club_slug") => Self::Refused(Refusal::SpaceNameTaken),
            Some("ux_channels_space_slug") => Self::Refused(Refusal::ChannelNameTaken),
            _ => Self::Db(e),
        }
    }
}

impl From<Refusal> for Error {
    fn from(r: Refusal) -> Self {
        Self::Refused(r)
    }
}

/// Who may read or post: `PUBLIC`, `CLUB_MEMBERS`, or `GROUPS` with the groups' ids.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Level {
    Public,
    ClubMembers,
    Groups,
}

impl Level {
    fn as_str(self) -> &'static str {
        match self {
            Self::Public => "PUBLIC",
            Self::ClubMembers => "CLUB_MEMBERS",
            Self::Groups => "GROUPS",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "PUBLIC" => Self::Public,
            "CLUB_MEMBERS" => Self::ClubMembers,
            _ => Self::Groups,
        }
    }
}

/// A rule as asked: `GROUPS` needs groups, the other levels ignore them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rule {
    pub level: Level,
    pub groups: Vec<Uuid>,
}

/// A channel's kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Kind {
    Forum,
    Chat,
}

/// A space the viewer can read, with its channels (Java's `SpaceView`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)] // Java's record
pub struct SpaceView {
    pub id: Uuid,
    pub name: String,
    pub slug: String,
    pub description: Option<String>,
    pub position: i32,
    pub read_level: Level,
    pub read_group_ids: Vec<Uuid>,
    pub write_level: Level,
    pub write_group_ids: Vec<Uuid>,
    pub archived: bool,
    pub can_write: bool,
    pub can_moderate: bool,
    pub channels: Vec<ChannelView>,
}

/// A channel with what the viewer may do in it (Java's `ChannelView`); `currentEra` marks older content read-only.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelView {
    pub id: Uuid,
    pub space_id: Uuid,
    pub space_slug: String,
    pub space_name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub slug: String,
    pub position: i32,
    pub archived: bool,
    pub can_write: bool,
    pub can_moderate: bool,
    pub current_era: i32,
}

/// One row of "Busy now" (E34-S04).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BusyChannel {
    pub channel_id: Uuid,
    pub space_id: Uuid,
    pub space_slug: String,
    pub space_name: String,
    pub channel_slug: String,
    pub name: String,
    pub kind: String,
    pub messages_last_hour: i32,
    pub people_last_hour: i32,
}

/// E47-S03: what an archived channel was, for someone who can't see archived content.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivedChannelNotice {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub space_name: String,
    #[serde(with = "platform::instant")]
    pub archived_at: OffsetDateTime,
}

/// What a new space or channel is called in URLs.
#[derive(Debug, Clone, Serialize)]
pub struct Created {
    pub id: Uuid,
    pub slug: String,
}

struct SpaceRow {
    id: Uuid,
    club_id: Uuid,
    name: String,
    slug: String,
    description: Option<String>,
    position: i32,
    read_level: String,
    read_group_ids: Vec<Uuid>,
    write_level: String,
    write_group_ids: Vec<Uuid>,
    archived_at: Option<OffsetDateTime>,
}

struct ChannelRow {
    id: Uuid,
    space_id: Uuid,
    kind: String,
    name: String,
    slug: String,
    position: i32,
    archived_at: Option<OffsetDateTime>,
}

/// "Board room" → "board-room" (Java's `Space.slugOf`): lower case, runs of anything but a-z and 0-9 as one "-", none
/// at either end.
#[must_use]
pub fn slug_of(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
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

/// Java's `String.trim`: every char up to U+0020 off both ends.
fn java_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c <= ' ')
}

async fn club_of(conn: &mut PgConnection, club: Uuid) -> Result<crate::Club, Error> {
    crate::find(&mut *conn, club).await?.ok_or_else(|| Refusal::ClubNotFound.into())
}

/// Java's `ClubAuthorization.require(club, actor, SPACE_MANAGE)`: an active club, then the permission.
async fn require_manage(conn: &mut PgConnection, club: Uuid, actor: Actor) -> Result<(), Error> {
    let found = club_of(conn, club).await?;
    if !found.is_active() {
        return Err(Refusal::ClubNotActive(found.status).into());
    }
    if !crate::has_permission(&mut *conn, club, actor, crate::Permission::SpaceManage).await? {
        return Err(Refusal::PermissionDenied.into());
    }
    Ok(())
}

async fn spaces_of(conn: &mut PgConnection, club: Uuid) -> Result<Vec<SpaceRow>, sqlx::Error> {
    sqlx::query_as!(
        SpaceRow,
        "SELECT id, club_id, name, slug, description, position, read_level, read_group_ids, write_level, write_group_ids,
                archived_at
         FROM space.spaces WHERE club_id = $1 ORDER BY position, id",
        club
    )
    .fetch_all(&mut *conn)
    .await
}

async fn space_row(conn: &mut PgConnection, id: Uuid) -> Result<Option<SpaceRow>, sqlx::Error> {
    sqlx::query_as!(
        SpaceRow,
        "SELECT id, club_id, name, slug, description, position, read_level, read_group_ids, write_level, write_group_ids,
                archived_at
         FROM space.spaces WHERE id = $1",
        id
    )
    .fetch_optional(&mut *conn)
    .await
}

async fn channels_of(conn: &mut PgConnection, spaces: &[Uuid]) -> Result<Vec<ChannelRow>, sqlx::Error> {
    sqlx::query_as!(
        ChannelRow,
        r#"SELECT id, space_id, type AS kind, name, slug, position, archived_at
           FROM space.channels WHERE space_id = ANY($1) ORDER BY position, id"#,
        spaces
    )
    .fetch_all(&mut *conn)
    .await
}

fn view(space: &SpaceRow, access: &SpaceAccess, channels: &[ChannelRow], include_archived: bool) -> Option<SpaceView> {
    if !access.can_read {
        return None;
    }
    let channels = channels
        .iter()
        .filter(|c| c.space_id == space.id && (include_archived || c.archived_at.is_none()))
        .map(|c| ChannelView {
            id: c.id,
            space_id: space.id,
            space_slug: space.slug.clone(),
            space_name: space.name.clone(),
            kind: c.kind.clone(),
            name: c.name.clone(),
            slug: c.slug.clone(),
            position: c.position,
            archived: c.archived_at.is_some(),
            can_write: access.can_write && c.archived_at.is_none(),
            can_moderate: access.can_moderate && c.archived_at.is_none(),
            current_era: access.current_era,
        })
        .collect();
    Some(SpaceView {
        id: space.id,
        name: space.name.clone(),
        slug: space.slug.clone(),
        description: space.description.clone(),
        position: space.position,
        read_level: Level::parse(&space.read_level),
        read_group_ids: space.read_group_ids.clone(),
        write_level: Level::parse(&space.write_level),
        write_group_ids: space.write_group_ids.clone(),
        archived: space.archived_at.is_some(),
        can_write: access.can_write,
        can_moderate: access.can_moderate,
        channels,
    })
}

/// The club sidebar: the spaces this person reads, in order; archived spaces and channels only when asked for and
/// they see archived things (E47-S03).
///
/// # Errors
/// `CLUB_NOT_FOUND`; the database's.
pub async fn list(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    asked_for_archived: bool,
) -> Result<Vec<SpaceView>, Error> {
    club_of(conn, club).await?;
    let rows = spaces_of(conn, club).await?;
    let ids: Vec<Uuid> = rows.iter().map(|s| s.id).collect();
    let access = spaces::evaluate_many(conn, &ids, actor).await?;
    let include_archived = asked_for_archived && access.values().next().is_some_and(|a| a.sees_archived);
    let channels = channels_of(conn, &ids).await?;
    Ok(rows
        .iter()
        .filter(|s| include_archived || s.archived_at.is_none())
        .filter_map(|s| access.get(&s.id).and_then(|a| view(s, a, &channels, include_archived)))
        .collect())
}

/// One space.
///
/// # Errors
/// `SPACE_NOT_FOUND`, `SPACE_READ_DENIED`; the database's.
pub async fn space(conn: &mut PgConnection, actor: Actor, id: Uuid) -> Result<SpaceView, Error> {
    let access = spaces::access(conn, id, actor).await?.ok_or(Refusal::SpaceNotFound)?;
    if !access.can_read {
        return Err(Refusal::SpaceReadDenied.into());
    }
    let row = space_row(conn, id).await?.ok_or(Refusal::SpaceNotFound)?;
    let channels = channels_of(conn, &[id]).await?;
    view(&row, &access, &channels, access.sees_archived).ok_or_else(|| Refusal::SpaceReadDenied.into())
}

/// One channel: where the forum and chat views start.
///
/// # Errors
/// `CHANNEL_NOT_FOUND`, `CHANNEL_READ_DENIED`; the database's.
pub async fn channel(conn: &mut PgConnection, actor: Actor, id: Uuid) -> Result<ChannelView, Error> {
    let access = spaces::channel(conn, id, actor).await?.ok_or(Refusal::ChannelNotFound)?;
    if !access.can_read {
        return Err(Refusal::ChannelReadDenied.into());
    }
    let c = channels_one(conn, id).await?.ok_or(Refusal::ChannelNotFound)?;
    let space = space_row(conn, c.space_id).await?.ok_or(Refusal::SpaceNotFound)?;
    Ok(ChannelView {
        id: c.id,
        space_id: space.id,
        space_slug: space.slug,
        space_name: space.name,
        kind: c.kind,
        name: c.name,
        slug: c.slug,
        position: c.position,
        archived: c.archived_at.is_some(),
        can_write: access.can_write,
        can_moderate: access.can_moderate,
        current_era: access.current_era,
    })
}

async fn channels_one(conn: &mut PgConnection, id: Uuid) -> Result<Option<ChannelRow>, sqlx::Error> {
    sqlx::query_as!(
        ChannelRow,
        r#"SELECT id, space_id, type AS kind, name, slug, position, archived_at FROM space.channels WHERE id = $1"#,
        id
    )
    .fetch_optional(&mut *conn)
    .await
}

/// E47-S03: a link into an archived channel, for someone who could read it but can't see archived content: what it was
/// and when it was archived, never its content. None when it isn't archived, doesn't exist, or the person couldn't
/// have read it anyway.
///
/// # Errors
/// `CLUB_NOT_FOUND`; the database's.
pub async fn archived_notice(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    space_slug: &str,
    channel_slug: &str,
) -> Result<Option<ArchivedChannelNotice>, Error> {
    club_of(conn, club).await?;
    let rows = spaces_of(conn, club).await?;
    let ids: Vec<Uuid> = rows.iter().filter(|s| s.slug == space_slug).map(|s| s.id).collect();
    let access = spaces::evaluate_many(conn, &ids, actor).await?;
    let channels = channels_of(conn, &ids).await?;
    for space in rows.iter().filter(|s| s.slug == space_slug) {
        if !access.get(&space.id).is_some_and(|a| a.passes_read_rule) {
            continue;
        }
        let found = channels.iter().find(|c| {
            c.space_id == space.id && c.slug == channel_slug && (c.archived_at.is_some() || space.archived_at.is_some())
        });
        if let Some(c) = found {
            let archived_at = c.archived_at.or(space.archived_at).unwrap_or(OffsetDateTime::UNIX_EPOCH);
            return Ok(Some(ArchivedChannelNotice {
                name: c.name.clone(),
                kind: c.kind.clone(),
                space_name: space.name.clone(),
                archived_at,
            }));
        }
    }
    Ok(None)
}

/// "Busy now" (E34-S04): the readable, unarchived channels with activity in the last hour, busiest first (people,
/// then items), at most [`BUSY_LIMIT`]. Chat's messages and the forum's posts and comments, counted here (this crate
/// can't call those areas; their tables are read as Java's `ChannelActivitySource`s do).
///
/// # Errors
/// `CLUB_NOT_FOUND`; the database's.
pub async fn busy(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    now: OffsetDateTime,
) -> Result<Vec<BusyChannel>, Error> {
    let readable: Vec<ChannelView> =
        list(conn, actor, club, false).await?.into_iter().flat_map(|s| s.channels).collect();
    let since = now - time::Duration::hours(1);
    let chats: Vec<Uuid> = readable.iter().filter(|c| c.kind == "CHAT").map(|c| c.id).collect();
    let forums: Vec<Uuid> = readable.iter().filter(|c| c.kind == "FORUM").map(|c| c.id).collect();
    let mut found: HashMap<Uuid, (i32, i32)> = HashMap::new();
    if !chats.is_empty() {
        for r in sqlx::query!(
            r#"SELECT channel_id, count(*) AS "items!", count(DISTINCT author_id) AS "people!" FROM chat.messages
               WHERE channel_id = ANY($1) AND created_at > $2 AND deleted_at IS NULL GROUP BY channel_id"#,
            &chats,
            since
        )
        .fetch_all(&mut *conn)
        .await?
        {
            found.insert(r.channel_id, (count(r.items), count(r.people)));
        }
    }
    if !forums.is_empty() {
        for r in sqlx::query!(
            r#"SELECT channel_id AS "channel_id!", count(*) AS "items!", count(DISTINCT author_id) AS "people!" FROM (
                   SELECT p.channel_id, p.author_id FROM forum.posts p
                   WHERE p.channel_id = ANY($1) AND p.created_at > $2 AND p.status = 'PUBLISHED'
                   UNION ALL
                   SELECT p.channel_id, c.author_id FROM forum.comments c JOIN forum.posts p ON p.id = c.post_id
                   WHERE p.channel_id = ANY($1) AND c.created_at > $2 AND c.deleted_at IS NULL AND p.status = 'PUBLISHED'
               ) activity GROUP BY channel_id"#,
            &forums,
            since
        )
        .fetch_all(&mut *conn)
        .await?
        {
            found.insert(r.channel_id, (count(r.items), count(r.people)));
        }
    }
    let mut busy: Vec<BusyChannel> = readable
        .into_iter()
        .filter_map(|c| {
            found.get(&c.id).map(|&(items, people)| BusyChannel {
                channel_id: c.id,
                space_id: c.space_id,
                space_slug: c.space_slug,
                space_name: c.space_name,
                channel_slug: c.slug,
                name: c.name,
                kind: c.kind,
                messages_last_hour: items,
                people_last_hour: people,
            })
        })
        .collect();
    // Java's comparator: people, then items, both reversed; a stable sort keeps the sidebar's order on ties
    busy.sort_by_key(|b| std::cmp::Reverse((b.people_last_hour, b.messages_last_hour)));
    busy.truncate(BUSY_LIMIT);
    Ok(busy)
}

fn count(n: i64) -> i32 {
    i32::try_from(n).unwrap_or(i32::MAX)
}

/// `SPACE_MANAGE`, and (#1519) reading the space under its current rule: a manager outside a group-only space can't
/// open it to themselves by changing its rule or its channels. An administrator passes (break-glass).
async fn manageable(conn: &mut PgConnection, actor: Actor, space: Uuid) -> Result<SpaceRow, Error> {
    let row = space_row(conn, space).await?.ok_or(Refusal::SpaceNotFound)?;
    require_manage(conn, row.club_id, actor).await?;
    if !actor.admin && !spaces::access(conn, space, actor).await?.is_some_and(|a| a.can_read) {
        return Err(Refusal::SpaceReadDenied.into());
    }
    Ok(row)
}

fn require_slug(name: &str) -> Result<String, Error> {
    let slug = slug_of(java_trim(name));
    if slug.is_empty() { Err(Refusal::NameNeedsLetters.into()) } else { Ok(slug) }
}

/// A rule as stored: `GROUPS` needs at least one group, each this club's or a campus group (BR-12).
async fn stored(conn: &mut PgConnection, club: Uuid, rule: &Rule) -> Result<(Level, Vec<Uuid>), Error> {
    if rule.level != Level::Groups {
        return Ok((rule.level, Vec::new()));
    }
    let ids: Vec<Uuid> = rule.groups.iter().copied().collect::<HashSet<_>>().into_iter().collect();
    if ids.is_empty() {
        return Err(Refusal::EmptyGroupRule.into());
    }
    let usable: i64 = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM groups.groups WHERE id = ANY($1) AND (scope = 'CAMPUS' OR club_id = $2)"#,
        &ids,
        club
    )
    .fetch_one(&mut *conn)
    .await?;
    if usable != i64::try_from(ids.len()).unwrap_or(i64::MAX) {
        return Err(Refusal::GroupNotUsable.into());
    }
    Ok((Level::Groups, ids))
}

/// R-23: a `PUBLIC` write rule under a read rule that isn't public becomes the read rule.
fn normalised(read: (Level, Vec<Uuid>), write: (Level, Vec<Uuid>)) -> ((Level, Vec<Uuid>), (Level, Vec<Uuid>)) {
    if write.0 == Level::Public && read.0 != Level::Public { (read.clone(), read) } else { (read, write) }
}

/// A new space, as asked (validated by its request first).
#[derive(Debug, Clone)]
pub struct NewSpace {
    pub name: String,
    pub description: Option<String>,
    pub read: Rule,
    pub write: Rule,
}

/// A new space at the end of the club's list.
///
/// # Errors
/// `CLUB_NOT_FOUND`, `CLUB_NOT_ACTIVE`, `PERMISSION_DENIED`, `NAME_NEEDS_LETTERS`, `SPACE_NAME_TAKEN`,
/// `EMPTY_GROUP_RULE`, `GROUP_NOT_USABLE`; the database's.
pub async fn create(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    new: &NewSpace,
    now: OffsetDateTime,
) -> Result<Created, Error> {
    let NewSpace { name, description, read, write } = new;
    let (name, description) = (name.as_str(), description.as_deref());
    require_manage(conn, club, actor).await?;
    let existing = spaces_of(conn, club).await?;
    let slug = require_slug(name)?;
    if existing.iter().any(|s| s.slug == slug) {
        return Err(Refusal::SpaceNameTaken.into());
    }
    let position = existing.iter().map(|s| s.position).max().unwrap_or(-1) + 1;
    let read = stored(conn, club, read).await?;
    let write = stored(conn, club, write).await?;
    let ((read_level, read_groups), (write_level, write_groups)) = normalised(read, write);
    let id = Uuid::new_v4();
    let description = description.filter(|d| !d.trim().is_empty()).map(|d| java_trim(d).to_owned());
    sqlx::query!(
        "INSERT INTO space.spaces (id, club_id, name, slug, description, position, read_level, read_group_ids,
                                   write_level, write_group_ids, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
        id,
        club,
        java_trim(name),
        slug,
        description,
        position,
        read_level.as_str(),
        &read_groups,
        write_level.as_str(),
        &write_groups,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    Ok(Created { id, slug })
}

/// What a space's change carries: whatever is present changes; read and write go together (R-23 needs both).
#[derive(Debug, Clone, Default)]
pub struct Change {
    pub name: Option<String>,
    pub description: Option<String>,
    pub position: Option<i32>,
    pub read: Option<Rule>,
    pub write: Option<Rule>,
}

/// Changes a space; then moves it, when a position came.
///
/// # Errors
/// `SPACE_NOT_FOUND`, `CLUB_NOT_ACTIVE`, `PERMISSION_DENIED`, `SPACE_READ_DENIED`, `EMPTY_GROUP_RULE`,
/// `GROUP_NOT_USABLE`; the database's.
pub async fn update(conn: &mut PgConnection, actor: Actor, id: Uuid, change: &Change) -> Result<(), Error> {
    let space = manageable(conn, actor, id).await?;
    let name = change.name.as_deref().map_or(space.name.as_str(), java_trim).to_owned();
    let description = match change.description.as_deref() {
        None => space.description.clone(),
        Some(d) if d.trim().is_empty() => None,
        Some(d) => Some(d.to_owned()),
    };
    let current = |level: &str, groups: &[Uuid]| (Level::parse(level), groups.to_vec());
    let (read, write) = if change.read.is_some() || change.write.is_some() {
        let read = match &change.read {
            Some(r) => stored(conn, space.club_id, r).await?,
            None => current(&space.read_level, &space.read_group_ids),
        };
        let write = match &change.write {
            Some(w) => stored(conn, space.club_id, w).await?,
            None => current(&space.write_level, &space.write_group_ids),
        };
        normalised(read, write)
    } else {
        (current(&space.read_level, &space.read_group_ids), current(&space.write_level, &space.write_group_ids))
    };
    sqlx::query!(
        "UPDATE space.spaces SET name = $2, description = $3, read_level = $4, read_group_ids = $5, write_level = $6,
                write_group_ids = $7, version = version + 1
         WHERE id = $1",
        id,
        name,
        description,
        read.0.as_str(),
        &read.1,
        write.0.as_str(),
        &write.1
    )
    .execute(&mut *conn)
    .await?;
    if let Some(position) = change.position {
        move_space(conn, space.club_id, id, position).await?;
    }
    Ok(())
}

/// Puts the space at that place in the club's list (0 = first); the others shift.
async fn move_space(conn: &mut PgConnection, club: Uuid, id: Uuid, position: i32) -> Result<(), sqlx::Error> {
    let mut ordered: Vec<Uuid> = spaces_of(conn, club).await?.into_iter().map(|s| s.id).filter(|s| *s != id).collect();
    let at = usize::try_from(position.max(0)).unwrap_or(0).min(ordered.len());
    ordered.insert(at, id);
    for (i, space) in ordered.iter().enumerate() {
        sqlx::query!(
            "UPDATE space.spaces SET position = $2, version = version + 1 WHERE id = $1 AND position <> $2",
            space,
            i32::try_from(i).unwrap_or(i32::MAX)
        )
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Archives a space: read-only and hidden by default. Nothing is deleted.
///
/// # Errors
/// As [`update`]; the database's.
pub async fn archive(conn: &mut PgConnection, actor: Actor, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    manageable(conn, actor, id).await?;
    sqlx::query!("UPDATE space.spaces SET archived_at = $2, version = version + 1 WHERE id = $1", id, micros(now))
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// A new channel at the end of its space.
///
/// # Errors
/// As [`update`], `NAME_NEEDS_LETTERS`, `CHANNEL_NAME_TAKEN`; the database's.
pub async fn add_channel(
    conn: &mut PgConnection,
    actor: Actor,
    space: Uuid,
    kind: Kind,
    name: &str,
    now: OffsetDateTime,
) -> Result<Created, Error> {
    manageable(conn, actor, space).await?;
    let slug = require_slug(name)?;
    let existing = channels_of(conn, &[space]).await?;
    if existing.iter().any(|c| c.slug == slug) {
        return Err(Refusal::ChannelNameTaken.into());
    }
    let id = Uuid::new_v4();
    let kind = match kind {
        Kind::Forum => "FORUM",
        Kind::Chat => "CHAT",
    };
    sqlx::query!(
        "INSERT INTO space.channels (id, space_id, type, name, slug, position, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        id,
        space,
        kind,
        java_trim(name),
        slug,
        i32::try_from(existing.len()).unwrap_or(i32::MAX),
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    Ok(Created { id, slug })
}

async fn channel_space(conn: &mut PgConnection, channel: Uuid) -> Result<Uuid, Error> {
    Ok(channels_one(conn, channel).await?.ok_or(Refusal::ChannelNotFound)?.space_id)
}

/// Renames a channel (its slug stays), then moves it, as the request says.
///
/// # Errors
/// `CHANNEL_NOT_FOUND`, then as [`update`]; the database's.
pub async fn change_channel(
    conn: &mut PgConnection,
    actor: Actor,
    channel: Uuid,
    name: Option<&str>,
    position: Option<i32>,
) -> Result<(), Error> {
    if let Some(name) = name {
        let space = channel_space(conn, channel).await?;
        manageable(conn, actor, space).await?;
        sqlx::query!("UPDATE space.channels SET name = $2 WHERE id = $1", channel, java_trim(name))
            .execute(&mut *conn)
            .await?;
    }
    if let Some(position) = position {
        let space = channel_space(conn, channel).await?;
        manageable(conn, actor, space).await?;
        let mut ordered: Vec<Uuid> =
            channels_of(conn, &[space]).await?.into_iter().map(|c| c.id).filter(|c| *c != channel).collect();
        let at = usize::try_from(position.max(0)).unwrap_or(0).min(ordered.len());
        ordered.insert(at, channel);
        for (i, c) in ordered.iter().enumerate() {
            sqlx::query!(
                "UPDATE space.channels SET position = $2 WHERE id = $1 AND position <> $2",
                c,
                i32::try_from(i).unwrap_or(i32::MAX)
            )
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

/// Archives a channel.
///
/// # Errors
/// `CHANNEL_NOT_FOUND`, then as [`update`]; the database's.
pub async fn archive_channel(
    conn: &mut PgConnection,
    actor: Actor,
    channel: Uuid,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let space = channel_space(conn, channel).await?;
    manageable(conn, actor, space).await?;
    sqlx::query!("UPDATE space.channels SET archived_at = $2 WHERE id = $1", channel, micros(now))
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Java keeps microseconds (`truncatedTo(MICROS)`).
fn micros(t: OffsetDateTime) -> OffsetDateTime {
    t.replace_nanosecond(t.nanosecond() / 1000 * 1000).unwrap_or(t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_are_java_s() {
        assert_eq!(slug_of("Board room"), "board-room");
        assert_eq!(slug_of("  --Café & Co.--  "), "caf-co");
        assert_eq!(slug_of("Équipe 42"), "quipe-42");
        assert_eq!(slug_of("!!!"), "");
        assert_eq!(slug_of("A__B"), "a-b");
    }

    #[test]
    fn a_public_write_rule_under_a_closed_read_rule_is_the_read_rule() {
        let members = (Level::ClubMembers, Vec::new());
        let public = (Level::Public, Vec::new());
        assert_eq!(normalised(members.clone(), public.clone()), (members.clone(), members.clone()));
        assert_eq!(normalised(public.clone(), members.clone()), (public.clone(), members));
        assert_eq!(java_trim("\u{1} a \t"), "a");
    }
}
