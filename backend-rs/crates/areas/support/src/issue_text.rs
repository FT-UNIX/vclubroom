//! The issue a ticket becomes, and the comments reporters' replies become (Java's `IssueText`, to the byte). What
//! people wrote goes in a fenced block: the tracker shows it as typed, so their text can't add links, images or
//! mentions to the team's page.

use std::fmt::Write as _;

use crate::model::{TicketType, reference};

/// How the team talks to the reporter (E17-S03), at the end of every issue.
pub const TEAM_NOTE: &str = "---\nTo answer in the app, start a comment with `/reply`: other comments stay between the \
team. The reporter sees the status: add `status/in-progress` or `status/waiting-on-reporter`, or close the issue (with \
`resolution/wont-fix` or `resolution/duplicate` first to say why).\n";

/// Who sent a ticket, as the issue names them.
#[derive(Debug, Clone)]
pub struct Reporter {
    pub display_name: String,
    pub login: String,
}

/// What the issue is made from.
#[derive(Debug, Clone)]
pub struct Ticket<'a> {
    pub number: i64,
    pub kind: TicketType,
    pub title: &'a str,
    pub description: &'a str,
    pub page_url: Option<&'a str>,
    pub user_agent: Option<&'a str>,
    /// None: from the sign-in page ("Can't log in").
    pub reporter_id: Option<uuid::Uuid>,
    pub contact_email: Option<&'a str>,
}

#[must_use]
pub fn title(t: &Ticket<'_>) -> String {
    format!("{} {}", reference(t.number), t.title)
}

/// `reporter`: None when their account is gone. `public_url`: the app's address, without a trailing slash.
#[must_use]
pub fn body(t: &Ticket<'_>, reporter: Option<&Reporter>, public_url: &str) -> String {
    let r = reference(t.number);
    let mut body = String::new();
    let Some(reporter_id) = t.reporter_id else {
        // E37-S06: from the sign-in page
        let _ = write!(
            body,
            "**{r}** · {} · sent from the sign-in page by someone who can't log in\n\nAnswer by email to `{}`: replies \
             here don't reach them. Check it's really them before restoring access (the support macro).\n\n",
            label(t.kind),
            t.contact_email.unwrap_or("").replace('`', "'")
        );
        body.push_str(&verbatim(t.description));
        body.push_str(TEAM_NOTE);
        return body;
    };
    let who = reporter
        .map_or_else(|| "a deleted account".to_owned(), |p| format!("{} (`{}`)", escape(&p.display_name), p.login));
    let _ = write!(body, "**{r}** · {} · sent from the app by {who}\n\n", label(t.kind));
    if let Some(page) = t.page_url {
        let _ = writeln!(body, "Page: {public_url}{}", url_safe(&page_for_report(page)));
    }
    if let Some(agent) = t.user_agent {
        let _ = writeln!(body, "Browser: `{}`", one_line(&agent.replace('`', "'")));
    }
    let _ = write!(body, "Reporter ID: `{reporter_id}`\n\n");
    body.push_str(&verbatim(t.description));
    body.push_str(TEAM_NOTE);
    body
}

/// A reporter's message, as its comment on the issue.
#[must_use]
pub fn reply(reporter: Option<&Reporter>, text: &str) -> String {
    let who = reporter.map_or_else(|| "The reporter".to_owned(), |p| escape(&p.display_name));
    format!("{who} replied in the app:\n\n{}", verbatim(text))
}

/// #1486 (SI-3): the query keys that say where on a page; every other one may be a key (`token=`, `code=`).
const KEPT_KEYS: [&str; 2] = ["tab", "q"];

