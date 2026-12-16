//! Who hears of a report, and what they read, asked in the report's own transaction (#1125, admin-phone.md AM-1,
//! notifications-cold.md NT-6, admin-console.md AC-9; the design lead's words in [`super::words`]): one notice per
//! reported thing, said again as its reports add up and settled once it's decided; the reporters' outcome; and
//! identity's notice of a removed picture.

use clubs::{Actor, Permission};
use notify::{Draft, Request, Type};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use super::words::{self, Done, Place};

/// A reported thing: what all of its reports point at (#1333 MOD-1, MO-13).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Item<'a> {
    pub target_type: &'a str,
    pub target_id: &'a str,
}

impl Item<'_> {
    /// One notice per thing, round and recipient: `REPORT_RECEIVED:POST:<id>:<round>`. A round is the reports open
    /// together, named by the oldest ([`round`]): once they're decided, the thing's next report opens a new round,
    /// whose notices are new ones (pushed, emailed), never the settled ones said again.
    fn key(self, kind: &str, round: Uuid) -> String {
        format!("{kind}:{}:{}:{round}", self.target_type, self.target_id)
    }

    /// Every staff notice about a round: the handlers' (or the admins' at once), the 2 h escalation, a moderator's
    /// Send to admins.
    fn staff_keys(self, round: Uuid) -> Vec<String> {
        ["REPORT_RECEIVED", "REPORT_WAITING", "REPORT_SENT_TO_ADMINS"].map(|kind| self.key(kind, round)).to_vec()
    }
}

/// Whether a club moderator sent this thing's open reports to the admins (#1215): they're the admins' now.
async fn already_sent(conn: &mut PgConnection, item: Item<'_>) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM report.reports WHERE target_type = $1 AND target_id = $2 AND status = 'OPEN'
                          AND sent_to_admins_at IS NOT NULL) AS "sent!""#,
        item.target_type,
        item.target_id
    )
    .fetch_one(conn)
    .await
}

fn sent_title(club: &str) -> String {
    format!("Report from {club} needs an admin")
}

/// The thing's round: its oldest open report, by when it was filed (then id), as [`Summary::round`]; none when
/// nothing is open. #1755: not by id alone, since a Java-era report's id (v4) is random, and a Rust one (v7) filed later
/// could sort first and move the round.
///
/// # Errors
/// The database's.
pub async fn round(conn: &mut PgConnection, item: Item<'_>) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT id FROM report.reports WHERE target_type = $1 AND target_id = $2 AND status = 'OPEN'
         ORDER BY created_at, id LIMIT 1",
        item.target_type,
        item.target_id
    )
    .fetch_optional(conn)
    .await
}

/// A new report, as Java's `ReportFiled` carried it, with what its words need: the emoji's ":name:" when it's one.
pub struct Filed<'a> {
    pub item: Item<'a>,
    pub club: Option<Uuid>,
    pub channel: Option<Uuid>,
    pub author: Uuid,
    pub emoji: Option<&'a str>,
}

/// Each place's queue, opened on this report (NM-3; the frontend scrolls to it).
fn club_link(slug: &str, report: Uuid) -> String {
    format!("/c/{slug}/settings/reports?report={report}")
}

fn admin_link(report: Uuid) -> String {
    format!("/admin/reports?report={report}")
}

fn community_link(report: Uuid) -> String {
    format!("/community/reports?report={report}")
}

/// #1215 (MO-1, MO-9): everyone who can handle it, never a disabled account and never the reported person.
async fn handlers(conn: &mut PgConnection, candidates: &[Uuid], reported: Uuid) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT id FROM identity.users WHERE id = ANY($1) AND status = 'ACTIVE' AND id <> $2 ORDER BY id",
        candidates,
        reported
    )
    .fetch_all(conn)
    .await
}

/// The platform admins who may hear of a report about `reported`.
async fn admins(conn: &mut PgConnection, reported: Uuid) -> Result<Vec<Uuid>, sqlx::Error> {
    let all = sqlx::query_scalar!("SELECT id FROM identity.users WHERE platform_role = 'ADMIN' AND status = 'ACTIVE'")
        .fetch_all(&mut *conn)
        .await?;
    handlers(conn, &all, reported).await
}

/// A club's name and slug; a club that's gone has neither (nobody is told).
pub(super) async fn club(conn: &mut PgConnection, club: Uuid) -> Result<Option<clubs::Club>, sqlx::Error> {
    Ok(clubs::find_many(conn, &[club]).await?.remove(&club))
}

