//! Reports (E25-S02; #598 F3, Java's `ReportService`): about a post, comment, chat message, direct message, community
//! post or room message, emoji, person or profile picture. Content in a club goes to that club's moderators
//! (`CONTENT_MODERATE`); people go to platform admins; the Community's content to admins and community moderators. One
//! report per person and target; the reporter is never shown.

pub mod escalation;
pub mod http;
pub mod notices;
pub mod targets;
pub mod words;

use std::collections::HashMap;

use clubs::{Actor, Permission};
use domain::problem::Problem;
use domain::text::{java_len, java_strip};
use platform::objects::ObjectStore;
use platform::storage::PublicFiles;
use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use notices::Item;
use targets::Target;
use words::Done;

const REASONS: [&str; 4] = ["SPAM", "HARASSMENT", "INAPPROPRIATE", "OTHER"];

/// The reports' refusals: Java's codes, statuses and words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    TargetInvalid,
    ReasonInvalid,
    TargetNotFound,
    NoPicture,
    CannotReportYourself,
    AlreadyReported,
    ClubQueueDenied,
    NotACommunityModerator,
    OutcomeInvalid,
    ReportNotFound,
    PermissionDenied,
    ReportAboutYou,
    AlreadyHandled,
    AlreadySent,
    OnlyAdminsRemovePictures,
    NotAPicture,
    ReasonRequired,
    ReasonTooLong,
}

