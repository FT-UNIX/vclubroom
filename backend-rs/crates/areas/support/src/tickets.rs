//! Sending, reading and answering your own tickets (Java's `SupportController` and `SupportService`). Saving is all
//! these do: the worker's sync passes tickets and replies on to the tracker, so they work even while it is down.
//! Nobody else's tickets are visible here; the team uses the tracker.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use domain::problem::{FieldError, Problem};
use domain::text::{java_len, java_strip};
use platform::AppState;
use platform::http::{ApiProblem, Body, Me, PathParam};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::issue_text::page_for_report;
use crate::model::{Author, Status, TicketType, WorkState, reference};
use crate::notices::{self, About};

/// Tickets one person may send in 24 hours (Java's `app.support.daily-limit`).
pub const DAILY_LIMIT: i64 = 10;

/// A ticket as its reporter sees it (Java's `TicketView`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TicketView {
    pub number: i64,
    #[serde(rename = "ref")]
    pub reference: String,
    #[serde(rename = "type")]
    pub kind: TicketType,
    pub title: String,
    pub description: String,
    pub page_url: Option<String>,
    pub status: Status,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    #[serde(with = "platform::instant")]
    pub updated_at: OffsetDateTime,
}

/// One ticket with its conversation (E17-S03) and the development work it is linked to (E18-S03). `canReply`: until
/// it is closed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TicketDetails {
    #[serde(flatten)]
    pub ticket: TicketView,
    pub messages: Vec<MessageView>,
    pub can_reply: bool,
    pub linked_work: Vec<LinkedWorkView>,
}

/// One message as the reporter sees it. `delivered`: the team has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    pub id: Uuid,
    pub author: Author,
    pub body: String,
    pub delivered: bool,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
}

/// Linked work as the reporter sees it: "E09-S04", "Edit, delete, pin and moderate", in progress, for v1.2.0.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedWorkView {
    #[serde(rename = "ref")]
    pub reference: String,
    pub title: String,
    pub state: WorkState,
    pub milestone: Option<String>,
    pub released: bool,
}

impl LinkedWorkView {
    /// A backlog title ("E09-S04 · Edit…") shows its reference; any other, the issue's number.
    #[must_use]
    pub fn of(issue: i32, title: &str, state: WorkState, milestone: Option<String>, released: bool) -> Self {
        let (reference, title) = match backlog_title(title) {
            Some((r, t)) => (r.to_owned(), t.to_owned()),
            None => (format!("#{issue}"), title.to_owned()),
        };
        Self { reference, title, state, milestone, released }
    }
}

/// Java's `^(E\d{2}(?:-S\d{2}(?:-T\d+)?)?) · (.+)$`.
fn backlog_title(title: &str) -> Option<(&str, &str)> {
    let (reference, rest) = title.split_once(" · ")?;
    let digits = |s: &str, n: Option<usize>| {
        !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) && n.is_none_or(|n| s.len() == n)
    };
    let mut parts = reference.split('-');
    let epic = parts.next()?.strip_prefix('E')?;
    let story = parts.next().map(|s| s.strip_prefix('S'));
    let task = parts.next().map(|t| t.strip_prefix('T'));
    let ok = digits(epic, Some(2))
        && match (story, task) {
            (None, None) => true,
            (Some(Some(s)), None) => digits(s, Some(2)),
            (Some(Some(s)), Some(Some(t))) => digits(s, Some(2)) && digits(t, None),
            _ => false,
        }
        && parts.next().is_none();
    // `.+` takes no line terminator, and Java's `matches` needs the whole title
    (ok && !rest.is_empty() && !rest.contains(['\n', '\r', '\u{85}', '\u{2028}', '\u{2029}']))
        .then_some((reference, rest))
}

/// What the form sends (Java's `CreateTicketRequest`). `pageUrl` and `userAgent` are optional context; only some
/// types keep them.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTicket {
    #[serde(rename = "type")]
    pub kind: Option<TicketType>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub page_url: Option<String>,
    pub user_agent: Option<String>,
}

/// A reply (Java's `ReplyRequest`).
#[derive(Debug, Clone, Deserialize)]
pub struct NewReply {
    pub body: Option<String>,
}

struct Check(Vec<FieldError>);

impl Check {
    fn fail(&mut self, field: &str, message: impl Into<String>) {
        self.0.push(FieldError { field: field.to_owned(), message: message.into() });
    }

