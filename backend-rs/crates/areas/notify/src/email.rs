//! The email outbox (R-27), sent by the `mail` role: the notification rows that asked for an email. Java's
//! `EmailDispatchJob`, with these differences (E61-S08):
//!
//! - **A lease, not a long transaction.** A sender claims a few rows for [`LEASE`], sends them outside any
//!   transaction and marks each on its own. Java held 50 rows locked while it sent, and a failed commit put every
//!   sent mark back, so those emails went again. Delivery stays at least once: a sender that dies after the server
//!   took an email but before marking it leaves the row to be sent once more when the lease ends.
//! - **8 attempts over about 2 hours** ([`WAITS`]), so a provider outage under 2 hours loses nothing; Java gave up
//!   after 5 tries and about 15 minutes.
//! - **A refused address stops at once**, like a missing one: trying it 8 times won't change the answer, and it
//!   isn't the service failing. Unless the server refuses nearly everyone ([`refusing_everyone`]): a relay that
//!   answers 550 to all would otherwise stop every email without a trace, so then a refusal counts as a failed
//!   attempt, and the status page says emails aren't being delivered.
//! - **Errors are stored without the address**: the step and the server's code ([`platform::mail`]).
//! - **The latest error is the latest**: `email_failed_at` orders it.
//!
//! The same plain-text emails as Java's (E17-S03 for support's).

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use platform::mail::{Email, Mailer, Outcome, Sender};
use sqlx::PgPool;
use sqlx::postgres::PgListener;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::dispatch::EMAIL_CHANNEL;
use crate::types::Type;

/// Attempts before an email is given up.
pub const MAX_ATTEMPTS: i32 = 8;
/// The wait after the 1st, 2nd… 7th failed attempt, in minutes: about 2 hours in all.
pub const WAITS: [i64; 7] = [1, 2, 4, 8, 16, 32, 60];
/// Rows claimed at a time. Small, so a batch is sent well within its lease even if every email waits for the
/// timeouts (three steps of 5 seconds each).
pub const BATCH: i64 = 10;
/// How long a claim lasts.
pub const LEASE: Duration = Duration::from_secs(300);
/// How often it looks for retries that came due; new emails wake it at once.
pub const POLL: Duration = Duration::from_secs(30);
/// Below this many tries in the last hour, refusals don't count as a relay refusing everyone.
pub const GUARD_MINIMUM: i64 = 5;

/// The wait before the next attempt, after `failed` attempts.
#[must_use]
pub fn wait_after(failed: i32) -> time::Duration {
    let index = usize::try_from(failed.max(1) - 1).unwrap_or(0).min(WAITS.len() - 1);
    time::Duration::minutes(WAITS[index])
}

/// The server refuses nearly every address: more than half of the last hour's tries, and at least
/// [`GUARD_MINIMUM`] of them. A refusal then isn't the address's fault.
#[must_use]
pub fn refusing_everyone(tried: i64, refused: i64) -> bool {
    tried >= GUARD_MINIMUM && refused * 2 > tried
}

/// Rows tried in the last hour (sent, failed or refused) and how many of those were refused.
///
/// # Errors
/// A database error.
pub async fn last_hour(pool: &PgPool) -> Result<(i64, i64), sqlx::Error> {
    let row = sqlx::query!(
        r#"SELECT count(*) AS "tried!", count(*) FILTER (WHERE email_refused_at > now() - interval '1 hour') AS "refused!"
           FROM notification.notifications
           WHERE email_sent_at > now() - interval '1 hour' OR email_failed_at > now() - interval '1 hour'
              OR email_refused_at > now() - interval '1 hour'"#
    )
    .fetch_one(pool)
    .await?;
    Ok((row.tried, row.refused))
}

/// What the emails link to: the app's address (`APP_PUBLIC_URL`), without a trailing slash.
#[derive(Debug, Clone)]
pub struct Links {
    pub public_url: String,
}

impl Links {
    #[must_use]
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Self {
        let url =
            var("APP_PUBLIC_URL").filter(|u| !u.trim().is_empty()).unwrap_or_else(|| "http://localhost:5173".into());
        Self { public_url: url.trim_end_matches('/').to_owned() }
    }

    fn settings(&self) -> String {
        format!("{}/settings/notifications", self.public_url)
    }

