//! Who hears of a report, and what they read (Java's `ReportNotificationListener`, and identity's notice of a removed
//! picture), asked in the report's own transaction.

use clubs::Actor;
use notify::{Draft, Request, Type};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// A new report, as Java's `ReportFiled` carried it.
pub struct Filed<'a> {
    pub report: Uuid,
    pub club: Option<Uuid>,
    pub channel: Option<Uuid>,
    pub kind: &'a str,
    pub author: Uuid,
}

async fn tell(conn: &mut PgConnection, draft: Draft, recipients: Vec<Uuid>) -> Result<(), sqlx::Error> {
    notify::request(conn, &Request { draft, recipients, actor_id: None, through_busy: false }).await
}

fn received(title: String, body: &str, link: String, report: Uuid, key: String) -> Draft {
    Draft {
        kind: Type::ReportReceived,
        title,
        body: Some(body.to_owned()),
        link: Some(link),
        data: json!({ "reportId": report.to_string() }),
        dedup_key: key,
    }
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

async fn admins(conn: &mut PgConnection) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar!("SELECT id FROM identity.users WHERE platform_role = 'ADMIN' AND status = 'ACTIVE'")
        .fetch_all(conn)
        .await
}

/// A club's name and slug; a club that's gone has neither (Java's `require` would have thrown: nobody is told).
async fn club(conn: &mut PgConnection, club: Uuid) -> Result<Option<clubs::Club>, sqlx::Error> {
    Ok(clubs::find_many(conn, &[club]).await?.remove(&club))
}

/// One notice, more than one reason: a moderator sent it, or nobody there can look at it.
fn needs_an_admin(club: &clubs::Club, why: &str, report: Uuid, key: String) -> Draft {
    received(format!("Report from {} needs an admin", club.name), why, "/admin/reports".to_owned(), report, key)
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

/// A new report: its handlers hear of it; when that leaves nobody in a club, the admins at once ("Moderators and
/// admins look at every report").
///
/// # Errors
/// The database's.
pub async fn filed(conn: &mut PgConnection, e: &Filed<'_>) -> Result<(), sqlx::Error> {
    let key = format!("REPORT_RECEIVED:{}", e.report);
    if super::targets::community(e.kind) {
        let mut candidates = admins(conn).await?;
        candidates.extend(sqlx::query_scalar!("SELECT user_id FROM community.moderators").fetch_all(&mut *conn).await?);
        let draft = received(
            "New report in Community".to_owned(),
            "Someone reported something in the Community. Open the community reports to look at it.",
            "/community/reports".to_owned(),
            e.report,
            key,
        );
        let to = handlers(conn, &candidates, e.author).await?;
        return tell(conn, draft, to).await;
    }
    let Some(club_id) = e.club else {
        let draft = received(
            "New report about a person".to_owned(),
            "Someone reported a person. Open Admin › Reports to look at it.",
            "/admin/reports".to_owned(),
            e.report,
            key,
        );
        let candidates = admins(conn).await?;
        let to = handlers(conn, &candidates, e.author).await?;
        return tell(conn, draft, to).await;
    };
    let Some(club) = club(conn, club_id).await? else { return Ok(()) };
    let readers = moderators_who_can_read(conn, club_id, e.channel).await?;
    let moderators = handlers(conn, &readers, e.author).await?;
    if moderators.is_empty() {
        let draft = needs_an_admin(&club, "No moderator there can look at it.", e.report, key);
        let candidates = admins(conn).await?;
        let to = handlers(conn, &candidates, e.author).await?;
        return tell(conn, draft, to).await;
    }
    let draft = received(
        format!("New report in {}", club.name),
        "Someone reported something in your club. Open the club's reports to look at it.",
        format!("/c/{}/settings/reports", club.slug),
        e.report,
        key,
    );
    tell(conn, draft, moderators).await
}

/// #1215 (MO-1): a club's moderator sent a report on; the admins hear of it.
///
/// # Errors
/// The database's.
pub async fn sent_to_admins(
    conn: &mut PgConnection,
    report: Uuid,
    club_id: Uuid,
    author: Uuid,
) -> Result<(), sqlx::Error> {
    let Some(club) = club(conn, club_id).await? else { return Ok(()) };
    let draft =
        needs_an_admin(&club, "A moderator sent it to admins.", report, format!("REPORT_SENT_TO_ADMINS:{report}"));
    let candidates = admins(conn).await?;
    let to = handlers(conn, &candidates, author).await?;
    tell(conn, draft, to).await
}

/// The reporter hears that theirs was handled.
///
/// # Errors
/// The database's.
pub async fn handled(conn: &mut PgConnection, report: Uuid, reporter: Uuid) -> Result<(), sqlx::Error> {
    let draft = Draft {
        kind: Type::ReportHandled,
        title: "Your report was handled".to_owned(),
        body: Some("Thanks for telling us. The people who look after this have dealt with it.".to_owned()),
        link: None,
        data: json!({}),
        dedup_key: format!("REPORT_HANDLED:{report}"),
    };
    tell(conn, draft, vec![reporter]).await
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
