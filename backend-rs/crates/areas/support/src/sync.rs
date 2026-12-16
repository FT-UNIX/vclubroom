//! Keeps the app and the tracker in step (Java's `TrackerSyncJob`, in the worker). Sending (tickets, then reporters'
//! replies) is safe on several instances, and next to Java's job while both run: rows are claimed with `FOR UPDATE
//! SKIP LOCKED`. Its first failure ends the run, since the tracker is probably down, unless the tracker refused only
//! that ticket (#1200: a missing label), which is marked and skipped. Reading asks the tracker what changed since the
//! cursor: one reader at a time across both backends (the cursor row is locked), with an overlap, as the tracker
//! counts in whole seconds. Asking instead of being told (webhooks) means nothing is lost while the backend restarts:
//! Forgejo doesn't retry a webhook that failed.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Duration;

use platform::db::PgPool;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::issue_text::{self, Reporter};
use crate::model::{Author, Status, TicketType, backoff};
use crate::notices::{self, About};
use crate::tracker::{IssueChange, LinkedWork, NewIssue, Tracker};

/// Java's `app.support.sync-interval`: the first run after it, then that long after each run ends.
pub const EVERY: Duration = Duration::from_secs(30);
const BATCH: i64 = 20;
/// The tracker counts in whole seconds: each read goes back this far before the cursor.
const OVERLAP: time::Duration = time::Duration::minutes(2);
/// #1428: replies skipped as not the team's, so the overlap doesn't ask and log again (the newest this many).
const SKIPPED_KEPT: usize = 1000;

/// What the sync keeps between runs: the tracker and the comments it has skipped.
#[derive(Debug)]
pub struct Sync {
    pub tracker: Tracker,
    /// The app's address, without a trailing slash: the page a ticket was sent from.
    pub public_url: String,
    skipped: Mutex<VecDeque<i64>>,
}

impl Sync {
    #[must_use]
    pub fn new(tracker: Tracker, public_url: &str) -> Self {
        Self { tracker, public_url: public_url.trim_end_matches('/').to_owned(), skipped: Mutex::new(VecDeque::new()) }
    }

    fn skipped(&self, comment: i64) -> bool {
        self.skipped.lock().expect("not poisoned").contains(&comment)
    }

    fn skip(&self, comment: i64) {
        let mut skipped = self.skipped.lock().expect("not poisoned");
        skipped.push_back(comment);
        if skipped.len() > SKIPPED_KEPT {
            skipped.pop_front();
        }
    }
}

/// The worker's task: the three steps in Java's order, every [`EVERY`] after the last run ends, until `stop`.
pub async fn sync_periodically(pool: PgPool, sync: Sync, stop: impl Future<Output = ()>) {
    tokio::pin!(stop);
    loop {
        tokio::select! {
            () = &mut stop => return,
            () = tokio::time::sleep(EVERY) => {}
        }
        let now = crate::model::now();
        if let Err(e) = send_tickets(&pool, &sync, now).await {
            tracing::error!(error = %e, "Sending tickets to the tracker failed");
        }
        if let Err(e) = send_replies(&pool, &sync, now).await {
            tracing::error!(error = %e, "Sending replies to the tracker failed");
        }
        if let Err(e) = read_changes(&pool, &sync, crate::model::now()).await {
            tracing::error!(error = %e, "Reading the tracker's changes failed");
        }
    }
}