    /// Where a security email sends someone who didn't ask for it (#1166): "Can't log in?", which works signed out.
    /// A new ticket (/support/new) needs a log-in, and whoever got this email may have just lost theirs.
    fn help(&self) -> String {
        format!("{}/cant-log-in", self.public_url)
    }
}

/// One claimed row.
#[derive(Debug, Clone)]
struct Due {
    id: Uuid,
    recipient_id: Uuid,
    kind: Option<Type>,
    title: String,
    body: Option<String>,
    link: Option<String>,
    attempts: i32,
}

/// #1543: a link written after our address must be one of our paths: "/…", never "//host…" (which would read as
/// another site) or anything else.
fn ours(link: Option<&String>) -> Option<&String> {
    link.filter(|l| l.starts_with('/') && !l.starts_with("//"))
}

/// notifications-cold.md:112: an in-app security notice names where to tell us in plain text ("tell us in Help &
/// feedback"), since its row is a link itself; its email just says "tell us", and the security footer links the
/// public /cant-log-in page (#1880).
const TELL_US_IN_APP: &str = " tell us in Help & feedback.";

fn emailed(body: &str) -> String {
    body.replace(TELL_US_IN_APP, " tell us.")
}

/// The email for a row, as Java writes it. A security email (one nobody can turn off) doesn't offer to choose which
/// emails come, and has no `List-Unsubscribe`; it says where to tell us instead (#1019).
fn compose(due: &Due, to: &str, links: &Links) -> Email {
    if due.kind.is_some_and(Type::admin) {
        return compose_admin(due, to, links);
    }
    let support = due.kind.is_some_and(Type::support);
    let locked = due.kind.is_some_and(Type::locked);
    let mut text = String::new();
    if let Some(body) = due.body.as_deref().filter(|b| !b.trim().is_empty()) {
        text.push_str(&if locked { emailed(body) } else { body.to_owned() });
        text.push_str("\n\n");
    }
    // #1543: only a path of ours ("/…", never "//host…") is written after our address
    if let Some(link) = ours(due.link.as_ref()) {
        text.push_str(if support { "See the request: " } else { "Open: " }); // AO-6: a named link
        text.push_str(&links.public_url);
        text.push_str(link);
        text.push_str("\n\n");
    }
    if locked {
        text.push_str(
            "--\nWe send this to every account, for its safety: it can't be turned off. Replies to this email ",
        );
        text.push_str("don't reach us.\nLocked out or something wrong? Tell us: ");
        text.push_str(&links.help());
        text.push('\n');
    } else {
        if support {
            // #1352 (RC-1, help-requests): one whole sentence, and the page to answer on.
            text.push_str("--\nReplies to this email aren't read.");
            if let Some(link) = ours(due.link.as_ref()) {
                text.push_str(" Answer on the request page: ");
                text.push_str(&links.public_url);
                text.push_str(link);
            } else {
                text.push_str(" To reach us, use Help & feedback in Clubroom.");
            }
            text.push_str("\nChoose which emails you get: ");
        } else {
            text.push_str("--\nChoose which emails you get: ");
        }
        text.push_str(&links.settings());
        text.push('\n');
    }
    Email {
        to: to.to_owned(),
        // HR-8 (#598 F2, UXM-142, HS-4b): a request's email comes from Clubroom as every other
        sender: Sender::Default,
        // #1142: a club removal's subject is its title without the full stop.
        subject: if support {
            // AO-5: "[Clubroom] The team answered your request T-214", never "Clubroom" twice
            format!("[Clubroom] {}", due.title.replacen("The Clubroom team ", "The team ", 1))
        } else if due.kind == Some(Type::ClubMembershipRemoved) {
            format!("[Clubroom] {}", due.title.trim_end_matches('.'))
        } else {
            format!("[Clubroom] {}", due.title)
        },
        text,
        unsubscribe: (!locked).then(|| links.settings()),
    }
}

/// #1363 (admin-console AC-15): about Clubroom itself, to its admins. Locked, so no unsubscribe.
fn compose_admin(due: &Due, to: &str, links: &Links) -> Email {
    let mut text = String::new();
    if let Some(body) = due.body.as_deref().filter(|b| !b.trim().is_empty()) {
        text.push_str(body);
        text.push_str("\n\n");
    }
    text.push_str("Logging in with a password still works for people who set one.\n\n");
    if let Some(link) = ours(due.link.as_ref()) {
        text.push_str("Check the 42 app: ");
        text.push_str(&links.public_url);
        text.push_str(link);
        text.push_str("\n\n");
    }
    text.push_str("--\nYou get this because you're a Clubroom admin.\n");
    Email {
        to: to.to_owned(),
        sender: Sender::Default,
        subject: format!("[Clubroom] {}", due.title),
        text,
        unsubscribe: None,
    }
}

