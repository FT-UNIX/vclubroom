//! What a ticket's reporter is told, in the design lead's words (help-requests.md HR-8, #598 F2): asked through
//! `notify::request` in the transaction that made the change, so a rolled-back change tells nobody. Only a ticket
//! with an account hears anything here: "Can't log in" requests are answered by email by the team (#1660 adds their
//! receipt). Every title is the email's subject too, bare (UXM-142), with no full stop (NT-1).
//!
//! Deliberate differences from Java's `SupportNotificationListener` before F2 (which F2 changed to these words too):
//! the receipt is email only, an answer is quoted to 80 characters, not 500, and only "waiting for you" and closing
//! tell the reporter about a status.

use notify::{Draft, Request, Type};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::model::{Status, reference};

/// How much of an answer or question the notice quotes.
pub const EXCERPT: usize = 80;

/// HS-10 (#1228): an answer with a link is never quoted; the link stays on the request's page.
pub const WITH_LINK: &str = "The team's answer includes a link. Read it on your request page.";

/// CLOSED's body, until reopening ships (#1665).
pub const CLOSED: &str = "The team closed it. If you still need help, send a new request from Help & feedback.";

/// CLOSED's body for a duplicate (help-requests.md's status table).
pub const DUPLICATE: &str = "Same as an earlier request. We'll tell you when it's fixed.";

/// The ticket a notice is about.
#[derive(Debug, Clone, Copy)]
pub struct About<'a> {
    pub id: Uuid,
    pub number: i64,
    pub reporter: Option<Uuid>,
    pub title: &'a str,
}

impl About<'_> {
    fn link(&self) -> String {
        format!("/support/{}", self.number)
    }

    /// `ticket` for the push's own title (`notify::hidden`), `requestTitle` for its body (HR-8: never the answer).
    fn data(&self) -> serde_json::Value {
        json!({ "ticket": reference(self.number), "requestTitle": self.title })
    }

    async fn tell(&self, conn: &mut PgConnection, draft: Draft) -> Result<(), sqlx::Error> {
        let Some(reporter) = self.reporter else { return Ok(()) };
        notify::request(conn, &Request { draft, recipients: vec![reporter], actor_id: None, through_busy: false }).await
    }
}

/// The receipt: email only (the type's own defaults: no bell, no push).
///
/// # Errors
/// The outbox insert failed.
pub async fn submitted(conn: &mut PgConnection, ticket: About<'_>) -> Result<(), sqlx::Error> {
    let draft = Draft {
        kind: Type::SupportTicketReceived,
        title: format!("We got your request {}", reference(ticket.number)),
        body: Some(format!(
            "We got your request \"{}\". We'll tell you here and in Clubroom when the team answers.",
            ticket.title
        )),
        link: Some(ticket.link()),
        data: ticket.data(),
        dedup_key: format!("SUPPORT_TICKET_RECEIVED:{}", ticket.id),
    };
    ticket.tell(conn, draft).await
}

/// The team answered (a `/reply` in the tracker).
///
/// # Errors
/// The outbox insert failed.
pub async fn replied(
    conn: &mut PgConnection,
    ticket: About<'_>,
    message: Uuid,
    answer: &str,
) -> Result<(), sqlx::Error> {
    let draft = Draft {
        kind: Type::SupportTicketReplied,
        title: format!("The Clubroom team answered your request {}", reference(ticket.number)),
        body: Some(excerpt(answer)),
        link: Some(ticket.link()),
        data: ticket.data(),
        dedup_key: format!("SUPPORT_TICKET_REPLIED:{message}"),
    };
    ticket.tell(conn, draft).await
}