/// Tickets the tracker doesn't have yet and that are due, oldest first, as issues.
///
/// # Errors
/// The database's.
pub async fn send_tickets(pool: &PgPool, sync: &Sync, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let due = sqlx::query!(
        r#"SELECT id, number, reporter_id, contact_email, type AS kind, title, description, page_url, user_agent,
                  tracker_attempts
           FROM support.tickets
           WHERE tracker_issue IS NULL AND (tracker_next_attempt_at IS NULL OR tracker_next_attempt_at <= $1)
           ORDER BY created_at
           LIMIT $2
           FOR UPDATE SKIP LOCKED"#,
        now,
        BATCH
    )
    .fetch_all(&mut *tx)
    .await?;
    let ids: Vec<Uuid> = due.iter().filter_map(|t| t.reporter_id).collect();
    let reporters = identity::summaries(&mut *tx, &ids).await?;
    for t in due {
        let Some(kind) = TicketType::parse(&t.kind) else { continue }; // a newer release's type: left to it
        let reporter = t
            .reporter_id
            .and_then(|id| reporters.get(&id))
            .map(|u| Reporter { display_name: u.display_name.clone(), login: u.login.clone() });
        let text = issue_text::Ticket {
            number: t.number,
            kind,
            title: &t.title,
            description: &t.description,
            page_url: t.page_url.as_deref(),
            user_agent: t.user_agent.as_deref(),
            reporter_id: t.reporter_id,
            contact_email: t.contact_email.as_deref(),
        };
        let issue = NewIssue {
            ticket_id: t.id,
            number: t.number,
            kind,
            title: issue_text::title(&text),
            body: issue_text::body(&text, reporter.as_ref(), &sync.public_url),
            retry: t.tracker_attempts > 0,
        };
        match sync.tracker.create_issue(&issue).await {
            Ok(number) => {
                sqlx::query!(
                    "UPDATE support.tickets SET tracker_issue = $2, tracker_last_error = NULL, tracker_refused_at = NULL,
                       tracker_next_attempt_at = NULL, status = CASE WHEN status = 'RECEIVED' THEN 'OPEN' ELSE status END,
                       updated_at = $3
                     WHERE id = $1",
                    t.id,
                    number,
                    now
                )
                .execute(&mut *tx)
                .await?;
            }
            Err(e) => {
                tracing::warn!(
                    "Ticket {} not sent to the tracker (attempt {}): {e}",
                    crate::model::reference(t.number),
                    t.tracker_attempts + 1
                );
                // #1200: refused, it keeps being tried (hourly) but no longer counts as the sync being late
                sqlx::query!(
                    "UPDATE support.tickets SET tracker_refused_at = $2, tracker_attempts = tracker_attempts + 1,
                       tracker_last_error = $3, tracker_next_attempt_at = $4
                     WHERE id = $1",
                    t.id,
                    e.refused.then_some(now),
                    e.message,
                    now + backoff(t.tracker_attempts + 1)
                )
                .execute(&mut *tx)
                .await?;
                if !e.refused {
                    break; // the tracker is down: the others would fail too
                }
            }
        }
    }
    tx.commit().await
}

/// Reporters' replies, once their ticket's issue exists (E17-S03).
///
/// # Errors
/// The database's.
pub async fn send_replies(pool: &PgPool, sync: &Sync, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let due = sqlx::query!(
        r#"SELECT m.id, m.body, m.tracker_attempts, t.number, t.reporter_id, t.tracker_issue AS "issue!"
           FROM support.ticket_messages m JOIN support.tickets t ON t.id = m.ticket_id
           WHERE m.author = 'REPORTER' AND m.tracker_comment_id IS NULL AND t.tracker_issue IS NOT NULL
             AND (m.tracker_next_attempt_at IS NULL OR m.tracker_next_attempt_at <= $1)
           ORDER BY m.created_at
           LIMIT $2
           FOR UPDATE OF m SKIP LOCKED"#,
        now,
        BATCH
    )
    .fetch_all(&mut *tx)
    .await?;
    for m in due {
        let reporter = match m.reporter_id {
            Some(id) => identity::summaries(&mut *tx, &[id]).await?.remove(&id),
            None => None,
        }
        .map(|u| Reporter { display_name: u.display_name, login: u.login });
        let body = issue_text::reply(reporter.as_ref(), &m.body);
        match sync.tracker.add_reporter_reply(m.issue, m.id, &body, m.tracker_attempts > 0).await {
            Ok(comment) => {
                sqlx::query!(
                    "UPDATE support.ticket_messages SET tracker_comment_id = $2, tracker_last_error = NULL,
                       tracker_next_attempt_at = NULL
                     WHERE id = $1",
                    m.id,
                    comment
                )
                .execute(&mut *tx)
                .await?;
            }
            Err(e) => {
                tracing::warn!(
                    "Reply on {} not sent to the tracker (attempt {}): {e}",
                    crate::model::reference(m.number),
                    m.tracker_attempts + 1
                );
                sqlx::query!(
                    "UPDATE support.ticket_messages SET tracker_attempts = tracker_attempts + 1,
                       tracker_last_error = $2, tracker_next_attempt_at = $3
                     WHERE id = $1",
                    m.id,
                    e.message,
                    now + backoff(m.tracker_attempts + 1)
                )
                .execute(&mut *tx)
                .await?;
                break;
            }
        }
    }
    tx.commit().await
}