async fn claim(pool: &PgPool, now: OffsetDateTime) -> Result<Vec<Due>, sqlx::Error> {
    let until = now + LEASE;
    let rows = sqlx::query!(
        r#"WITH due AS (
               SELECT id FROM notification.notifications
               WHERE email_requested AND email_sent_at IS NULL AND email_attempts < $1
                 AND (email_next_attempt_at IS NULL OR email_next_attempt_at <= $2)
                 AND (email_claimed_until IS NULL OR email_claimed_until <= $2)
               ORDER BY created_at
               LIMIT $3
               FOR UPDATE SKIP LOCKED
           )
           UPDATE notification.notifications n SET email_claimed_until = $4
           FROM due WHERE n.id = due.id
           RETURNING n.id, n.recipient_id, n.type AS kind, n.title, n.body, n.link, n.email_attempts"#,
        MAX_ATTEMPTS,
        now,
        BATCH,
        until
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| Due {
            id: r.id,
            recipient_id: r.recipient_id,
            kind: Type::parse(&r.kind),
            title: r.title,
            body: r.body,
            link: r.link,
            attempts: r.email_attempts,
        })
        .collect())
}

/// Where each person's emails go: None for nobody to send to (no address, or a closed account).
async fn addresses(pool: &PgPool, due: &[Due]) -> Result<HashMap<Uuid, (Option<String>, bool)>, sqlx::Error> {
    let ids: Vec<Uuid> = due.iter().map(|d| d.recipient_id).collect();
    let rows =
        sqlx::query!("SELECT id, email, status FROM identity.users WHERE id = ANY($1)", &ids).fetch_all(pool).await?;
    Ok(rows.into_iter().map(|r| (r.id, (r.email, r.status == "ACTIVE"))).collect())
}

/// #1482: rows that shouldn't go out any more, though they were due when written (a retry can come up to two hours
/// later): the person has since turned this type's email off; the post or comment it's about was deleted or removed,
/// or its notice was made neutral; or they can no longer read where it came from (left, removed, lost the space).
async fn pointless(pool: &PgPool, due: &[Due]) -> Result<HashSet<Uuid>, sqlx::Error> {
    let mut stop = HashSet::new();
    let mut conn = pool.acquire().await?;
    let mut by_kind: HashMap<Type, Vec<&Due>> = HashMap::new();
    for row in due {
        if let Some(kind) = row.kind {
            by_kind.entry(kind).or_default().push(row);
        }
    }
    for (kind, rows) in by_kind {
        let people: Vec<Uuid> = rows.iter().map(|r| r.recipient_id).collect();
        let chosen = crate::preferences::effective(&mut conn, &people, kind).await?;
        stop.extend(rows.iter().filter(|r| chosen.get(&r.recipient_id).is_some_and(|c| !c.email)).map(|r| r.id));
    }
    let ids: Vec<Uuid> = due.iter().map(|r| r.id).collect();
    let sources = sqlx::query!(
        r#"SELECT n.id AS "id!", n.recipient_id AS "recipient_id!", n.body,
                  COALESCE(p.status <> 'PUBLISHED', false) OR m.deleted_at IS NOT NULL AS "gone!",
                  COALESCE(p.space_id, e.space_id) AS space
           FROM notification.notifications n
           LEFT JOIN forum.posts p ON n.type = ANY(ARRAY['NEW_POST', 'NEW_COMMENT', 'NEW_REPLY'])
                                  AND p.id = CAST(n.data ->> 'postId' AS uuid)
           LEFT JOIN forum.comments m ON n.type = ANY(ARRAY['NEW_COMMENT', 'NEW_REPLY'])
                                     AND n.dedup_key = n.type || ':' || m.id::text
           LEFT JOIN calendar.events e ON n.type LIKE 'EVENT\_%' AND e.id = CAST(n.data ->> 'eventId' AS uuid)
           WHERE n.id = ANY($1)"#,
        &ids
    )
    .fetch_all(&mut *conn)
    .await?;
    for s in &sources {
        let neutral = s
            .body
            .as_deref()
            .is_some_and(|b| b == "This post isn't available." || b == "This comment isn't available.");
        if s.gone || neutral {
            stop.insert(s.id);
        }
    }
    let mut by_person: HashMap<Uuid, Vec<(Uuid, Uuid)>> = HashMap::new();
    for s in &sources {
        if let Some(space) = s.space {
            by_person.entry(s.recipient_id).or_default().push((s.id, space));
        }
    }
    for (person, rows) in by_person {
        let spaces: Vec<Uuid> = rows.iter().map(|(_, space)| *space).collect();
        let readable = clubs::spaces::readable(&mut conn, &spaces, clubs::Actor { user: person, admin: false }).await?;
        stop.extend(rows.into_iter().filter(|(_, space)| !readable.contains(space)).map(|(id, _)| id));
    }
    Ok(stop)
}