    fn not_blank(&mut self, field: &str, value: Option<&str>, max: usize) {
        if value.is_none_or(|v| java_strip(v).is_empty()) {
            self.fail(field, "must not be blank");
        }
        self.size(field, value, max);
    }

    fn size(&mut self, field: &str, value: Option<&str>, max: usize) {
        if value.is_some_and(|v| java_len(v) > max) {
            self.fail(field, format!("size must be between 0 and {max}"));
        }
    }

    fn done(self) -> Result<(), ApiProblem> {
        if self.0.is_empty() { Ok(()) } else { Err(Problem::validation_failed(self.0).into()) }
    }
}

impl NewTicket {
    /// Java's bean validation, in Java's words.
    ///
    /// # Errors
    /// 400 `VALIDATION_FAILED`, listing each field.
    pub fn validate(&self) -> Result<TicketType, ApiProblem> {
        let mut check = Check(Vec::new());
        if self.kind.is_none() {
            check.fail("type", "must not be null");
        }
        check.not_blank("title", self.title.as_deref(), 120);
        check.not_blank("description", self.description.as_deref(), 5000);
        check.size("pageUrl", self.page_url.as_deref(), 2000);
        check.size("userAgent", self.user_agent.as_deref(), 1000);
        check.done()?;
        self.kind.ok_or_else(|| Problem::validation_failed(Vec::new()).into()) // Some: checked above
    }
}

impl NewReply {
    /// # Errors
    /// 400 `VALIDATION_FAILED`.
    pub fn validate(&self) -> Result<&str, ApiProblem> {
        let mut check = Check(Vec::new());
        check.not_blank("body", self.body.as_deref(), 5000);
        check.done()?;
        self.body.as_deref().ok_or_else(|| Problem::validation_failed(Vec::new()).into()) // Some: checked above
    }
}

/// 404 `TICKET_NOT_FOUND`: not yours, or no such ticket.
fn not_found() -> ApiProblem {
    Problem::new(404, "TICKET_NOT_FOUND", "This request isn't available.").into()
}

/// Java's `trim`: stripped, at most `max` UTF-16 units (never splitting a character), None when blank.
#[must_use]
pub fn trim(value: Option<&str>, max: usize) -> Option<String> {
    let v = java_strip(value?);
    if v.is_empty() {
        return None;
    }
    let mut units = 0;
    let end = v
        .char_indices()
        .find(|(_, c)| {
            units += c.len_utf16();
            units > max
        })
        .map_or(v.len(), |(i, _)| i);
    Some(v[..end].to_owned())
}

/// Only a page of this app ("/c/chess?tab=x"): anything else is dropped rather than passed on to the team.
fn app_path(page_url: Option<&str>) -> Option<String> {
    // #1486 (SI-3): never a token, whatever the client sent
    page_url.filter(|p| p.starts_with('/') && !p.starts_with("//")).and_then(|p| trim(Some(&page_for_report(p)), 500))
}

/// Sends a ticket.
///
/// # Errors
/// 422 `TICKET_LIMIT_REACHED` past [`DAILY_LIMIT`] in 24 hours; the database's.
pub async fn submit(
    conn: &mut PgConnection,
    me: Uuid,
    kind: TicketType,
    form: &NewTicket,
    now: OffsetDateTime,
) -> Result<TicketView, ApiProblem> {
    let sent = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM support.tickets WHERE reporter_id = $1 AND created_at > $2"#,
        me,
        now - time::Duration::days(1)
    )
    .fetch_one(&mut *conn)
    .await?;
    if sent >= DAILY_LIMIT {
        // the port checklist: the limit as its own member, and no "Please"
        return Err(Problem::new(
            422,
            "TICKET_LIMIT_REACHED",
            format!("You have sent {DAILY_LIMIT} tickets in the last 24 hours. Try again tomorrow."),
        )
        .with("limit", DAILY_LIMIT.to_string())
        .into());
    }
    let title = java_strip(form.title.as_deref().unwrap_or_default()).to_owned();
    let description = java_strip(form.description.as_deref().unwrap_or_default()).to_owned();
    let page_url = app_path(form.page_url.as_deref());
    let user_agent = if kind.keeps_browser() { trim(form.user_agent.as_deref(), 300) } else { None };
    let id = Uuid::now_v7();
    let number = sqlx::query_scalar!(
        r#"INSERT INTO support.tickets (id, number, reporter_id, type, title, description, page_url, user_agent, status,
             tracker_attempts, created_at, updated_at)
           VALUES ($1, nextval('support.ticket_number_seq'), $2, $3, $4, $5, $6, $7, 'RECEIVED', 0, $8, $8)
           RETURNING number"#,
        id,
        me,
        kind.name(),
        title,
        description,
        page_url,
        user_agent,
        now
    )
    .fetch_one(&mut *conn)
    .await?;
    notices::submitted(conn, About { id, number, reporter: Some(me), title: &title }).await?;
    Ok(TicketView {
        number,
        reference: reference(number),
        kind,
        title,
        description,
        page_url,
        status: Status::Received,
        created_at: now,
        updated_at: now,
    })
}