/// The team's answers, then status changes (E17-S03), then linked work (E18-S03). Each answer and status is told to
/// the reporter once: changes read again are skipped. Answers come first, so a question asked with the waiting label
/// counts as the newest message.
///
/// # Errors
/// The database's.
pub async fn read_changes(pool: &PgPool, sync: &Sync, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let Some(read_until) =
        sqlx::query_scalar!("SELECT read_until FROM support.tracker_cursor WHERE id = 1 FOR UPDATE SKIP LOCKED")
            .fetch_optional(&mut *tx)
            .await?
    else {
        return Ok(()); // another instance, or Java, is reading
    };
    let changes = match sync.tracker.changes_since(read_until - OVERLAP).await {
        Ok(changes) => changes,
        Err(e) => {
            tracing::warn!("Could not read the tracker's changes: {e}");
            return cursor_failed(tx, &e.message).await;
        }
    };
    for comment in &changes.comments {
        if comment.by_tracker || sync.skipped(comment.id) {
            continue;
        }
        let known = sqlx::query_scalar!(
            r#"SELECT EXISTS (SELECT 1 FROM support.ticket_messages WHERE tracker_comment_id = $1) AS "known!""#,
            comment.id
        )
        .fetch_one(&mut *tx)
        .await?;
        if known {
            continue;
        }
        let (Some(answer), Some(ticket)) =
            (team_reply(comment.body.as_deref()), by_issue(&mut tx, comment.issue).await?)
        else {
            continue;
        };
        let staff = match sync.tracker.is_staff(comment.author.as_deref(), now).await {
            Ok(staff) => staff,
            Err(e) if e.refused => false, // Forgejo refused this login: not staff
            Err(e) => {
                // the tracker, not this person: stop, read again next run
                tracing::error!("Could not check who wrote a reply on the tracker: {e}");
                return cursor_failed(tx, &e.message).await;
            }
        };
        if !staff {
            // #1428: only the support team answers
            tracing::warn!(
                "Skipped a /reply on tracker issue {} by {}: not on the support team",
                comment.issue,
                comment.author.as_deref().unwrap_or("null")
            );
            sync.skip(comment.id);
            continue;
        }
        let message = Uuid::now_v7();
        sqlx::query!(
            "INSERT INTO support.ticket_messages (id, ticket_id, author, body, tracker_comment_id, tracker_attempts,
               created_at)
             VALUES ($1, $2, 'TEAM', $3, $4, 0, $5)",
            message,
            ticket.id,
            answer,
            comment.id,
            now
        )
        .execute(&mut *tx)
        .await?;
        notices::replied(&mut tx, ticket.about(), message, &answer).await?;
    }
    follow_statuses(&mut tx, &changes.issues, now).await?;
    // every ticket linked to it follows
    for work in &changes.work {
        sqlx::query!(
            "UPDATE support.ticket_links SET title = $2, state = $3, milestone = $4, released = $5, updated_at = $6
             WHERE issue = $1",
            work.issue,
            work.title,
            work.state.name(),
            work.milestone,
            work.released,
            now
        )
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query!("UPDATE support.tracker_cursor SET read_until = $1, last_error = NULL WHERE id = 1", now)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

/// Status changes, and each ticket's linked work, as the tracker's issues have them now.
async fn follow_statuses(
    conn: &mut PgConnection,
    issues: &[IssueChange],
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    for issue in issues {
        let Some(ticket) = by_issue(&mut *conn, issue.number).await? else { continue };
        replace_links(&mut *conn, ticket.id, &issue.links, now).await?;
        if issue.status == ticket.status {
            continue;
        }
        // "Waiting on the reporter" while their answer is the newest message: the label is out of date, it goes with
        // the reply.
        let newest = sqlx::query!(
            "SELECT author, body FROM support.ticket_messages WHERE ticket_id = $1 ORDER BY created_at DESC LIMIT 1",
            ticket.id
        )
        .fetch_optional(&mut *conn)
        .await?;
        let newest = newest.and_then(|m| Author::parse(&m.author).map(|a| (a, m.body)));
        if issue.status == Status::WaitingOnReporter && matches!(newest, Some((Author::Reporter, _))) {
            continue;
        }
        sqlx::query!(
            "UPDATE support.tickets SET status = $2, updated_at = $3 WHERE id = $1",
            ticket.id,
            issue.status.name(),
            now
        )
        .execute(&mut *conn)
        .await?;
        let question = newest.and_then(|(author, body)| (author == Author::Team).then_some(body));
        notices::status_changed(&mut *conn, ticket.about(), issue.status, question.as_deref(), now).await?;
    }
    Ok(())
}

async fn cursor_failed(mut tx: sqlx::Transaction<'_, sqlx::Postgres>, error: &str) -> Result<(), sqlx::Error> {
    sqlx::query!("UPDATE support.tracker_cursor SET last_error = $1 WHERE id = 1", error).execute(&mut *tx).await?;
    tx.commit().await
}

/// The team's rule in the tracker: a comment reaches the reporter only if it starts with `/reply`. Every other comment
/// stays between the team, so forgetting the prefix keeps a note private instead of publishing it. Java's
/// `^\s*/reply\b[ \t]*\R?`, any case: "/reply Thanks, fixed!" is "Thanks, fixed!"; anything else, or nothing after
/// it, is None.
#[must_use]
pub fn team_reply(comment: Option<&str>) -> Option<String> {
    let comment = comment?;
    let rest = comment.trim_start_matches([' ', '\t', '\n', '\x0b', '\x0c', '\r']);
    let command = rest.get(..6).filter(|c| c.eq_ignore_ascii_case("/reply"))?;
    let rest = &rest[command.len()..];
    if rest.chars().next().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_') {
        return None; // "/replying": not the command
    }
    let rest = rest.trim_start_matches([' ', '\t']);
    let rest = ["\r\n", "\n", "\r", "\u{85}", "\u{2028}", "\u{2029}", "\x0b", "\x0c"]
        .iter()
        .find_map(|eol| rest.strip_prefix(eol))
        .unwrap_or(rest);
    let text = domain::text::java_strip(rest);
    (!text.is_empty()).then(|| text.to_owned())
}