impl Refusal {
    #[must_use]
    pub fn problem(self) -> Problem {
        let (status, code, detail) = match self {
            Self::TargetInvalid => {
                (400, "REPORT_TARGET_INVALID", "Choose a post, comment, message or person to report.")
            }
            Self::ReasonInvalid => (400, "REPORT_REASON_INVALID", "Choose a reason."),
            Self::TargetNotFound => (404, "REPORT_TARGET_NOT_FOUND", "What you're reporting doesn't exist any more."),
            Self::NoPicture => (404, "REPORT_TARGET_NOT_FOUND", "They don't show a picture any more."),
            Self::CannotReportYourself => (400, "CANNOT_REPORT_YOURSELF", "You can't report yourself."),
            Self::AlreadyReported => {
                (409, "ALREADY_REPORTED", "You've already reported this. Moderators will look at it.")
            }
            Self::ClubQueueDenied => (403, "PERMISSION_DENIED", "Only the club's moderators see its reports."),
            Self::NotACommunityModerator => {
                (403, "NOT_A_COMMUNITY_MODERATOR", "Only community moderators see these reports.")
            }
            Self::OutcomeInvalid => (400, "REPORT_OUTCOME_INVALID", "Dismiss the report, or mark it handled."),
            Self::ReportNotFound => (404, "REPORT_NOT_FOUND", "This report isn't available."), // #1333 MOD-4 (NX-3)
            Self::PermissionDenied => (403, "PERMISSION_DENIED", "You can't handle this report."),
            Self::ReportAboutYou => {
                (403, "REPORT_ABOUT_YOU", "This report is about you, so someone else will decide it.")
            }
            Self::AlreadyHandled => (409, "REPORT_ALREADY_HANDLED", "Someone already handled this report."),
            Self::AlreadySent => (409, "REPORT_ALREADY_SENT", "This report is already with the admins."),
            Self::OnlyAdminsRemovePictures => (403, "PERMISSION_DENIED", "Only admins remove pictures."),
            Self::NotAPicture => (400, "REPORT_NOT_A_PICTURE", "This report isn't about a profile picture."),
            Self::ReasonRequired => (400, "REASON_REQUIRED", "Add a reason. It goes in the audit log."),
            Self::ReasonTooLong => (400, "REASON_TOO_LONG", "Use 500 characters or fewer for the reason."),
        };
        Problem::new(status, code, detail)
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
    Picture(identity::picture_removal::Refusal),
    /// #1125 (AM-1, PT-18): someone else got there first, said with their name.
    Late(Box<Problem>),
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

impl From<identity::picture_removal::Error> for Error {
    fn from(e: identity::picture_removal::Error) -> Self {
        match e {
            identity::picture_removal::Error::Db(e) => Self::Db(e),
            identity::picture_removal::Error::Refused(r) => Self::Picture(r),
        }
    }
}

impl From<Error> for platform::http::ApiProblem {
    fn from(e: Error) -> Self {
        match e {
            Error::Db(e) => e.into(),
            Error::Refused(r) => r.problem().into(),
            Error::Picture(r) => r.problem().into(),
            Error::Late(p) => (*p).into(),
        }
    }
}

/// Where the copies' pictures are served from.
#[derive(Clone, Copy)]
pub struct Files<'a> {
    pub public: &'a PublicFiles,
    pub objects: Option<&'a ObjectStore>,
}

/// A new report, as the form sends it.
#[derive(Debug, Default)]
pub struct New {
    pub target_type: Option<String>,
    pub target_id: Option<String>,
    pub reason: Option<String>,
    pub details: Option<String>,
}

/// Files a report, and tells whoever handles it, in the caller's transaction. Its id.
///
/// # Errors
/// Java's refusals, in Java's order; the database's.
pub async fn file(conn: &mut PgConnection, actor: Actor, new: &New, now: OffsetDateTime) -> Result<Uuid, Error> {
    let kind = new.target_type.as_deref().filter(|t| targets::TYPES.contains(t)).ok_or(Refusal::TargetInvalid)?;
    let reason = new.reason.as_deref().filter(|r| REASONS.contains(r)).ok_or(Refusal::ReasonInvalid)?;
    let target_id = new.target_id.as_deref().unwrap_or_default();
    let mut target = targets::resolve(conn, kind, target_id).await?;
    if let Some(t) = &target
        && !targets::can_read(conn, actor, t).await?
    {
        target = None; // what you can't read, you can't report
    }
    if let Some(t) = &target
        && kind == "EMOJI"
        && let Some(club) = t.club
        && !actor.admin
        && !clubs::is_active_member(&mut *conn, club, actor.user).await?
    {
        target = None; // a club's emoji: its members
    }
    let target = target.ok_or(Refusal::TargetNotFound)?;
    let author = target.author.ok_or(Refusal::TargetNotFound)?;
    if author == actor.user {
        return Err(Refusal::CannotReportYourself.into());
    }
    let picture = if kind == "PROFILE_PICTURE" {
        Some(identity::picture_removal::current(conn, author).await?.ok_or(Refusal::NoPicture)?)
    } else {
        None
    };
    lock_thing(conn, kind, target_id).await?;
    let id = Uuid::now_v7();
    let details = new.details.as_deref().map(java_strip).filter(|d| !d.is_empty());
    let inserted = sqlx::query!(
        "INSERT INTO report.reports (id, reporter_id, target_type, target_id, club_id, target_author_id, reason, details,
                                     created_at, picture_ref, picture_url, snapshot_text, snapshot_media, snapshot_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT DO NOTHING",
        id,
        actor.user,
        kind,
        target_id,
        target.club,
        author,
        reason,
        details,
        now,
        picture.as_ref().map(|p| p.reference.as_str()),
        picture.as_ref().map(|p| p.url.as_str()),
        target.text,
        &target.media,
        target.text.as_ref().map(|_| now) // #1237
    )
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if inserted == 0 {
        return Err(Refusal::AlreadyReported.into());
    }
    // #1333 (MOD-3): decided in the last 24 hours for the same reason, it isn't asked again: closed on arrival with
    // that decision, and the reporter told it was dealt with, while nobody is asked to look at it. #1811: a different
    // reason (Harassment after a dismissed Spam) is something nobody has looked at yet, so it opens a new round
    let decided = sqlx::query!(
        "SELECT status, decided_by FROM report.reports
         WHERE target_type = $1 AND target_id = $2 AND reason = $4 AND status <> 'OPEN' AND decided_at > $3
         ORDER BY decided_at DESC LIMIT 1",
        kind,
        target_id,
        now - time::Duration::hours(24),
        reason
    )
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(d) = decided {
        sqlx::query!(
            "UPDATE report.reports SET status = $2, decided_by = $3, decided_at = $4 WHERE id = $1",
            id,
            d.status,
            d.decided_by,
            now
        )
        .execute(&mut *conn)
        .await?;
        let place = notices::place(conn, kind, target.club).await?;
        let link = notices::item_link(conn, Some(&target), actor.user).await?;
        notices::told(conn, id, actor.user, kind, place.as_deref(), Done::of(&d.status), link, None).await?;
        return Ok(id);
    }
    let emoji = if kind == "EMOJI" { target.excerpt.as_deref() } else { None };
    let item = Item { target_type: kind, target_id };
    let filed = notices::Filed { item, club: target.club, channel: target.channel, author, emoji };
    notices::filed(conn, &filed, now).await?;
    Ok(id)
}

/// A report row, as the queues read it.
struct Row {
    id: Uuid,
    target_type: String,
    target_id: String,
    club_id: Option<Uuid>,
    target_author_id: Uuid,
    reason: String,
    details: Option<String>,
    created_at: OffsetDateTime,
    picture_url: Option<String>,
    snapshot_text: Option<String>,
    snapshot_media: Vec<Uuid>,
    snapshot_at: Option<OffsetDateTime>,
    sent_to_admins: bool,
}

/// #1237: the reported text and pictures as they were when reported, for handlers. `changed`: `EDITED`, `DELETED`,
/// `REMOVED` (by a moderator, #365 F365-1) or null.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub text: Option<String>,
    pub pictures: Vec<media::View>,
    #[serde(with = "platform::instant")]
    pub at: OffsetDateTime,
    pub changed: Option<&'static str>,
}

/// A report as moderators and admins see it (Java's `ReportView`): never who reported it. `excerpt` null with `deleted`:
/// the content was removed since. `pictureUrl` (E42-S02): a reported picture as it was when reported.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: Uuid,
    pub target_type: String,
    pub target_id: String,
    pub club_id: Option<Uuid>,
    pub target_author: Option<identity::UserSummary>,
    pub reason: String,
    pub details: Option<String>,
    pub excerpt: Option<String>,
    pub link: Option<String>,
    pub deleted: bool,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    pub picture_url: Option<String>,
    pub sent_to_admins: bool,
    pub snapshot: Option<Snapshot>,
    /// #1333 (MOD-1): in a queue, every open report of the same thing; null elsewhere.
    pub group: Option<Group>,
}