/// Mine, newest first. A ticket of a type or status this release doesn't know is left out (Java's
/// `KnownValuesOnly`).
///
/// # Errors
/// The database's.
pub async fn mine(conn: &mut PgConnection, me: Uuid) -> Result<Vec<TicketView>, sqlx::Error> {
    let rows = sqlx::query!(
        r#"SELECT number, type AS kind, title, description, page_url, status, created_at, updated_at
           FROM support.tickets WHERE reporter_id = $1 ORDER BY created_at DESC"#,
        me
    )
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|r| {
            Some(TicketView {
                number: r.number,
                reference: reference(r.number),
                kind: TicketType::parse(&r.kind)?,
                title: r.title,
                description: r.description,
                page_url: r.page_url.as_deref().map(page_for_report), // #1486: older pages lose their keys too
                status: Status::parse(&r.status)?,
                created_at: r.created_at,
                updated_at: r.updated_at,
            })
        })
        .collect())
}

/// One of mine, with its id.
async fn find(conn: &mut PgConnection, me: Uuid, number: i64) -> Result<(Uuid, TicketView), ApiProblem> {
    let r = sqlx::query!(
        r#"SELECT id, number, type AS kind, title, description, page_url, status, created_at, updated_at
           FROM support.tickets WHERE number = $1 AND reporter_id = $2"#,
        number,
        me
    )
    .fetch_optional(conn)
    .await?
    .ok_or_else(not_found)?;
    let (Some(kind), Some(status)) = (TicketType::parse(&r.kind), Status::parse(&r.status)) else {
        return Err(not_found());
    };
    let view = TicketView {
        number: r.number,
        reference: reference(r.number),
        kind,
        title: r.title,
        description: r.description,
        page_url: r.page_url.as_deref().map(page_for_report), // #1486: older pages lose their keys too
        status,
        created_at: r.created_at,
        updated_at: r.updated_at,
    };
    Ok((r.id, view))
}

/// One of mine with its conversation and linked work.
///
/// # Errors
/// 404 `TICKET_NOT_FOUND`; the database's.
pub async fn details(conn: &mut PgConnection, me: Uuid, number: i64) -> Result<TicketDetails, ApiProblem> {
    let (id, ticket) = find(conn, me, number).await?;
    let messages = sqlx::query!(
        "SELECT id, author, body, tracker_comment_id, created_at FROM support.ticket_messages
         WHERE ticket_id = $1 ORDER BY created_at",
        id
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .filter_map(|m| {
        Some(MessageView {
            id: m.id,
            author: Author::parse(&m.author)?,
            body: m.body,
            delivered: m.tracker_comment_id.is_some(),
            created_at: m.created_at,
        })
    })
    .collect();
    let linked_work = sqlx::query!(
        "SELECT issue, title, state, milestone, released FROM support.ticket_links WHERE ticket_id = $1 ORDER BY issue",
        id
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .filter_map(|w| Some(LinkedWorkView::of(w.issue, &w.title, WorkState::parse(&w.state)?, w.milestone, w.released)))
    .collect();
    let can_reply = !ticket.status.closed();
    Ok(TicketDetails { ticket, messages, can_reply, linked_work })
}

/// A reply on my ticket, while it is open (E17-S03). The reporter answered: no longer waiting for them.
///
/// # Errors
/// 404 `TICKET_NOT_FOUND`; 422 `TICKET_CLOSED`; the database's.
pub async fn reply(
    conn: &mut PgConnection,
    me: Uuid,
    number: i64,
    body: &str,
    now: OffsetDateTime,
) -> Result<MessageView, ApiProblem> {
    let (id, ticket) = find(conn, me, number).await?;
    if ticket.status.closed() {
        // HR-8 (#598 F2, both backends): "request", never "ticket", until reopening ships (#1665)
        return Err(Problem::new(
            422,
            "TICKET_CLOSED",
            "This request is closed. If you still need help, send a new one.",
        )
        .into());
    }
    sqlx::query!(
        "UPDATE support.tickets SET status = CASE WHEN status = 'WAITING_ON_REPORTER' THEN 'OPEN' ELSE status END,
           updated_at = $2
         WHERE id = $1",
        id,
        now
    )
    .execute(&mut *conn)
    .await?;
    let message = MessageView {
        id: Uuid::now_v7(),
        author: Author::Reporter,
        body: java_strip(body).to_owned(),
        delivered: false,
        created_at: now,
    };
    sqlx::query!(
        "INSERT INTO support.ticket_messages (id, ticket_id, author, body, tracker_attempts, created_at)
         VALUES ($1, $2, 'REPORTER', $3, 0, $4)",
        message.id,
        id,
        message.body,
        now
    )
    .execute(&mut *conn)
    .await?;
    Ok(message)
}

pub(crate) async fn post_ticket(
    State(state): State<AppState>,
    Me(me): Me,
    Body(form): Body<NewTicket>,
) -> Result<(StatusCode, Json<TicketView>), ApiProblem> {
    let kind = form.validate()?;
    let mut tx = state.pool.begin().await?;
    let view = submit(&mut tx, me.0, kind, &form, crate::model::now()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view)))
}

