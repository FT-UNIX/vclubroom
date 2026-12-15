//! "I can't log in" (E37-S06, #1546; Java's `CantLogInController` and `SupportService.submitCantLogIn`): a request
//! from the sign-in page, without an account. It becomes a ticket the team answers by email.
//!
//! Counted per (email, address), so a stranger typing someone's email can't use up theirs: past three a day from one
//! address, the next five join that email's open ticket (staff see both) and the rest are dropped, all answered as
//! any other; a new address once ten have asked for the email that day is refused in words that say nothing about
//! other requests, so it takes ten addresses, not one, to stop the owner asking. The answer is the same whether the
//! request opened a ticket or joined one, and never carries the ticket's number: it would tell a stranger a request
//! exists for that address.

use std::sync::OnceLock;

use axum::extract::State;
use axum::http::StatusCode;
use axum::{Extension, Json};
use domain::problem::Problem;
use domain::text::java_strip;
use platform::AppState;
use platform::address::AddressHasher;
use platform::http::{ApiProblem, Body, RequestContext};
use serde::Deserialize;
use serde_json::{Map, Value};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::model::{Status, reference};
use crate::tickets::trim;

/// Requests a day from one address for one email that open a ticket.
pub const PER_ADDRESS: i64 = 3;
/// Past those, this many more from that address join the open ticket; the rest are dropped unsaid.
pub const APPENDS: i64 = 5;
/// Distinct addresses a day for one email; a new one past it is refused. One address can't reach it.
pub const ADDRESSES: i64 = 10;

static HASHER: OnceLock<AddressHasher> = OnceLock::new();

/// Takes the server's secret (`APP_TWO_FACTOR_KEY`, Java's key for these hashes) once, at start-up.
pub fn configure(var: impl Fn(&str) -> Option<String>) {
    let _ = HASHER.set(AddressHasher::new(var("APP_TWO_FACTOR_KEY").as_deref()));
}

fn hasher() -> &'static AddressHasher {
    HASHER.get_or_init(|| AddressHasher::new(None))
}

/// What the form sends. `what`: `LOST_42`, `NO_PASSWORD`, `FORGOT_PASSWORD`, or anything else for "something else".
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Form {
    pub forty_two_login: Option<String>,
    pub display_name: Option<String>,
    pub email: Option<String>,
    pub what: Option<String>,
    pub proof: Option<String>,
}

/// Java's `[^\s@]+@[^\s@]+\.[^\s@]+`, matched whole: something, @, something, a dot, something, none of it an @
/// or whitespace. The dot is the last one that leaves something after it.
fn email_shaped(email: &str) -> bool {
    let space = |c: char| matches!(c, ' ' | '\t' | '\n' | '\x0b' | '\x0c' | '\r');
    let Some((local, domain)) = email.split_once('@') else { return false };
    if local.is_empty() || email.contains(space) || domain.contains('@') {
        return false;
    }
    domain.char_indices().any(|(i, c)| c == '.' && i > 0 && i + 1 < domain.len())
}

fn dash(value: Option<&str>) -> &str {
    match value.map(java_strip) {
        Some(v) if !v.is_empty() => v,
        _ => "-",
    }
}

/// The reason as stored, and the ticket's description (Java's words).
fn describe(form: &Form) -> (&'static str, String) {
    let (reason, what) = match form.what.as_deref() {
        Some("LOST_42") => ("LOST_42", "I lost access to my 42 account"),
        Some("NO_PASSWORD") => ("NO_PASSWORD", "I never set a password and 42 login doesn't work"),
        Some("FORGOT_PASSWORD") => ("FORGOT_PASSWORD", "I forgot my password"),
        _ => ("OTHER", "Something else"),
    };
    let description = format!(
        "What happened: {what}\n42 login: {}\nClubroom display name: {}\nTo check it's them: {}",
        trim(Some(dash(form.forty_two_login.as_deref())), 64).unwrap_or_default(),
        trim(Some(dash(form.display_name.as_deref())), 100).unwrap_or_default(),
        trim(Some(dash(form.proof.as_deref())), 2000).unwrap_or_default(),
    );
    (reason, description)
}