/// `CONTENT_MODERATE` alone doesn't open a restricted space: only moderators who can read the content are told.
async fn moderators_who_can_read(
    conn: &mut PgConnection,
    club: Uuid,
    channel: Option<Uuid>,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let holders = sqlx::query_scalar!(
        r#"SELECT DISTINCT m.user_id AS "user!"
           FROM membership.memberships m
           JOIN membership.membership_roles mr ON mr.membership_id = m.id
           JOIN membership.club_roles r ON r.id = mr.role_id
           WHERE m.club_id = $1 AND m.status = 'ACTIVE'
             AND (r.system_role = 'OWNER' OR 'CONTENT_MODERATE' = ANY(r.permissions))
             AND m.user_id NOT IN (SELECT user_id FROM membership.disabled_accounts)"#,
        club
    )
    .fetch_all(&mut *conn)
    .await?;
    let Some(channel) = channel else { return Ok(holders) };
    let mut readers = Vec::new();
    for holder in holders {
        let actor = Actor { user: holder, admin: false };
        // a channel that's gone reads as None: nobody can read it
        if clubs::spaces::channel(conn, channel, actor).await?.is_some_and(|c| c.can_read) {
            readers.push(holder);
        }
    }
    Ok(readers)
}

/// What a thing's open reports come to, for its notices.
pub(super) struct Summary {
    /// With a single report's note ("Spam · post by Ana Silva · “note”"), or the grouped line.
    pub with_note: String,
    /// The escalations' line: never a note.
    pub plain: String,
    pub open: usize,
    /// The newest open report: the one the links open on.
    pub newest: Uuid,
    /// The oldest open report, by when it was filed (then id): the round its notices belong to.
    pub round: Uuid,
}

/// Sums up a thing's open reports; None when none is open any more.
pub(super) async fn summarize(
    conn: &mut PgConnection,
    item: Item<'_>,
    author: Uuid,
    emoji: Option<&str>,
) -> Result<Option<Summary>, sqlx::Error> {
    let reports = sqlx::query!(
        "SELECT id, reason, details FROM report.reports
         WHERE target_type = $1 AND target_id = $2 AND status = 'OPEN' ORDER BY created_at, id",
        item.target_type,
        item.target_id
    )
    .fetch_all(&mut *conn)
    .await?;
    let Some(newest) = reports.last().map(|r| r.id) else { return Ok(None) };
    let round = reports.first().map_or(newest, |r| r.id); // the oldest: in filing order, as `round`
    let person = identity::summaries(&mut *conn, &[author]).await?.remove(&author);
    let kind = words::kind(item.target_type, &words::who(person.as_ref()), emoji);
    let reasons = words::tally(reports.iter().map(|r| r.reason.as_str()));
    let note = reports.first().and_then(|r| r.details.as_deref());
    Ok(Some(Summary {
        with_note: words::summary(&reasons, &kind, note, true),
        plain: words::summary(&reasons, &kind, None, false),
        open: reports.len(),
        newest,
        round,
    }))
}

/// Marks a thing as put before the admins, so the 2 h escalation leaves it be (once per thing).
pub(super) async fn mark_escalated(
    conn: &mut PgConnection,
    item: Item<'_>,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE report.reports SET escalated_at = coalesce(escalated_at, $3)
         WHERE target_type = $1 AND target_id = $2 AND status = 'OPEN'",
        item.target_type,
        item.target_id,
        now
    )
    .execute(conn)
    .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn draft(
    kind: Type,
    item: Item<'_>,
    key: &str,
    round: Uuid,
    title: String,
    body: String,
    link: String,
    report: Uuid,
) -> Draft {
    Draft {
        kind,
        title,
        body: Some(body),
        link: Some(link),
        data: json!({ "reportId": report, "targetType": item.target_type, "targetId": item.target_id }),
        dedup_key: item.key(key, round),
    }
}

/// Said again to whoever has it already (#1125): the count and reasons as they are now, unread again.
async fn rewrite(conn: &mut PgConnection, draft: Draft, recipients: Vec<Uuid>) -> Result<(), sqlx::Error> {
    if recipients.is_empty() {
        return Ok(());
    }
    notify::request_rewrite(conn, &Request { draft, recipients, actor_id: None, through_busy: false }).await
}

async fn tell(conn: &mut PgConnection, draft: Draft, recipients: Vec<Uuid>) -> Result<(), sqlx::Error> {
    if recipients.is_empty() {
        return Ok(());
    }
    notify::request(conn, &Request { draft, recipients, actor_id: None, through_busy: false }).await
}