/// #1333 (MOD-1, MO-13): one queue row per reported thing ("5 reports · Spam (3), Harassment (2)"). The row is the
/// newest report; `reportIds` newest first (one report per person, so as many reporters); `reasons` the most given
/// first, ties in the order first given; `notes` the reporters' notes, newest first, never who wrote them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub report_ids: Vec<Uuid>,
    pub reporters: usize,
    pub reasons: Vec<ReasonCount>,
    pub notes: Vec<String>,
    #[serde(with = "platform::instant")]
    pub first_reported_at: OffsetDateTime,
}

/// How many of a thing's open reports gave a reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReasonCount {
    pub reason: String,
    pub count: usize,
}

/// One reported piece of club content in the admins' queue across all clubs (E34-S06, Java's `AdminClubReport`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClubItem {
    pub report: View,
    pub club_slug: Option<String>,
    pub club_name: Option<String>,
    pub reporters: i64,
    #[serde(with = "platform::instant")]
    pub first_reported_at: OffsetDateTime,
    pub report_ids: Vec<Uuid>,
}

/// A page of results (Java's `PageResponse`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    pub page: i64,
    pub size: i64,
    pub total_elements: i64,
}

async fn snapshot(
    conn: &mut PgConnection,
    files: Files<'_>,
    row: &Row,
    now: &Target,
) -> Result<Option<Snapshot>, sqlx::Error> {
    let Some(at) = row.snapshot_at else { return Ok(None) };
    let shown =
        media::views(&mut *conn, files.public, files.objects, &row.snapshot_media, OffsetDateTime::now_utc()).await?;
    let changed = if now.removed {
        Some("REMOVED")
    } else if now.deleted {
        Some("DELETED")
    } else if now.edited_at.is_some_and(|e| e > at) {
        Some("EDITED")
    } else {
        None
    };
    Ok(Some(Snapshot {
        text: row.snapshot_text.clone(),
        pictures: row.snapshot_media.iter().filter_map(|id| shown.get(id).cloned()).collect(),
        at,
        changed,
    }))
}

/// The rows as handlers see them. `viewer` None: an admin's queue; otherwise only what the viewer may read. Each
/// row's view, or None when the viewer may not see it.
async fn views(
    conn: &mut PgConnection,
    files: Files<'_>,
    rows: &[Row],
    viewer: Option<Actor>,
) -> Result<Vec<Option<View>>, sqlx::Error> {
    let mut authors: Vec<Uuid> = rows.iter().map(|r| r.target_author_id).collect();
    authors.dedup();
    let authors = identity::summaries(&mut *conn, &authors).await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let mut t = targets::resolve(conn, &r.target_type, &r.target_id)
            .await?
            .unwrap_or_else(|| Target { deleted: true, ..Target::default() });
        let mut copy_hidden = false;
        if let Some(viewer) = viewer
            && t.channel.is_some()
        {
            if targets::channel_gone(conn, &t).await? {
                // #376: its channel was deleted. Shown as gone, not hidden, so moderators can close it. #1425: who
                // could read it is gone with the channel, so the copy taken at report time shows only to those who
                // read every space.
                t = t.gone();
                copy_hidden = match r.club_id {
                    None => true,
                    Some(club) => !clubs::has_permission(&mut *conn, club, viewer, Permission::SpaceAccessAll).await?,
                };
            } else if !targets::can_read(conn, viewer, &t).await? {
                out.push(None);
                continue;
            }
        }
        let snapshot = if copy_hidden { None } else { snapshot(conn, files, r, &t).await? };
        out.push(Some(View {
            id: r.id,
            target_type: r.target_type.clone(),
            target_id: r.target_id.clone(),
            club_id: r.club_id,
            target_author: authors.get(&r.target_author_id).cloned(),
            reason: r.reason.clone(),
            details: r.details.clone(),
            excerpt: t.excerpt,
            link: t.link,
            deleted: t.deleted,
            created_at: r.created_at,
            picture_url: r.picture_url.clone(),
            sent_to_admins: r.sent_to_admins,
            snapshot,
            group: None,
        }));
    }
    Ok(out)
}