/// Past the first requests from one address, a request is added to the email's open ticket; otherwise it opens one.
/// The ticket's id and number.
async fn file_ticket(
    conn: &mut PgConnection,
    email: &str,
    reason: &str,
    description: &str,
    from_here: i64,
    now: OffsetDateTime,
) -> Result<(Uuid, i64), sqlx::Error> {
    let open = if from_here < PER_ADDRESS {
        None
    } else {
        sqlx::query!(
            "SELECT id, number, status FROM support.tickets WHERE lower(contact_email) = lower($1)
             ORDER BY created_at DESC LIMIT 1",
            email
        )
        .fetch_optional(&mut *conn)
        .await?
        .filter(|t| Status::parse(&t.status).is_some_and(|s| !s.closed()))
    };
    let filed = if let Some(open) = open {
        sqlx::query!(
            "INSERT INTO support.ticket_messages (id, ticket_id, author, body, tracker_attempts, created_at)
             VALUES ($1, $2, 'REPORTER', $3, 0, $4)",
            Uuid::now_v7(),
            open.id,
            format!("Another Can't log in request for this email:\n{description}"),
            now
        )
        .execute(&mut *conn)
        .await?;
        sqlx::query!(
            "UPDATE support.tickets SET status = CASE WHEN status = 'WAITING_ON_REPORTER' THEN 'OPEN' ELSE status END,
               updated_at = $2
             WHERE id = $1",
            open.id,
            now
        )
        .execute(&mut *conn)
        .await?;
        (open.id, open.number)
    } else {
        let id = Uuid::now_v7();
        let number = sqlx::query_scalar!(
            r#"INSERT INTO support.tickets (id, number, reporter_id, contact_email, cant_log_in_reason, type, title,
                 description, status, tracker_attempts, created_at, updated_at)
               VALUES ($1, nextval('support.ticket_number_seq'), NULL, $2, $3, 'CANT_LOG_IN', 'Can''t log in', $4,
                 'RECEIVED', 0, $5, $5)
               RETURNING number"#,
            id,
            email,
            reason,
            description,
            now
        )
        .fetch_one(&mut *conn)
        .await?;
        (id, number)
    };
    Ok(filed)
}

/// Saves the request. `from`: the address's keyed hash. Answers the ticket's reference, for the caller's logs only
/// (None when dropped): the form never shows it.
///
/// # Errors
/// 400 `EMAIL_MISSING`; 422 `CANT_LOG_IN_LIMIT`; the database's.
pub async fn submit(
    conn: &mut PgConnection,
    form: &Form,
    from: Option<&str>,
    now: OffsetDateTime,
) -> Result<Option<String>, ApiProblem> {
    let email = java_strip(form.email.as_deref().unwrap_or_default());
    if email.is_empty() || !email_shaped(email) || domain::text::java_len(email) > 320 {
        return Err(Problem::new(400, "EMAIL_MISSING", "Add an email so we can answer you.").into());
    }
    let lower = email.to_lowercase();
    // two at once for one email are counted one after the other (#1535's race), with Java's key
    sqlx::query!("SELECT pg_advisory_xact_lock(hashtextextended($1, 1546))", lower).execute(&mut *conn).await?;
    let day_ago = now - time::Duration::days(1);
    let from_here = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM support.cant_log_in_requests
           WHERE email = $1 AND requested_from IS NOT DISTINCT FROM $2 AND created_at > $3"#,
        lower,
        from,
        day_ago
    )
    .fetch_one(&mut *conn)
    .await?;
    let addresses = sqlx::query_scalar!(
        r#"SELECT count(DISTINCT coalesce(requested_from, '')) AS "n!" FROM support.cant_log_in_requests
           WHERE email = $1 AND created_at > $2"#,
        lower,
        day_ago
    )
    .fetch_one(&mut *conn)
    .await?;
    if from_here == 0 && addresses >= ADDRESSES {
        return Err(Problem::new(
            422,
            "CANT_LOG_IN_LIMIT",
            "We can't take another request for this email address today. If it's urgent, email \
             support@clubroom.ft-unix.club from that address.",
        )
        .into());
    }
    if from_here >= PER_ADDRESS + APPENDS {
        return Ok(None); // the same {} answer; nothing kept
    }
    let (reason, description) = describe(form);
    let (ticket, number) = file_ticket(conn, email, reason, &description, from_here, now).await?;
    sqlx::query!(
        "INSERT INTO support.cant_log_in_requests (id, email, requested_from, ticket_id, created_at)
         VALUES ($1, $2, $3, $4, $5)",
        Uuid::now_v7(),
        lower,
        from,
        ticket,
        now
    )
    .execute(&mut *conn)
    .await?;
    Ok(Some(reference(number)))
}

pub(crate) async fn post(
    State(state): State<AppState>,
    Extension(context): Extension<RequestContext>,
    Body(form): Body<Form>,
) -> Result<(StatusCode, Json<Map<String, Value>>), ApiProblem> {
    let from = hasher().hash(context.client_ip);
    let mut tx = state.pool.begin().await?;
    submit(&mut tx, &form, Some(&from), crate::model::now()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Map::new())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_email_is_shaped_as_javas_pattern_says() {
        for ok in ["a@b.c", "ana@student.42lisboa.com", "x@y.z.w", "a.b@c.d"] {
            assert!(email_shaped(ok), "{ok}");
        }
        for not in ["", "a", "a@b", "@b.c", "a@.c", "a@b.", "a b@c.d", "a@b@c.d", "a@b.c\n"] {
            assert!(!email_shaped(not), "{not:?}");
        }
    }
}