/// A new report: whoever handles it in its place hears of it, in one notice per thing that's said again as reports
/// add up (AM-1). Community moderators for the Community, the club's moderators who can read it for a club, the
/// admins for the rest. When that leaves nobody, the admins at once ("Moderators and admins look at every report"),
/// and the 2 h escalation has nothing left to do.
///
/// # Errors
/// The database's.
pub async fn filed(conn: &mut PgConnection, e: &Filed<'_>, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    let Some(s) = summarize(conn, e.item, e.author, e.emoji).await? else { return Ok(()) };
    let (newest, round) = (s.newest, s.round);
    let received = move |title, body, link| {
        draft(Type::ReportReceived, e.item, "REPORT_RECEIVED", round, title, body, link, newest)
    };
    if super::targets::community(e.item.target_type) {
        let moderators = sqlx::query_scalar!("SELECT user_id FROM community.moderators").fetch_all(&mut *conn).await?;
        let to = handlers(conn, &moderators, e.author).await?;
        if to.is_empty() {
            let (title, body) = words::for_admins(None, &s.plain);
            let to = admins(conn, e.author).await?;
            mark_escalated(conn, e.item, now).await?;
            // admins are the Community's moderators too (`moderators::is_moderator`): its queue opens on it
            return rewrite(conn, received(title, body, community_link(s.newest)), to).await;
        }
        let title = words::received_title(Place::Community, s.open);
        return rewrite(conn, received(title, s.with_note, community_link(s.newest)), to).await;
    }
    let Some(club_id) = e.club else {
        let title = words::received_title(Place::Admins(e.item.target_type), s.open);
        let to = admins(conn, e.author).await?;
        return rewrite(conn, received(title, s.with_note, admin_link(s.newest)), to).await;
    };
    let Some(club) = club(conn, club_id).await? else { return Ok(()) };
    if already_sent(conn, e.item).await? {
        // #1730: before the admins already: their notice says the new count in place, quietly (unread again, no new
        // sound); the club's moderators' notice was settled when it went
        let title = sent_title(&club.name);
        let sent = draft(
            Type::ReportReceived,
            e.item,
            "REPORT_SENT_TO_ADMINS",
            round,
            title,
            s.plain,
            admin_link(newest),
            newest,
        );
        let to = admins(conn, e.author).await?;
        if to.is_empty() {
            return Ok(());
        }
        return notify::dispatch::request_rewrite_quietly(
            conn,
            &Request { draft: sent, recipients: to, actor_id: None, through_busy: false },
        )
        .await;
    }
    let readers = moderators_who_can_read(conn, club_id, e.channel).await?;
    let moderators = handlers(conn, &readers, e.author).await?;
    if moderators.is_empty() {
        let (title, body) = words::for_admins(Some(&club.name), &s.plain);
        let to = admins(conn, e.author).await?;
        mark_escalated(conn, e.item, now).await?;
        return rewrite(conn, received(title, body, admin_link(s.newest)), to).await;
    }
    let title = words::received_title(Place::Club(&club.name), s.open);
    rewrite(conn, received(title, s.with_note, club_link(&club.slug, s.newest)), moderators).await
}

/// NT-6: nobody where it was reported acted on it for 2 hours; the admins hear of it, once per thing.
///
/// # Errors
/// The database's.
pub(super) async fn waiting(
    conn: &mut PgConnection,
    item: Item<'_>,
    club: Option<&clubs::Club>,
    author: Uuid,
    s: &Summary,
) -> Result<(), sqlx::Error> {
    let (title, body) = words::waiting(club.map(|c| c.name.as_str()), &s.plain);
    let to = admins(conn, author).await?;
    // a club's report opens in the admins' queue; the Community's in its own, which admins open too
    let link = if club.is_some() { admin_link(s.newest) } else { community_link(s.newest) };
    tell(conn, draft(Type::ReportWaiting, item, "REPORT_WAITING", s.round, title, body, link, s.newest), to).await
}

/// #1215 (MO-1): a club's moderator sent a report on; the admins hear of it (and the 2 h escalation has nothing left
/// to do), and the club's other moderators' notice reads that it went.
///
/// # Errors
/// The database's.
pub async fn sent_to_admins(
    conn: &mut PgConnection,
    item: Item<'_>,
    report: Uuid,
    club: &clubs::Club,
    author: Uuid,
    by: &str,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let Some(round) = round(conn, item).await? else { return Ok(()) };
    let title = sent_title(&club.name);
    let body = "A moderator sent it to admins.".to_owned();
    let to = admins(conn, author).await?;
    let sent =
        draft(Type::ReportReceived, item, "REPORT_SENT_TO_ADMINS", round, title, body, admin_link(report), report);
    tell(conn, sent, to).await?;
    mark_escalated(conn, item, now).await?;
    let line = words::done(Some(by), Done::SentToAdmins);
    notify::settle::settle(conn, &[item.key("REPORT_RECEIVED", round)], &line, now).await?;
    Ok(())
}

/// Every staff notice about the round that's settled reads so, and is read (AM-1); `round` from [`round`], asked
/// before its reports closed (none: nothing was open, nothing to settle).
///
/// # Errors
/// The database's.
pub async fn settled(
    conn: &mut PgConnection,
    item: Item<'_>,
    round: Option<Uuid>,
    line: &str,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    if let Some(round) = round {
        notify::settle::settle(conn, &item.staff_keys(round), line, now).await?;
    }
    Ok(())
}

