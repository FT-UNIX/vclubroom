//! Reports (E25-S02; #598 F3, Java's `ReportService`): about a post, comment, chat message, direct message, community
//! post or room message, emoji, person or profile picture. Content in a club goes to that club's moderators
//! (`CONTENT_MODERATE`); people go to platform admins; the Community's content to admins and community moderators. One
//! report per person and target; the reporter is never shown.

pub mod http;
pub mod notices;
pub mod targets;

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

use targets::Target;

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
            Self::TargetNotFound => (404, "REPORT_TARGET_NOT_FOUND", "What you're reporting doesn't exist anymore."),
            Self::NoPicture => (404, "REPORT_TARGET_NOT_FOUND", "They don't show a picture anymore."),
            Self::CannotReportYourself => (400, "CANNOT_REPORT_YOURSELF", "You can't report yourself."),
            Self::AlreadyReported => {
                (409, "ALREADY_REPORTED", "You've already reported this. Moderators will look at it.")
            }
            Self::ClubQueueDenied => (403, "PERMISSION_DENIED", "Only the club's moderators see its reports."),
            Self::NotACommunityModerator => {
                (403, "NOT_A_COMMUNITY_MODERATOR", "Only community moderators see these reports.")
            }
            Self::OutcomeInvalid => (400, "REPORT_OUTCOME_INVALID", "Dismiss the report, or mark it handled."),
            Self::ReportNotFound => (404, "REPORT_NOT_FOUND", "Report not found"),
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
    let filed = notices::Filed { report: id, club: target.club, channel: target.channel, kind, author };
    notices::filed(conn, &filed).await?;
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
        }));
    }
    Ok(out)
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
    Ok(views(conn, files, &rows, Some(actor)).await?.into_iter().flatten().collect())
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
    Ok(views(conn, files, &rows, None).await?.into_iter().flatten().collect())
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
    Ok(views(conn, files, &rows, None).await?.into_iter().flatten().collect())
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
    reporter_id: Uuid,
    target_type: String,
    target_id: String,
    club_id: Option<Uuid>,
    target_author_id: Uuid,
    reason: String,
    status: String,
    picture_ref: Option<String>,
    picture_url: Option<String>,
    sent_to_admins: bool,
}

async fn lock(conn: &mut PgConnection, report: Uuid) -> Result<Locked, Error> {
    let row = sqlx::query_as!(
        Locked,
        r#"SELECT reporter_id, target_type, target_id, club_id, target_author_id, reason, status, picture_ref,
                  picture_url, sent_to_admins_at IS NOT NULL AS "sent_to_admins!"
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

/// Dismisses a report (`DISMISSED`: nothing to do) or marks it handled (`ACTIONED`), in the caller's transaction: the
/// reporter hears of it, and a platform-level report goes in the audit log.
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
    let row = lock(conn, report).await?;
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
        return Err(Refusal::AlreadyHandled.into());
    }
    sqlx::query!(
        "UPDATE report.reports SET status = $2, decided_by = $3, decided_at = $4 WHERE id = $1",
        report,
        outcome,
        actor.user,
        now
    )
    .execute(&mut *conn)
    .await?;
    notices::handled(conn, report, row.reporter_id).await?;
    if row.club_id.is_none() {
        // E35: platform-level reports (people, community)
        let action = format!("REPORT_{outcome}");
        let entry = admin::audit::Entry {
            actor: actor.user,
            action: &action,
            target_type: "REPORT",
            target_id: report.to_string(),
            label: Some(row.target_type.clone()),
            details: serde_json::json!({ "targetId": row.target_id, "reason": row.reason }),
        };
        admin::audit::record(conn, entry, now).await?;
    }
    Ok(())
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
    let row = lock(conn, report).await?;
    let club = match row.club_id {
        Some(club) if club_moderator_may(conn, actor, club, &row).await? => club,
        _ => return Err(Refusal::PermissionDenied.into()),
    };
    if row.target_author_id == actor.user {
        return Err(Refusal::ReportAboutYou.into()); // #1425
    }
    if row.status != "OPEN" {
        return Err(Refusal::AlreadyHandled.into());
    }
    if row.sent_to_admins {
        return Err(Refusal::AlreadySent.into());
    }
    sqlx::query!(
        "UPDATE report.reports SET sent_to_admins_at = $2, sent_to_admins_by = $3 WHERE id = $1",
        report,
        now,
        actor.user
    )
    .execute(&mut *conn)
    .await?;
    notices::sent_to_admins(conn, report, club, row.target_author_id).await?;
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
    let reference = row.picture_ref.unwrap_or_default();
    let file = identity::picture_removal::remove_by_admin(
        conn,
        person,
        &reference,
        row.picture_url.as_deref().unwrap_or_default(),
        now,
    )
    .await?;
    notices::picture_removed(conn, person, public_url, now).await?;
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
        notices::handled(conn, c.id, c.reporter_id).await?;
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