/// The reminders among `due` that no longer have a point (#1019): their event has started or was cancelled. A
/// reminder retried for two hours would otherwise arrive after the start. The event is the link's (`/events/{id}`).
async fn past_reminders(pool: &PgPool, due: &[Due], now: OffsetDateTime) -> Result<Vec<Uuid>, sqlx::Error> {
    let reminders: Vec<(Uuid, Uuid)> = due
        .iter()
        .filter(|d| d.kind == Some(Type::EventReminder))
        .filter_map(|d| Some((d.id, event_of(d.link.as_deref()?)?)))
        .collect();
    if reminders.is_empty() {
        return Ok(Vec::new());
    }
    let events: Vec<Uuid> = reminders.iter().map(|(_, e)| *e).collect();
    let over: std::collections::HashSet<Uuid> = sqlx::query_scalar!(
        "SELECT id FROM calendar.events WHERE id = ANY($1) AND (starts_at <= $2 OR status = 'CANCELLED')",
        &events,
        now
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect();
    Ok(reminders.into_iter().filter(|(_, e)| over.contains(e)).map(|(row, _)| row).collect())
}

fn event_of(link: &str) -> Option<Uuid> {
    link.strip_prefix("/events/")?.parse().ok()
}

/// What became of one row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mark {
    Sent,
    /// Nobody to send it to, or an address refused for good: stop asking.
    Stopped,
    /// Another try later (or given up, at [`MAX_ATTEMPTS`]).
    Failed,
}

async fn mark(
    pool: &PgPool,
    due: &Due,
    outcome: &Outcome,
    guard: bool,
    now: OffsetDateTime,
) -> Result<Mark, sqlx::Error> {
    match outcome {
        Outcome::Sent => {
            sqlx::query!(
                "UPDATE notification.notifications
                 SET email_sent_at = $2, email_last_error = NULL, email_claimed_until = NULL,
                     link = CASE WHEN type IN ('PASSWORD_RESET_LINK', 'SIGN_IN_LINK', 'EMAIL_CONFIRMATION_LINK') THEN NULL ELSE link END
                 WHERE id = $1",
                due.id,
                now
            )
            .execute(pool)
            .await?;
            Ok(Mark::Sent)
        }
        Outcome::Refused(reason) if !guard => {
            sqlx::query!(
                "UPDATE notification.notifications
                 SET email_requested = false, email_refused_at = $2, email_last_error = $3, email_claimed_until = NULL,
                     link = CASE WHEN type IN ('PASSWORD_RESET_LINK', 'SIGN_IN_LINK', 'EMAIL_CONFIRMATION_LINK') THEN NULL ELSE link END
                 WHERE id = $1",
                due.id,
                now,
                reason
            )
            .execute(pool)
            .await?;
            tracing::warn!(notification = %due.id, %reason, "email address refused; not trying again");
            Ok(Mark::Stopped)
        }
        Outcome::Refused(reason) | Outcome::Failed(reason) => {
            let refused = matches!(outcome, Outcome::Refused(_)).then_some(now);
            let failed = due.attempts + 1;
            sqlx::query!(
                "UPDATE notification.notifications
                 SET email_attempts = $2, email_failed_at = $3, email_last_error = $4, email_next_attempt_at = $5,
                     email_refused_at = coalesce($6, email_refused_at), email_claimed_until = NULL,
                     link = CASE WHEN $7 AND type IN ('PASSWORD_RESET_LINK', 'SIGN_IN_LINK', 'EMAIL_CONFIRMATION_LINK') THEN NULL ELSE link END
                 WHERE id = $1",
                due.id,
                failed,
                now,
                reason,
                now + wait_after(failed),
                refused,
                failed >= MAX_ATTEMPTS // the last try: a secret link is cleared now, as on success
            )
            .execute(pool)
            .await?;
            tracing::warn!(notification = %due.id, attempt = failed, %reason, "email failed");
            Ok(Mark::Failed)
        }
    }
}