/// A ticket the tracker has an issue for.
struct Known {
    id: Uuid,
    number: i64,
    reporter: Option<Uuid>,
    title: String,
    status: Status,
}

impl Known {
    fn about(&self) -> About<'_> {
        About { id: self.id, number: self.number, reporter: self.reporter, title: &self.title }
    }
}

/// The ticket of this tracker issue; a newer release's type or status is left to it.
async fn by_issue(conn: &mut PgConnection, issue: i32) -> Result<Option<Known>, sqlx::Error> {
    let row = sqlx::query!(
        "SELECT id, number, reporter_id, title, type AS kind, status FROM support.tickets WHERE tracker_issue = $1",
        issue
    )
    .fetch_optional(conn)
    .await?;
    Ok(row.and_then(|r| {
        TicketType::parse(&r.kind)?;
        Some(Known {
            id: r.id,
            number: r.number,
            reporter: r.reporter_id,
            title: r.title,
            status: Status::parse(&r.status)?,
        })
    }))
}

/// What the support issue depends on now: links that are gone go, new ones come.
async fn replace_links(
    conn: &mut PgConnection,
    ticket: Uuid,
    work: &[LinkedWork],
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM support.ticket_links WHERE ticket_id = $1", ticket).execute(&mut *conn).await?;
    for w in work {
        sqlx::query!(
            "INSERT INTO support.ticket_links (ticket_id, issue, title, state, milestone, released, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
            ticket,
            w.issue,
            w.title,
            w.state.name(),
            w.milestone,
            w.released,
            now
        )
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::team_reply;

    #[test]
    fn only_a_reply_reaches_the_reporter() {
        assert_eq!(team_reply(Some("/reply Thanks, fixed!")).as_deref(), Some("Thanks, fixed!"));
        assert_eq!(team_reply(Some("  \n/REPLY\nLine one\nLine two  ")).as_deref(), Some("Line one\nLine two"));
        assert_eq!(team_reply(Some("/reply\r\n  indented")).as_deref(), Some("indented"));
        assert_eq!(team_reply(Some("/reply:yes")).as_deref(), Some(":yes"));
        for none in [None, Some(""), Some("/reply"), Some("/reply   \n  "), Some("/replying here"), Some("a /reply b")]
        {
            assert_eq!(team_reply(none), None, "{none:?}");
        }
    }
}