/// #1333 (MOD-1): a queue's open reports (newest first), one row per reported thing, with its group. A thing the
/// viewer may not read is left out, as before.
async fn grouped(
    conn: &mut PgConnection,
    files: Files<'_>,
    rows: Vec<Row>,
    viewer: Option<Actor>,
) -> Result<Vec<View>, sqlx::Error> {
    let mut order: Vec<(String, String)> = Vec::new();
    let mut by: HashMap<(String, String), Vec<Row>> = HashMap::new();
    for r in rows {
        let key = (r.target_type.clone(), r.target_id.clone());
        if !by.contains_key(&key) {
            order.push(key.clone());
        }
        by.entry(key).or_default().push(r);
    }
    let mut heads = Vec::with_capacity(order.len());
    let mut groups = Vec::with_capacity(order.len());
    for key in order {
        let reports = by.remove(&key).unwrap_or_default();
        let reasons = words::tally(reports.iter().rev().map(|r| r.reason.as_str()))
            .into_iter()
            .map(|(reason, count)| ReasonCount { reason: reason.to_owned(), count })
            .collect();
        let group = Group {
            report_ids: reports.iter().map(|r| r.id).collect(),
            reporters: reports.len(),
            reasons,
            notes: reports.iter().filter_map(|r| r.details.clone()).collect(),
            first_reported_at: reports.last().map_or(OffsetDateTime::UNIX_EPOCH, |r| r.created_at),
        };
        let sent = reports.iter().any(|r| r.sent_to_admins);
        let Some(mut head) = reports.into_iter().next() else { continue };
        head.sent_to_admins = sent;
        heads.push(head);
        groups.push(group);
    }
    let views = views(conn, files, &heads, viewer).await?;
    Ok(views.into_iter().zip(groups).filter_map(|(v, g)| v.map(|v| View { group: Some(g), ..v })).collect())
}