/// Who settled it, as a notice names them (AC-9): a platform admin acting on a club's report where they hold no
/// moderating role is "A Clubroom admin" (None); anyone else by name.
///
/// # Errors
/// The database's.
pub async fn decider(conn: &mut PgConnection, by: Uuid, club: Option<Uuid>) -> Result<Option<String>, sqlx::Error> {
    if let Some(club) = club {
        let admin =
            sqlx::query_scalar!(r#"SELECT platform_role = 'ADMIN' AS "admin!" FROM identity.users WHERE id = $1"#, by)
                .fetch_optional(&mut *conn)
                .await?
                .unwrap_or(false);
        if admin
            && !clubs::has_permission(&mut *conn, club, Actor { user: by, admin: false }, Permission::ContentModerate)
                .await?
        {
            return Ok(None);
        }
    }
    let person = identity::summaries(&mut *conn, &[by]).await?.remove(&by);
    Ok(Some(words::who(person.as_ref())))
}

/// Where a reporter's thing was, for their notice: the club's name, "Community", or nowhere (people, direct
/// messages, emoji outside clubs).
pub(super) async fn place(
    conn: &mut PgConnection,
    target_type: &str,
    club: Option<Uuid>,
) -> Result<Option<String>, sqlx::Error> {
    if super::targets::community(target_type) {
        return Ok(Some("Community".to_owned()));
    }
    match club {
        Some(c) => Ok(self::club(conn, c).await?.map(|c| c.name)),
        None => Ok(None),
    }
}

/// The reported item, for its reporter (B1330-1, app-gaps.md:90-91, until RS-1's row ships): its link while it's
/// there and they may still read it; else none.
///
/// # Errors
/// The database's.
pub async fn item_link(
    conn: &mut PgConnection,
    target: Option<&super::targets::Target>,
    reporter: Uuid,
) -> Result<Option<String>, sqlx::Error> {
    let Some(target) = target.filter(|t| !t.deleted && !t.removed && t.link.is_some()) else { return Ok(None) };
    let reader = Actor { user: reporter, admin: false };
    Ok(if super::targets::can_read(conn, reader, target).await? { target.link.clone() } else { None })
}

/// The reporter hears what came of theirs (AC-9): action taken, or no rule broken; `link` from [`item_link`]. With
/// `due` (#1772), not before then: a removal's Undo window, so an Undo never has a sent notice to take back.
///
/// # Errors
/// The database's.
#[allow(clippy::too_many_arguments)]
pub async fn told(
    conn: &mut PgConnection,
    report: Uuid,
    reporter: Uuid,
    target_type: &str,
    place: Option<&str>,
    what: Done,
    link: Option<String>,
    due: Option<OffsetDateTime>,
) -> Result<(), sqlx::Error> {
    let (title, body) = words::told(target_type, place, what);
    let (kind, key) = match what {
        Done::Dismissed => (Type::ReportDismissed, format!("REPORT_DISMISSED:{report}")),
        _ => (Type::ReportHandled, format!("REPORT_HANDLED:{report}")),
    };
    let draft = Draft { kind, title: title.to_owned(), body: Some(body), link, data: json!({}), dedup_key: key };
    let Some(due) = due else { return tell(conn, draft, vec![reporter]).await };
    let request = Request { draft, recipients: vec![reporter], actor_id: None, through_busy: false };
    notify::request_after(conn, &request, due).await
}

/// #1772: the round's staff notices speak again, its reports open again (an Undo): requests under their keys are said,
/// as before they settled.
///
/// # Errors
/// The database's.
pub async fn unsettled(conn: &mut PgConnection, item: Item<'_>, round: Uuid) -> Result<(), sqlx::Error> {
    notify::settle::unsettle(conn, &item.staff_keys(round)).await.map(drop)
}

/// E42-S02: the person hears what happened and what they can do, never the admin's reason. `public_url` without a
/// trailing slash: plain text in the app and email, so the full address.
///
/// # Errors
/// The database's.
pub async fn picture_removed(
    conn: &mut PgConnection,
    person: Uuid,
    public_url: &str,
    at: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let millis = at.unix_timestamp_nanos() / 1_000_000;
    let draft = Draft {
        kind: Type::ProfilePictureRemoved,
        title: "An admin removed your profile picture".to_owned(),
        body: Some(format!(
            "An admin removed your profile picture because it didn't follow the community rules. You can upload a \
             different one in Settings › Profile.\n\nCommunity rules: {public_url}/rules\n\nThink this was a mistake? \
             Tell us in Help & feedback."
        )),
        link: Some("/settings/profile".to_owned()),
        data: json!({}),
        dedup_key: format!("PROFILE_PICTURE_REMOVED:{person}:{millis}"),
    };
    tell(conn, draft, vec![person]).await
}