/// #1486 (SI-3), as the app's `pageForReport` and Java's `IssueText.pageForReport`: the page without what makes its
/// address a key. The path, an invite's token in it as "…", any other key-like segment as "…", and only the `tab` and
/// `q` query keys; nothing after a #. Also applied to pages stored before, on their way out.
#[must_use]
pub fn page_for_report(page: &str) -> String {
    let without_fragment = page.split('#').next().unwrap_or_default();
    let (path, query) = match without_fragment.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (without_fragment, None),
    };
    let path = match path.strip_prefix("/invite/") {
        Some(rest) if !rest.is_empty() && !rest.starts_with('/') => {
            format!("/invite/…{}", rest.find('/').map_or("", |i| &rest[i..]))
        }
        _ => path.to_owned(),
    };
    // the code review: any other segment that looks like a key goes too
    let path = path.split('/').map(|s| if looks_like_a_key(s) { "…" } else { s }).collect::<Vec<_>>().join("/");
    let Some(query) = query else { return path };
    let kept: Vec<&str> = KEPT_KEYS
        .iter()
        .flat_map(|key| query.split('&').filter(move |pair| pair.split('=').next() == Some(*key)))
        .collect();
    if kept.is_empty() { path } else { format!("{path}?{}", kept.join("&")) }
}

/// 22 or more URL-safe characters, and not an id (a UUID) or a word address (a lower-case slug like
/// `robot-lab-and-friends`).
fn looks_like_a_key(segment: &str) -> bool {
    let url_safe = segment.len() >= 22 && segment.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let uuid = segment.len() == 36
        && segment
            .bytes()
            .enumerate()
            .all(|(i, b)| if [8, 13, 18, 23].contains(&i) { b == b'-' } else { b.is_ascii_hexdigit() });
    let slug = segment.split('-').count() > 1
        && segment.split('-').all(|w| !w.is_empty() && w.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()));
    url_safe && !uuid && !slug
}