async fn stop(pool: &PgPool, id: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE notification.notifications SET email_requested = false, email_claimed_until = NULL,
             link = CASE WHEN type IN ('PASSWORD_RESET_LINK', 'SIGN_IN_LINK', 'EMAIL_CONFIRMATION_LINK') THEN NULL ELSE link END
         WHERE id = $1",
        id
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// One batch: claims, sends and marks. Returns what became of each row (the batch was full when it has [`BATCH`]).
///
/// # Errors
/// A database error. Rows already sent are marked; the rest go back when their lease ends.
pub async fn send_due(
    pool: &PgPool,
    mailer: &Mailer,
    links: &Links,
    now: OffsetDateTime,
) -> Result<Vec<Mark>, sqlx::Error> {
    let due = claim(pool, now).await?;
    if due.is_empty() {
        return Ok(Vec::new());
    }
    let (tried, refused) = last_hour(pool).await?;
    let guard = refusing_everyone(tried, refused);
    if guard {
        tracing::warn!(tried, refused, "the mail server refuses most addresses: refusals count as failures");
    }
    let people = addresses(pool, &due).await?;
    let past = past_reminders(pool, &due, now).await?;
    let pointless = pointless(pool, &due).await?;
    let mut session = mailer.session();
    let mut marks = Vec::with_capacity(due.len());
    for row in &due {
        let (address, active) = people.get(&row.recipient_id).cloned().unwrap_or((None, false));
        // E37-S04: the account merged into another is closed, and still told; #1070 (LM-5): so is a disabled one, of
        // that; #1880: and of an admin's reset (Type::told_while_closed)
        let reachable = active || row.kind.is_some_and(Type::told_while_closed);
        let Some(address) = address
            .filter(|a| reachable && !a.trim().is_empty() && !past.contains(&row.id) && !pointless.contains(&row.id))
        else {
            stop(pool, row.id).await?;
            marks.push(Mark::Stopped);
            continue;
        };
        let outcome = session.send(&compose(row, &address, links)).await;
        marks.push(mark(pool, row, &outcome, guard, now).await?);
    }
    session.close().await;
    Ok(marks)
}

/// Sends until `shutdown` completes: at once when a notification asks for an email ([`EMAIL_CHANNEL`]), and every
/// [`POLL`] for the retries that came due. The `mail` role runs it; several at once share the rows.
pub async fn send_periodically(pool: PgPool, mailer: Mailer, links: Links, shutdown: impl Future<Output = ()>) {
    tokio::pin!(shutdown);
    let mut listener: Option<PgListener> = None;
    loop {
        if listener.is_none() {
            listener = listen(&pool).await;
        }
        let full = match send_due(&pool, &mailer, &links, OffsetDateTime::now_utc()).await {
            Ok(marks) => i64::try_from(marks.len()).unwrap_or(i64::MAX) >= BATCH,
            Err(error) => {
                tracing::warn!(%error, "email: couldn't send");
                false
            }
        };
        if full {
            continue;
        }
        let woken = async {
            match listener.as_mut() {
                Some(l) => l.recv().await.map(|_| ()),
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = &mut shutdown => return,
            result = woken => if let Err(error) = result {
                tracing::warn!(%error, "email: lost LISTEN, polling until it's back");
                listener = None;
                tokio::time::sleep(POLL).await;
            },
            () = tokio::time::sleep(POLL) => {}
        }
    }
}

async fn listen(pool: &PgPool) -> Option<PgListener> {
    let mut listener = PgListener::connect_with(pool).await.ok()?;
    listener.listen(EMAIL_CHANNEL).await.ok()?;
    Some(listener)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #1363: an admin's 42 app notice, as Java's `EmailDispatchJob` writes it.
    #[test]
    fn the_42_app_notice_reads_as_an_admin_email() {
        const BODY: &str = "Since 10:05, nobody can log in with 42 and the 42 sync is paused. If someone replaced or revoked the secret in the 42 intra, paste the current one in Settings › 42 app.";
        let links = Links { public_url: "https://club.example".into() };
        let mail = compose(
            &due(Type::FortyTwoAppRejected, Some(BODY), Some("/admin/settings#forty-two-app")),
            "admin@x.org",
            &links,
        );
        assert_eq!(mail.subject, "[Clubroom] Title");
        assert_eq!(mail.sender, Sender::Default);
        assert_eq!(mail.unsubscribe, None);
        assert_eq!(
            mail.text,
            format!(
                "{BODY}\n\nLogging in with a password still works for people who set one.\n\nCheck the 42 app: \
                 https://club.example/admin/settings#forty-two-app\n\n--\nYou get this because you're a Clubroom admin.\n"
            )
        );
    }

    /// #1543: only our own paths follow our address; anything else is left out of the email.
    #[test]
    fn only_our_paths_are_linked() {
        let links = Links { public_url: "https://club.example".into() };
        let text = |link: &str| compose(&due(Type::NewPost, Some("Hi"), Some(link)), "a@x.org", &links).text;
        assert!(text("/posts/1").contains("Open: https://club.example/posts/1"));
        assert!(!text("//evil.example/x").contains("Open:"));
        assert!(!text("https://evil.example").contains("Open:"));
    }

    #[test]
    fn waits_add_up_to_about_two_hours() {
        assert_eq!(wait_after(1), time::Duration::minutes(1));
        assert_eq!(wait_after(7), time::Duration::minutes(60));
        assert_eq!(wait_after(9), time::Duration::minutes(60));
        assert_eq!(WAITS.iter().sum::<i64>(), 123);
        assert_eq!(usize::try_from(MAX_ATTEMPTS).unwrap(), WAITS.len() + 1);
    }

    #[test]
    fn a_relay_refusing_everyone_needs_most_of_at_least_five() {
        assert!(!refusing_everyone(4, 4));
        assert!(refusing_everyone(5, 3));
        assert!(!refusing_everyone(10, 5));
        assert!(refusing_everyone(10, 6));
    }

    fn due(kind: Type, body: Option<&str>, link: Option<&str>) -> Due {
        Due {
            id: Uuid::nil(),
            recipient_id: Uuid::nil(),
            kind: Some(kind),
            title: "Title".into(),
            body: body.map(str::to_owned),
            link: link.map(str::to_owned),
            attempts: 0,
        }
    }

    /// AO-5: a request's subject is "[Clubroom] " and its title, without "Clubroom" twice.
    #[test]
    fn request_subjects_say_clubroom_once() {
        let links = Links { public_url: "https://club.example".into() };
        for (kind, title, subject) in [
            (Type::SupportTicketReceived, "We got your request T-214", "[Clubroom] We got your request T-214"),
            (
                Type::SupportTicketReplied,
                "The Clubroom team answered your request T-214",
                "[Clubroom] The team answered your request T-214",
            ),
            (
                Type::SupportTicketUpdated,
                "We need your answer on request T-214",
                "[Clubroom] We need your answer on request T-214",
            ),
            (Type::SupportTicketClosed, "Request T-214 is closed", "[Clubroom] Request T-214 is closed"),
        ] {
            let email = compose(&Due { title: title.into(), ..due(kind, None, None) }, "a@x.org", &links);
            assert_eq!((email.subject.as_str(), email.sender), (subject, Sender::Default));
        }
    }

    #[test]
    fn emails_read_as_java_s() {
        let links = Links::from_vars(|n| (n == "APP_PUBLIC_URL").then(|| "https://club.example/".to_owned()));
        let club = compose(&due(Type::ClubApproved, Some("Welcome."), Some("/c/chess")), "a@x.org", &links);
        assert_eq!(club.subject, "[Clubroom] Title");
        assert_eq!(club.sender, Sender::Default);
        assert_eq!(
            club.text,
            "Welcome.\n\nOpen: https://club.example/c/chess\n\n--\nChoose which emails you get: \
             https://club.example/settings/notifications\n"
        );
        let ticket = compose(&due(Type::SupportTicketReplied, None, Some("/support/1")), "a@x.org", &links);
        assert_eq!(ticket.subject, "[Clubroom] Title");
        assert_eq!(ticket.sender, Sender::Default);
        assert_eq!(
            ticket.text,
            "See the request: https://club.example/support/1\n\n--\nReplies to this \
             email aren't read. Answer on the request page: https://club.example/support/1\nChoose which emails you \
             get: https://club.example/settings/notifications\n"
        );
        assert_eq!(club.unsubscribe.as_deref(), Some("https://club.example/settings/notifications"));
        assert_eq!(ticket.unsubscribe.as_deref(), Some("https://club.example/settings/notifications"));
        // #1352: with no request to link, the footer says where to reach us instead.
        let unlinked = compose(&due(Type::SupportTicketReplied, None, None), "a@x.org", &links);
        assert_eq!(
            unlinked.text,
            "--\nReplies to this email aren't read. To reach us, use Help & \
             feedback in Clubroom.\nChoose which emails you get: https://club.example/settings/notifications\n"
        );
    }

    #[test]
    fn a_reminder_names_its_event_by_its_link() {
        let id = Uuid::now_v7();
        assert_eq!(event_of(&format!("/events/{id}")), Some(id));
        assert_eq!(event_of("/events/x"), None);
        assert_eq!(event_of("/c/chess"), None);
    }

    #[test]
    fn security_emails_offer_no_way_out_but_say_where_to_tell_us() {
        let links = Links::from_vars(|n| (n == "APP_PUBLIC_URL").then(|| "https://club.example".to_owned()));
        let body = "An admin helped you get back into your account. If this wasn't you, change your password \
                    and tell us.";
        let restored = compose(&due(Type::AccessRestored, Some(body), Some("/settings/security")), "a@x.org", &links);
        assert_eq!(restored.unsubscribe, None);
        assert!(!restored.text.contains("Choose which emails"), "{}", restored.text);
        assert!(!restored.text.to_lowercase().contains("reply to this email"), "{}", restored.text);
        assert!(restored.text.ends_with("Locked out or something wrong? Tell us: https://club.example/cant-log-in\n"));
        for kind in [Type::TwoFactorReset, Type::SignInMethodChanged, Type::PasswordResetLink, Type::SignInLink] {
            let email = compose(&due(kind, None, None), "a@x.org", &links);
            assert_eq!(email.unsubscribe, None, "{kind:?}");
            assert!(!email.text.contains("Choose which emails"), "{kind:?}");
        }
    }

    #[test]
    fn a_security_email_says_tell_us_where_the_app_names_help_and_feedback() {
        let links = Links::from_vars(|n| (n == "APP_PUBLIC_URL").then(|| "https://club.example".to_owned()));
        let body = "Log in with the temporary password the admin gave you, then choose your own. If you didn't ask for \
                    this, tell us in Help & feedback.\nWe also removed 1 personal token.";
        let email = compose(&due(Type::AdminPasswordReset, Some(body), Some("/settings/security")), "a@x.org", &links);
        assert!(
            email.text.starts_with(
                "Log in with the temporary password the admin gave you, then choose your own. If you didn't ask for \
                 this, tell us.\nWe also removed 1 personal token.\n\n"
            ),
            "{}",
            email.text
        );
        assert!(email.text.ends_with("Locked out or something wrong? Tell us: https://club.example/cant-log-in\n"));
        // only a security email: a body that isn't one stays as it is
        let plain =
            compose(&due(Type::ClubApproved, Some("Then tell us in Help & feedback."), None), "a@x.org", &links);
        assert!(plain.text.starts_with("Then tell us in Help & feedback."), "{}", plain.text);
    }

    /// #1543: the SQL above clears links of the secret-carrying types by name; each list is `Type::carries_secret()`.
    #[test]
    fn the_queries_clear_exactly_the_secret_types() {
        let want: std::collections::BTreeSet<String> =
            Type::ALL.iter().filter(|t| t.carries_secret()).map(|t| t.name()).collect();
        let source = include_str!("email.rs");
        let needle = ["type IN", " ("].concat();
        let lists: Vec<&str> = source
            .match_indices(&needle)
            .map(|(at, found)| {
                let rest = &source[at + found.len()..];
                &rest[..rest.find(')').unwrap_or(0)]
            })
            .collect();
        assert_eq!(lists.len(), 4, "every query that clears a link");
        for list in lists {
            let got: std::collections::BTreeSet<String> =
                list.split(',').map(|n| n.trim().trim_matches('\'').to_owned()).collect();
            assert_eq!(got, want, "{list}");
        }
    }
}