/// The tracker changed the ticket's status. Only "waiting for you" and closing are told (HR-8); `question` is the
/// team's newest answer, which asked it. The dedup key is Java's, so whichever backend reads the change first tells.
///
/// # Errors
/// The outbox insert failed.
pub async fn status_changed(
    conn: &mut PgConnection,
    ticket: About<'_>,
    status: Status,
    question: Option<&str>,
    at: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let r = reference(ticket.number);
    let (kind, title, body) = match status {
        Status::WaitingOnReporter => (
            Type::SupportTicketUpdated,
            format!("We need your answer on request {r}"),
            question.map_or_else(|| ticket.title.to_owned(), excerpt),
        ),
        Status::Duplicate => (Type::SupportTicketClosed, format!("Request {r} is closed"), DUPLICATE.to_owned()),
        Status::Resolved | Status::Declined => {
            (Type::SupportTicketClosed, format!("Request {r} is closed"), CLOSED.to_owned())
        }
        Status::Received | Status::Open | Status::InProgress => return Ok(()),
    };
    let draft = Draft {
        kind,
        title,
        body: Some(body),
        link: Some(ticket.link()),
        data: ticket.data(),
        dedup_key: format!("SUPPORT_TICKET_STATUS:{}:{}:{}", ticket.id, status.name(), platform::instant::format(at)),
    };
    ticket.tell(conn, draft).await
}

/// What a notice quotes of someone's text: HS-10's line when it has a link, else its first [`EXCERPT`] characters
/// on one line, "…" when cut.
#[must_use]
pub fn excerpt(text: &str) -> String {
    if has_link(text) {
        return WITH_LINK.to_owned();
    }
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= EXCERPT {
        return line;
    }
    let mut cut: String = line.chars().take(EXCERPT - 1).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    cut
}

/// Java's `(?i)\b(?:[a-z][a-z0-9+.-]*://|www\.|[a-z0-9-]+(?:\.[a-z0-9-]+)+/)\S`: anything an email client would make
/// a link of: a scheme, a `www.` address, or a bare domain with a path.
#[must_use]
pub fn has_link(text: &str) -> bool {
    let b = text.as_bytes();
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let label = |c: u8| c.is_ascii_alphanumeric() || c == b'-';
    // a non-whitespace character starts at i (Java's \S, whitespace being ASCII's)
    let solid = |i: usize| b.get(i).is_some_and(|c| !matches!(c, b' ' | b'\t' | b'\n' | b'\x0b' | b'\x0c' | b'\r'));
    (0..b.len()).any(|start| {
        if !word(b[start]) || (start > 0 && word(b[start - 1])) {
            return false;
        }
        // a scheme
        if b[start].is_ascii_alphabetic() {
            let mut i = start + 1;
            while i < b.len() && (b[i].is_ascii_alphanumeric() || matches!(b[i], b'+' | b'.' | b'-')) {
                i += 1;
            }
            if b[i..].starts_with(b"://") && solid(i + 3) {
                return true;
            }
        }
        // www.
        if b.len() >= start + 4 && b[start..start + 4].eq_ignore_ascii_case(b"www.") && solid(start + 4) {
            return true;
        }
        // a domain with a path
        let mut i = start;
        let mut labels = 0;
        loop {
            let from = i;
            while i < b.len() && label(b[i]) {
                i += 1;
            }
            if i == from {
                break;
            }
            labels += 1;
            if i + 1 < b.len() && b[i] == b'.' && label(b[i + 1]) {
                i += 1;
            } else {
                break;
            }
        }
        labels >= 2 && b.get(i) == Some(&b'/') && solid(i + 1)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_are_what_javas_pattern_finds() {
        for linked in [
            "see https://example.org/x",
            "HTTP://EXAMPLE.ORG",
            "mailto-ish x+y.z://q",
            "go to www.example.org",
            "example.org/path",
            "a.b.c/d",
            "(www.x)",
        ] {
            assert!(has_link(linked), "{linked}");
        }
        for plain in [
            "nothing here",
            "example.org",
            "a sentence. Another/thing",
            "www. alone",
            "https:// nothing",
            "x_www.example.org",
            "",
        ] {
            assert!(!has_link(plain), "{plain}");
        }
    }

    #[test]
    fn an_excerpt_is_one_line_of_80_at_most() {
        assert_eq!(excerpt("Thanks,\n\nfixed  now!"), "Thanks, fixed now!");
        let long = "word ".repeat(30);
        let cut = excerpt(&long);
        assert_eq!(cut.chars().count(), 80);
        assert!(cut.ends_with("word…") || cut.ends_with("wor…"), "{cut}");
        assert_eq!(excerpt(&"é".repeat(80)), "é".repeat(80), "80 characters fit whole");
        assert_eq!(excerpt("Download it at https://x.example/f"), WITH_LINK);
    }
}