/// A club's open reports, for its moderators: never their own (#1215), and only content they may read
/// (`CONTENT_MODERATE` doesn't open restricted spaces; `SPACE_ACCESS_ALL` does).
///
/// # Errors
/// 403 `PERMISSION_DENIED`; the database's.
pub async fn club_queue(
    conn: &mut PgConnection,
    files: Files<'_>,
    actor: Actor,
    club: Uuid,
) -> Result<Vec<View>, Error> {
    if !clubs::has_permission(&mut *conn, club, actor, Permission::ContentModerate).await? {
        return Err(Refusal::ClubQueueDenied.into());
    }
    let rows = sqlx::query_as!(
        Row,
        r#"SELECT id, target_type, target_id, club_id, target_author_id, reason, details, created_at, picture_url,
                  snapshot_text, snapshot_media, snapshot_at, sent_to_admins_at IS NOT NULL AS "sent_to_admins!"
           FROM report.reports WHERE club_id = $1 AND status = 'OPEN' AND target_author_id IS DISTINCT FROM $2
           ORDER BY created_at DESC"#,
        club,
        actor.user
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(grouped(conn, files, rows, Some(actor)).await?)
}

/// Reports about people, direct messages, the Community's emoji and pictures, for platform admins: never their own.
///
/// # Errors
/// The database's.
pub async fn admin_queue(conn: &mut PgConnection, files: Files<'_>, actor: Actor) -> Result<Vec<View>, Error> {
    let rows = sqlx::query_as!(
        Row,
        r#"SELECT id, target_type, target_id, club_id, target_author_id, reason, details, created_at, picture_url,
                  snapshot_text, snapshot_media, snapshot_at, sent_to_admins_at IS NOT NULL AS "sent_to_admins!"
           FROM report.reports WHERE club_id IS NULL AND status = 'OPEN'
             AND target_type NOT IN ('COMMUNITY_POST', 'ROOM_MESSAGE') AND target_author_id IS DISTINCT FROM $1
           ORDER BY created_at DESC"#,
        actor.user
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(grouped(conn, files, rows, None).await?)
}

/// Reports about the Community's content (E32-S03), for admins and community moderators: never their own.
///
/// # Errors
/// 403 `NOT_A_COMMUNITY_MODERATOR`; the database's.
pub async fn community_queue(conn: &mut PgConnection, files: Files<'_>, actor: Actor) -> Result<Vec<View>, Error> {
    if !crate::moderators::is_moderator(&mut *conn, actor).await? {
        return Err(Refusal::NotACommunityModerator.into());
    }
    let rows = sqlx::query_as!(
        Row,
        r#"SELECT id, target_type, target_id, club_id, target_author_id, reason, details, created_at, picture_url,
                  snapshot_text, snapshot_media, snapshot_at, sent_to_admins_at IS NOT NULL AS "sent_to_admins!"
           FROM report.reports WHERE target_type IN ('COMMUNITY_POST', 'ROOM_MESSAGE') AND status = 'OPEN'
             AND target_author_id IS DISTINCT FROM $1
           ORDER BY created_at DESC"#,
        actor.user
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(grouped(conn, files, rows, None).await?)
}

/// E34-S06: open reports about club content across all clubs, for platform admins, one row per reported item: those
/// a moderator sent first (#1215), then the longest-waiting. Admins oversee every club, so restricted spaces show too.
/// Never the admin's own content (#1215, #1482): it is for the other admins, as in every other queue.
///
/// # Errors
/// The database's.
pub async fn admin_club_queue(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    page: i64,
    size: i64,
) -> Result<Page<ClubItem>, Error> {
    let size = size.clamp(1, 100);
    let page = page.max(0);
    let found = sqlx::query!(
        r#"SELECT id AS "id!", target_type AS "target_type!", target_id AS "target_id!", club_id,
                  target_author_id AS "target_author_id!", reason AS "reason!", details, created_at AS "created_at!",
                  picture_url, snapshot_text, snapshot_media AS "snapshot_media!", snapshot_at,
                  reporters AS "reporters!", first_reported AS "first_reported!", report_ids AS "report_ids!",
                  sent_any AS "sent_any!"
           FROM (SELECT DISTINCT ON (target_type, target_id) r.*, count(*) OVER w AS reporters,
                        min(created_at) OVER w AS first_reported, array_agg(id) OVER w AS report_ids,
                        bool_or(sent_to_admins_at IS NOT NULL) OVER w AS sent_any
                 FROM report.reports r
                 WHERE club_id IS NOT NULL AND status = 'OPEN' AND target_author_id IS DISTINCT FROM $3
                 WINDOW w AS (PARTITION BY target_type, target_id)
                 ORDER BY target_type, target_id, created_at DESC) items
           ORDER BY sent_any DESC, first_reported, target_id LIMIT $1 OFFSET $2"#,
        size,
        page.saturating_mul(size),
        me
    )
    .fetch_all(&mut *conn)
    .await?;
    let total = sqlx::query_scalar!(
        r#"SELECT count(DISTINCT (target_type, target_id)) AS "total!" FROM report.reports
           WHERE club_id IS NOT NULL AND status = 'OPEN' AND target_author_id IS DISTINCT FROM $1"#,
        me
    )
    .fetch_one(&mut *conn)
    .await?;
    let mut rows = Vec::with_capacity(found.len());
    let mut extras = Vec::with_capacity(found.len());
    for f in found {
        rows.push(Row {
            id: f.id,
            target_type: f.target_type,
            target_id: f.target_id,
            club_id: f.club_id,
            target_author_id: f.target_author_id,
            reason: f.reason,
            details: f.details,
            created_at: f.created_at,
            picture_url: f.picture_url,
            snapshot_text: f.snapshot_text,
            snapshot_media: f.snapshot_media,
            snapshot_at: f.snapshot_at,
            sent_to_admins: f.sent_any,
        });
        extras.push((f.reporters, f.first_reported, f.report_ids));
    }
    let club_ids: Vec<Uuid> = rows.iter().filter_map(|r| r.club_id).collect();
    let clubs: HashMap<Uuid, clubs::Club> = clubs::find_many(&mut *conn, &club_ids).await?;
    let views = views(conn, files, &rows, None).await?;
    let items = views
        .into_iter()
        .zip(rows.iter().zip(extras))
        .filter_map(|(view, (row, (reporters, first, ids)))| {
            let club = row.club_id.and_then(|c| clubs.get(&c));
            view.map(|report| ClubItem {
                report,
                club_slug: club.map(|c| c.slug.clone()),
                club_name: club.map(|c| c.name.clone()),
                reporters,
                first_reported_at: first,
                report_ids: ids,
            })
        })
        .collect();
    Ok(Page { items, page, size, total_elements: total })
}

/// A report row for a decision, locked.
struct Locked {
    target_type: String,
    target_id: String,
    club_id: Option<Uuid>,
    target_author_id: Uuid,
    status: String,
    picture_ref: Option<String>,
    picture_url: Option<String>,
    decided_by: Option<Uuid>,
    sent_to_admins_by: Option<Uuid>,
}

impl Locked {
    fn item(&self) -> Item<'_> {
        Item { target_type: &self.target_type, target_id: &self.target_id }
    }
}

/// One open report of the same thing, locked with the rest.
struct Mate {
    id: Uuid,
    reporter_id: Uuid,
    reason: String,
    status: String,
    sent: bool,
}

/// #1333 (MOD-1): this report, and the open reports of the same thing (in the same club, or none), this one included.
/// All of the thing's reports are locked in id order first, so two decisions on one thing wait for each other
/// rather than deadlock.
/// Locks a report's thing ([`lock_thing`]) before any report row, the one order every path takes: (type, id, club).
async fn lock_thing_of(conn: &mut PgConnection, report: Uuid) -> Result<(String, String, Option<Uuid>), Error> {
    let target = sqlx::query!("SELECT target_type, target_id, club_id FROM report.reports WHERE id = $1", report)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(Refusal::ReportNotFound)?;
    lock_thing(conn, &target.target_type, &target.target_id).await?;
    Ok((target.target_type, target.target_id, target.club_id))
}

async fn lock_group(conn: &mut PgConnection, report: Uuid) -> Result<(Locked, Vec<Mate>), Error> {
    let (target_type, target_id, club_id) = lock_thing_of(conn, report).await?;
    let mates = sqlx::query_as!(
        Mate,
        r#"SELECT id, reporter_id, reason, status, sent_to_admins_at IS NOT NULL AS "sent!"
           FROM report.reports WHERE target_type = $1 AND target_id = $2 AND club_id IS NOT DISTINCT FROM $3
           ORDER BY id FOR UPDATE"#,
        target_type,
        target_id,
        club_id
    )
    .fetch_all(&mut *conn)
    .await?;
    let row = lock(conn, report).await?;
    Ok((row, mates.into_iter().filter(|m| m.status == "OPEN").collect()))
}

/// One thing's filing, decisions and escalation, one at a time (`hashtextextended("<type>:<id>", THING)`), so a
/// report filed while its thing is being decided sees the decision (the 24 h rule) or is part of it.
pub(crate) const THING: i64 = 1333;

async fn lock_thing(conn: &mut PgConnection, target_type: &str, target_id: &str) -> Result<(), sqlx::Error> {
    let key = format!("{target_type}:{target_id}");
    sqlx::query!("SELECT pg_advisory_xact_lock(hashtextextended($1, $2))", key, THING).execute(conn).await?;
    Ok(())
}

/// `REPORT_ALREADY_HANDLED`, with who did it (#1125, AM-1): "Marta Costa already dismissed this.".
async fn already_decided(conn: &mut PgConnection, row: &Locked) -> Result<Error, sqlx::Error> {
    let Some(by) = row.decided_by else { return Ok(Refusal::AlreadyHandled.into()) };
    let name = notices::decider(conn, by, row.club_id).await?;
    let line = words::done(name.as_deref(), Done::of(&row.status));
    Ok(Error::Late(Box::new(Problem::new(409, "REPORT_ALREADY_HANDLED", line))))
}

async fn lock(conn: &mut PgConnection, report: Uuid) -> Result<Locked, Error> {
    let row = sqlx::query_as!(
        Locked,
        r#"SELECT target_type, target_id, club_id, target_author_id, status, picture_ref, picture_url, decided_by,
                  sent_to_admins_by
           FROM report.reports WHERE id = $1 FOR UPDATE"#,
        report
    )
    .fetch_optional(conn)
    .await?;
    row.ok_or_else(|| Refusal::ReportNotFound.into())
}

/// A club moderator may handle a report about what they can read, or what's gone with its channel; one that's gone
/// entirely is decidable too.
async fn club_moderator_may(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    row: &Locked,
) -> Result<bool, sqlx::Error> {
    if !clubs::has_permission(&mut *conn, club, actor, Permission::ContentModerate).await? {
        return Ok(false);
    }
    match targets::resolve(conn, &row.target_type, &row.target_id).await? {
        None => Ok(true),
        Some(t) => Ok(targets::channel_gone(conn, &t).await? || targets::can_read(conn, actor, &t).await?),
    }
}

/// Dismisses a report (`DISMISSED`: nothing to do) or marks it handled (`ACTIONED`), in the caller's transaction.
/// #1333 (MOD-1): one decision for the thing, so every open report of it closes and every reporter hears of it (AC-9);
/// platform-level reports go in the audit log, one entry each; every staff notice about it reads who decided (#1125).
///
/// # Errors
/// Java's refusals, in Java's order; the database's.
pub async fn decide(
    conn: &mut PgConnection,
    actor: Actor,
    report: Uuid,
    outcome: &str,
    now: OffsetDateTime,
) -> Result<(), Error> {
    if !matches!(outcome, "DISMISSED" | "ACTIONED") {
        return Err(Refusal::OutcomeInvalid.into());
    }
    let (row, open) = lock_group(conn, report).await?;
    let allowed = if targets::community(&row.target_type) {
        crate::moderators::is_moderator(&mut *conn, actor).await?
    } else {
        match row.club_id {
            // E34-S06: admins decide club reports too
            _ if actor.admin => true,
            None => false,
            Some(club) => club_moderator_may(conn, actor, club, &row).await?,
        }
    };
    if !allowed {
        return Err(Refusal::PermissionDenied.into());
    }
    if row.target_author_id == actor.user {
        return Err(Refusal::ReportAboutYou.into()); // #1215 (MO-9)
    }
    if row.status != "OPEN" {
        return Err(already_decided(conn, &row).await?);
    }
    let ids: Vec<Uuid> = open.iter().map(|m| m.id).collect();
    let round = notices::round(conn, row.item()).await?; // the round these close, asked while they're open
    sqlx::query!(
        "UPDATE report.reports SET status = $2, decided_by = $3, decided_at = $4 WHERE id = ANY($1)",
        &ids,
        outcome,
        actor.user,
        now
    )
    .execute(&mut *conn)
    .await?;
    let what = Done::of(outcome);
    let place = notices::place(conn, &row.target_type, row.club_id).await?;
    let action = format!("REPORT_{outcome}");
    let now_there = targets::resolve(conn, &row.target_type, &row.target_id).await?; // after the decision
    for m in &open {
        let link = notices::item_link(conn, now_there.as_ref(), m.reporter_id).await?;
        notices::told(conn, m.id, m.reporter_id, &row.target_type, place.as_deref(), what, link, None).await?;
        if row.club_id.is_none() {
            // E35: platform-level reports (people, community)
            let entry = admin::audit::Entry {
                actor: actor.user,
                action: &action,
                target_type: "REPORT",
                target_id: m.id.to_string(),
                label: Some(row.target_type.clone()),
                details: serde_json::json!({ "targetId": row.target_id, "reason": m.reason }),
            };
            admin::audit::record(conn, entry, now).await?;
        }
    }
    let by = notices::decider(conn, actor.user, row.club_id).await?;
    notices::settled(conn, row.item(), round, &words::done(by.as_deref(), what), now).await?;
    Ok(())
}

/// #1531, #1762: a thing removed by a moderator (or deleted by its author first) decides its open reports ACTIONED as a
/// decision does: each reporter hears "We took action on your report", and the staff notices of the round are settled
/// ("… already removed this."). Under the thing's lock, so a report filed meanwhile waits and sees it gone. No link: the
/// thing isn't there to open. Nothing open: nothing to do. `undo_until`: the removal can be undone till then
/// ([`reopen_after_undo`]), so the reporters hear of it only after (#1772).
///
/// # Errors
/// The database's.
pub(crate) async fn close_for_removal(
    conn: &mut PgConnection,
    actor: Actor,
    target_type: &str,
    target_id: &str,
    what: Done,
    undo_until: Option<OffsetDateTime>,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    lock_thing(conn, target_type, target_id).await?;
    let item = Item { target_type, target_id };
    let round = notices::round(conn, item).await?;
    let closed = sqlx::query!(
        "UPDATE report.reports SET status = 'ACTIONED', decided_by = $1, decided_at = $2
         WHERE target_type = $3 AND target_id = $4 AND status = 'OPEN'
         RETURNING id, reporter_id",
        actor.user,
        now,
        target_type,
        target_id
    )
    .fetch_all(&mut *conn)
    .await?;
    if closed.is_empty() {
        return Ok(());
    }
    let place = notices::place(conn, target_type, None).await?;
    // #1772: well past the Undo window, so a notice is never being sent while an Undo inside it commits
    let due = undo_until.map(|until| until + AFTER_UNDO);
    for c in closed {
        notices::told(conn, c.id, c.reporter_id, target_type, place.as_deref(), what, None, due).await?;
    }
    let by = notices::decider(conn, actor.user, None).await?;
    notices::settled(conn, item, round, &words::done(by.as_deref(), what), now).await
}

/// #1772: how long past a removal's Undo window its reporters' "We took action" waits (they hear about 40 s after
/// it). The outbox leases what's due: an Undo that dropped a row already claimed couldn't stop its notice, so the
/// row falls due well after any Undo (which `restore_post` also checks by the database's clock).
const AFTER_UNDO: time::Duration = time::Duration::seconds(30);

/// #1772 (notifications-cold.md): the remover's Undo, within its window, reopens exactly the reports the removal
/// closed, as they were: the same round and times, so the 2 h escalation still counts from the first report. Their
/// reporters' notices, still waiting (see [`close_for_removal`]), never go; the round's staff notices speak again and
/// say its count. An admin's later restore keeps them decided.
///
/// # Errors
/// The database's.
pub(crate) async fn reopen_after_undo(
    conn: &mut PgConnection,
    remover: Uuid,
    target_type: &str,
    target_id: &str,
    removed_at: OffsetDateTime,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    lock_thing(conn, target_type, target_id).await?;
    let reopened = sqlx::query!(
        "UPDATE report.reports SET status = 'OPEN', decided_by = NULL, decided_at = NULL
         WHERE target_type = $1 AND target_id = $2 AND status = 'ACTIONED' AND decided_by = $3 AND decided_at = $4
         RETURNING id, target_author_id",
        target_type,
        target_id,
        remover,
        removed_at
    )
    .fetch_all(&mut *conn)
    .await?;
    let Some(author) = reopened.first().map(|r| r.target_author_id) else { return Ok(()) };
    for r in &reopened {
        notify::withdrawn::unsaid(&mut *conn, &format!("REPORT_HANDLED:{}", r.id)).await?;
    }
    let item = Item { target_type, target_id };
    let Some(round) = notices::round(conn, item).await? else { return Ok(()) };
    notices::unsettled(conn, item, round).await?;
    notices::filed(conn, &notices::Filed { item, club: None, channel: None, author, emoji: None }, now).await
}

/// #1215 (MO-1): a club moderator who can't or won't decide a report sends it to the platform admins. It stays in the
/// club's queue (either side may decide it); admins are told, and the club's log has it.
///
/// # Errors
/// Java's refusals, in Java's order; the database's.
pub async fn send_to_admins(
    conn: &mut PgConnection,
    actor: Actor,
    report: Uuid,
    now: OffsetDateTime,
) -> Result<(), Error> {
    let (row, open) = lock_group(conn, report).await?;
    let club = match row.club_id {
        Some(club) if club_moderator_may(conn, actor, club, &row).await? => club,
        _ => return Err(Refusal::PermissionDenied.into()),
    };
    if row.target_author_id == actor.user {
        return Err(Refusal::ReportAboutYou.into()); // #1425
    }
    if row.status != "OPEN" {
        return Err(already_decided(conn, &row).await?);
    }
    // #1333 (MOD-1): the thing goes, not one report
    if open.iter().all(|m| m.sent) {
        let by = match row.sent_to_admins_by {
            Some(by) => notices::decider(conn, by, None).await?,
            None => None,
        };
        return Err(match by {
            Some(by) => Error::Late(Box::new(Problem::new(
                409,
                "REPORT_ALREADY_SENT",
                format!("{by} already sent this to admins."),
            ))),
            None => Refusal::AlreadySent.into(),
        });
    }
    let ids: Vec<Uuid> = open.iter().filter(|m| !m.sent).map(|m| m.id).collect();
    sqlx::query!(
        "UPDATE report.reports SET sent_to_admins_at = $2, sent_to_admins_by = $3 WHERE id = ANY($1)",
        &ids,
        now,
        actor.user
    )
    .execute(&mut *conn)
    .await?;
    if let Some(the_club) = notices::club(conn, club).await? {
        let by = notices::decider(conn, actor.user, None).await?.unwrap_or_default();
        notices::sent_to_admins(conn, row.item(), report, &the_club, row.target_author_id, &by, now).await?;
    }
    let entry = admin::audit::Entry {
        actor: actor.user,
        action: "CLUB_REPORT_SENT_TO_ADMINS",
        target_type: "CLUB",
        target_id: club.to_string(),
        label: None,
        details: serde_json::json!({
            "reportId": report.to_string(),
            "targetType": row.target_type,
            "targetId": row.target_id,
        }),
    };
    admin::audit::record(conn, entry, now).await?;
    Ok(())
}

/// Java's `AuditReasons.require`: the reason, stripped; at most 500 UTF-16 units, never cut short.
fn audit_reason(reason: Option<&str>) -> Result<&str, Refusal> {
    let reason = reason.map(java_strip).filter(|r| !r.is_empty()).ok_or(Refusal::ReasonRequired)?;
    if java_len(reason) > 500 {
        return Err(Refusal::ReasonTooLong);
    }
    Ok(reason)
}

/// E42-S02: an admin removes a reported profile picture, with a reason for the audit log (never shown to the person).
/// Every open report of that picture is closed as handled; the person is told. An upload's stored file to delete
/// once the transaction commits, if there is one.
///
/// # Errors
/// Java's refusals, in Java's order (409 `PICTURE_CHANGED` when the picture is gone already: the admin can dismiss the
/// report instead); the database's.
pub async fn remove_picture(
    conn: &mut PgConnection,
    actor: Actor,
    report: Uuid,
    reason: Option<&str>,
    public_url: &str,
    now: OffsetDateTime,
) -> Result<Option<identity::picture_removal::StoredFile>, Error> {
    if !actor.admin {
        return Err(Refusal::OnlyAdminsRemovePictures.into());
    }
    let why = audit_reason(reason)?;
    lock_thing_of(conn, report).await?; // a report filed meanwhile waits, then sees the removal
    let row = lock(conn, report).await?;
    if row.target_author_id == actor.user {
        return Err(Refusal::ReportAboutYou.into()); // #1215 (MO-9)
    }
    if row.target_type != "PROFILE_PICTURE" {
        return Err(Refusal::NotAPicture.into());
    }
    if row.status != "OPEN" {
        return Err(Refusal::AlreadyHandled.into());
    }
    let person = row.target_author_id;
    let reference = row.picture_ref.clone().unwrap_or_default();
    let file = identity::picture_removal::remove_by_admin(
        conn,
        person,
        &reference,
        row.picture_url.as_deref().unwrap_or_default(),
        now,
    )
    .await?;
    notices::picture_removed(conn, person, public_url, now).await?;
    let round = notices::round(conn, row.item()).await?;
    let closed = sqlx::query!(
        "UPDATE report.reports SET status = 'ACTIONED', decided_by = $1, decided_at = $2
         WHERE target_type = 'PROFILE_PICTURE' AND target_author_id = $3 AND picture_ref = $4 AND status = 'OPEN'
         RETURNING id, reporter_id",
        actor.user,
        now,
        person,
        reference
    )
    .fetch_all(&mut *conn)
    .await?;
    for c in closed {
        notices::told(conn, c.id, c.reporter_id, "PROFILE_PICTURE", None, Done::Handled, None, None).await?; // it's gone
    }
    // only this picture's reports closed: the person's reports about another picture keep the notice open. #1731: when
    // the round's oldest report was among those closed, what was said under it is settled, and the reports still open
    // are said afresh under their own round (as when one is filed)
    let after = notices::round(conn, row.item()).await?;
    if after != round {
        let by = notices::decider(conn, actor.user, None).await?;
        notices::settled(conn, row.item(), round, &words::done(by.as_deref(), Done::Removed), now).await?;
        if after.is_some() {
            let filed = notices::Filed { item: row.item(), club: None, channel: None, author: person, emoji: None };
            notices::filed(conn, &filed, now).await?;
        }
    }
    let login = identity::summaries(&mut *conn, &[person]).await?.remove(&person).map(|u| u.login);
    let entry = admin::audit::Entry {
        actor: actor.user,
        action: "PROFILE_PICTURE_REMOVED",
        target_type: "USER",
        target_id: person.to_string(),
        label: login,
        details: serde_json::json!({ "reason": why, "reportId": report.to_string() }),
    };
    admin::audit::record(conn, entry, now).await?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::{Refusal, audit_reason};

    #[test]
    fn audit_reasons_are_required_and_never_cut() {
        assert_eq!(audit_reason(None), Err(Refusal::ReasonRequired));
        assert_eq!(audit_reason(Some("  \n")), Err(Refusal::ReasonRequired));
        assert_eq!(audit_reason(Some(" spam ")), Ok("spam"));
        assert_eq!(audit_reason(Some(&"x".repeat(501))), Err(Refusal::ReasonTooLong));
        assert_eq!(audit_reason(Some(&"x".repeat(500))).map(str::len), Ok(500));
    }
}