/// The page the ticket is about, outside the fence: anything a URL path doesn't need (spaces, new lines, brackets,
/// parentheses, @) is percent-encoded, so it can't become a link, an image or a mention on the team's page.
#[must_use]
pub fn url_safe(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for b in path.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~/?#=&%+,;:".contains(&b) {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

/// A display name outside the fence, as inline code: the tracker renders no link or mention inside it.
#[must_use]
pub fn escape(text: &str) -> String {
    format!("`{}`", one_line(&text.replace('`', "'")))
}

/// A fence longer than any run of tildes in the text, so nothing in it can close the block.
#[must_use]
pub fn verbatim(text: &str) -> String {
    let mut longest = 2;
    let mut run = 0;
    for c in text.chars() {
        run = if c == '~' { run + 1 } else { 0 };
        if run >= 3 {
            longest = longest.max(run);
        }
    }
    let fence = "~".repeat(longest + 1);
    format!("{fence}text\n{text}\n{fence}\n")
}

/// Java's `replaceAll("\\s+", " ")`: each run of whitespace (`\s`: space, tab, new line, vertical tab, form feed,
/// carriage return) becomes one space.
fn one_line(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_space = false;
    for c in text.chars() {
        if matches!(c, ' ' | '\t' | '\n' | '\x0b' | '\x0c' | '\r') {
            if !in_space {
                out.push(' ');
            }
            in_space = true;
        } else {
            out.push(c);
            in_space = false;
        }
    }
    out
}

const fn label(kind: TicketType) -> &'static str {
    match kind {
        TicketType::Bug => "Bug",
        TicketType::Suggestion => "Suggestion",
        TicketType::Question => "Question",
        TicketType::Account => "Club or account problem",
        TicketType::Report => "Report",
        TicketType::Accessibility => "Accessibility",
        TicketType::Privacy => "Privacy or data request",
        TicketType::CantLogIn => "Can't log in",
        TicketType::Other => "Other",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bug(description: &str) -> Ticket<'_> {
        Ticket {
            number: 17,
            kind: TicketType::Bug,
            title: "Broken",
            description,
            page_url: Some("/c/chess?tab=x y"),
            user_agent: Some("Firefox\n`1`"),
            reporter_id: Some(uuid::Uuid::nil()),
            contact_email: None,
        }
    }

    /// #1486 (SI-3): the page never carries a working secret, whatever an older client or the API sends.
    #[test]
    fn the_page_loses_its_secrets() {
        let cases = [
            ("/invite/abc", "/invite/…"),
            ("/invite/abc/accept?x=1", "/invite/…/accept"),
            ("/reset-password?token=s3cret", "/reset-password"),
            ("/sign-in-link?token=s3cret#more", "/sign-in-link"),
            ("/c/chess?code=x&tab=posts&q=blitz#access_token=y", "/c/chess?tab=posts&q=blitz"),
            ("/c/chess", "/c/chess"),
            ("/reset/Xk3_pQ9vT2LmN8aB4cD6eF1g/done", "/reset/…/done"),
            ("/posts/0193b2a4-5c6d-7e8f-9a0b-1c2d3e4f5a6b", "/posts/0193b2a4-5c6d-7e8f-9a0b-1c2d3e4f5a6b"),
            ("/c/robot-lab-and-friends-of-lisbon", "/c/robot-lab-and-friends-of-lisbon"),
            ("/invite/AbCdEfGhIjKlMnOpQrStUvWx?token=s3cret&tab=members#frag", "/invite/…?tab=members"),
        ];
        for (page, shown) in cases {
            assert_eq!(page_for_report(page), shown, "{page}");
        }
        // a page stored before the fix is cleaned on its way out
        let mut t = bug("It broke");
        t.page_url = Some("/invite/abc?token=t");
        let text = body(&t, None, "https://app.example");
        assert!(text.contains("Page: https://app.example/invite/%E2%80%A6\n"), "{text}");
        assert!(!text.contains("abc") && !text.contains("token"), "{text}");
    }

    #[test]
    fn an_app_ticket_reads_as_javas() {
        let ana = Reporter { display_name: "Ana `x`\n B".into(), login: "ana".into() };
        assert_eq!(title(&bug("")), "T-17 Broken");
        assert_eq!(
            body(&bug("It fails"), Some(&ana), "https://club.example"),
            format!(
                "**T-17** · Bug · sent from the app by `Ana 'x' B` (`ana`)\n\nPage: \
                 https://club.example/c/chess?tab=x%20y\nBrowser: `Firefox '1'`\nReporter ID: \
                 `00000000-0000-0000-0000-000000000000`\n\n~~~text\nIt fails\n~~~\n{TEAM_NOTE}"
            )
        );
        assert!(body(&bug(""), None, "").contains("sent from the app by a deleted account\n\n"));
    }

    #[test]
    fn a_cant_log_in_ticket_says_to_answer_by_email() {
        let t = Ticket {
            number: 3,
            kind: TicketType::CantLogIn,
            title: "Can't log in",
            description: "What happened: …",
            page_url: None,
            user_agent: None,
            reporter_id: None,
            contact_email: Some("a`b@x.org"),
        };
        assert_eq!(
            body(&t, None, "https://club.example"),
            format!(
                "**T-3** · Can't log in · sent from the sign-in page by someone who can't log in\n\nAnswer by email to \
                 `a'b@x.org`: replies here don't reach them. Check it's really them before restoring access (the \
                 support macro).\n\n~~~text\nWhat happened: …\n~~~\n{TEAM_NOTE}"
            )
        );
    }

    #[test]
    fn nothing_typed_can_leave_its_fence() {
        assert_eq!(verbatim("a ~~~~ b ~~ c"), "~~~~~text\na ~~~~ b ~~ c\n~~~~~\n");
        assert_eq!(verbatim("~~"), "~~~text\n~~\n~~~\n");
        assert_eq!(reply(None, "ok"), "The reporter replied in the app:\n\n~~~text\nok\n~~~\n");
        assert_eq!(url_safe("/a(b)[c]@d é"), "/a%28b%29%5Bc%5D%40d%20%C3%A9");
    }
}