pub(crate) async fn get_mine(State(state): State<AppState>, Me(me): Me) -> Result<Json<Vec<TicketView>>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(mine(&mut conn, me.0).await?))
}

pub(crate) async fn get_one(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(number): PathParam<i64>,
) -> Result<Json<TicketDetails>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(details(&mut conn, me.0, number).await?))
}

pub(crate) async fn post_reply(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(number): PathParam<i64>,
    Body(form): Body<NewReply>,
) -> Result<(StatusCode, Json<MessageView>), ApiProblem> {
    let body = form.validate()?;
    let mut tx = state.pool.begin().await?;
    let message = reply(&mut tx, me.0, number, body, crate::model::now()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(message)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backlog_titles_show_their_reference() {
        let w = |t: &str| LinkedWorkView::of(12, t, WorkState::Planned, None, false);
        assert_eq!(
            (w("E09-S04 · Edit it").reference, w("E09-S04 · Edit it").title),
            ("E09-S04".into(), "Edit it".into())
        );
        assert_eq!(w("E09 · An epic").reference, "E09");
        assert_eq!(w("E09-S04-T12 · A task").reference, "E09-S04-T12");
        for other in ["E9-S04 · x", "E09-S4 · x", "E09-X04 · x", "Fix the thing", "E09-S04 · ", "E09-S04-T · x"] {
            assert_eq!(w(other).reference, "#12", "{other}");
            assert_eq!(w(other).title, other);
        }
    }

    #[test]
    fn trimming_counts_as_java_does() {
        assert_eq!(trim(Some("  "), 5), None);
        assert_eq!(trim(Some(" abcdef "), 3).as_deref(), Some("abc"));
        assert_eq!(trim(Some("a😀b"), 2).as_deref(), Some("a"), "an emoji is 2 units and isn't split");
        assert_eq!(app_path(Some("//evil.example")), None);
        assert_eq!(app_path(Some("https://x")), None);
        assert_eq!(app_path(Some("/c/chess")).as_deref(), Some("/c/chess"));
    }

    #[test]
    fn validation_names_each_field_in_javas_words() {
        let form = NewTicket {
            kind: None,
            title: Some(" ".into()),
            description: Some("x".repeat(5001)),
            page_url: None,
            user_agent: Some("u".repeat(1001)),
        };
        let p = form.validate().unwrap_err().0;
        assert_eq!(p.code, "VALIDATION_FAILED");
        let fields: Vec<(&str, &str)> = p.errors.iter().map(|e| (e.field.as_str(), e.message.as_str())).collect();
        assert_eq!(
            fields,
            [
                ("type", "must not be null"),
                ("title", "must not be blank"),
                ("description", "size must be between 0 and 5000"),
                ("userAgent", "size must be between 0 and 1000"),
            ]
        );
        assert!(NewReply { body: None }.validate().is_err());
    }
}
