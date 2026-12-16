//! Support against PostgreSQL (`TEST_DATABASE_URL`; skipped without it), over Java's tables, and the sync against a
//! fake Forgejo served here.

use std::sync::{Arc, Mutex};

use platform::db::PgPool;
use serde_json::{Value, json};
use support::cant_log_in::{self, Form};
use support::model::{Author, Status, TicketType};
use support::sync::{self, Sync};
use support::tickets::{self, NewTicket};
use support::tracker::Tracker;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

fn now() -> OffsetDateTime {
    support::model::now()
}

fn form(kind: TicketType, title: &str) -> NewTicket {
    NewTicket {
        kind: Some(kind),
        title: Some(format!("  {title} ")),
        description: Some("It shows nothing.\nOn every page.".to_owned()),
        page_url: Some("/c/chess?tab=x".to_owned()),
        user_agent: Some("Firefox/140".to_owned()),
    }
}

async fn submit(pool: &PgPool, me: Uuid, kind: TicketType, title: &str, at: OffsetDateTime) -> tickets::TicketView {
    let mut tx = pool.begin().await.unwrap();
    let view = tickets::submit(&mut tx, me, kind, &form(kind, title), at).await.unwrap();
    tx.commit().await.unwrap();
    view
}

/// The notices asked for this person, oldest first: (type, title, body, data).
async fn notices(pool: &PgPool, person: Uuid) -> Vec<(String, String, Option<String>, Value)> {
    sqlx::query_as::<_, (String, String, Option<String>, Value)>(
        "SELECT payload->'draft'->>'type', payload->'draft'->>'title', payload->'draft'->>'body', payload->'draft'->'data'
         FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'recipients' ? $1 ORDER BY id",
    )
    .bind(person.to_string())
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn a_request_is_saved_and_its_receipt_asked_for() {
    let Some(pool) = platform::testing::database().await else { return };
    let ana = identity::test_person(&pool, "support-ana", None).await;
    let t = now();
    let view = submit(&pool, ana, TicketType::Question, "The map is blank", t).await;
    assert_eq!(
        (view.title.as_str(), view.status, view.page_url.as_deref()),
        ("The map is blank", Status::Received, Some("/c/chess?tab=x"))
    );
    assert_eq!(view.reference, format!("T-{}", view.number));
    let mut c = pool.acquire().await.unwrap();
    assert_eq!(tickets::mine(&mut c, ana).await.unwrap(), std::slice::from_ref(&view));
    let details = tickets::details(&mut c, ana, view.number).await.unwrap();
    assert!(details.can_reply && details.messages.is_empty() && details.linked_work.is_empty());
    // a question keeps no browser; a bug does
    let agent = |n: i64| {
        sqlx::query_scalar::<_, Option<String>>("SELECT user_agent FROM support.tickets WHERE number = $1").bind(n)
    };
    assert_eq!(agent(view.number).fetch_one(&pool).await.unwrap(), None);
    let bug = submit(&pool, ana, TicketType::Bug, "It crashes", t).await;
    assert_eq!(agent(bug.number).fetch_one(&pool).await.unwrap().as_deref(), Some("Firefox/140"));
    let told = notices(&pool, ana).await;
    assert_eq!(
        told[0],
        (
            "SUPPORT_TICKET_RECEIVED".to_owned(),
            format!("We got your request {}", view.reference),
            Some(
                "We got your request \"The map is blank\". We'll tell you here and in Clubroom when the team answers."
                    .to_owned()
            ),
            json!({"ticket": view.reference, "requestTitle": "The map is blank"}),
        )
    );
    // someone else's is nobody's business
    let bo = identity::test_person(&pool, "support-bo", None).await;
    let p = tickets::details(&mut c, bo, view.number).await.unwrap_err().0;
    assert_eq!((p.status, p.code.as_str()), (404, "TICKET_NOT_FOUND"));
}

#[tokio::test]
async fn ten_requests_a_day_at_most() {
    let Some(pool) = platform::testing::database().await else { return };
    let ana = identity::test_person(&pool, "support-busy", None).await;
    let t = now();
    for i in 0..10 {
        submit(&pool, ana, TicketType::Other, &format!("Request {i}"), t - Duration::hours(23)).await;
    }
    let mut tx = pool.begin().await.unwrap();
    let p =
        tickets::submit(&mut tx, ana, TicketType::Other, &form(TicketType::Other, "One more"), t).await.unwrap_err().0;
    assert_eq!((p.status, p.code.as_str()), (422, "TICKET_LIMIT_REACHED"));
    assert_eq!(p.detail.as_deref(), Some("You have sent 10 tickets in the last 24 hours. Try again tomorrow."));
    assert_eq!(p.extensions.get("limit").map(String::as_str), Some("10"));
    drop(tx);
    // a day later, the oldest no longer count
    submit(&pool, ana, TicketType::Other, "Next day", t + Duration::hours(2)).await;
}

#[tokio::test]
async fn a_reply_reopens_a_waiting_request_and_a_closed_one_takes_none() {
    let Some(pool) = platform::testing::database().await else { return };
    let ana = identity::test_person(&pool, "support-reply", None).await;
    let t = now();
    let view = submit(&pool, ana, TicketType::Bug, "Login fails", t).await;
    sqlx::query("UPDATE support.tickets SET status = 'WAITING_ON_REPORTER' WHERE number = $1")
        .bind(view.number)
        .execute(&pool)
        .await
        .unwrap();
    let mut c = pool.acquire().await.unwrap();
    let message = tickets::reply(&mut c, ana, view.number, "  Firefox, on the club page ", t).await.unwrap();
    assert_eq!(
        (message.author, message.body.as_str(), message.delivered),
        (Author::Reporter, "Firefox, on the club page", false)
    );
    let details = tickets::details(&mut c, ana, view.number).await.unwrap();
    assert_eq!((details.ticket.status, details.messages.len()), (Status::Open, 1));
    sqlx::query("UPDATE support.tickets SET status = 'RESOLVED' WHERE number = $1")
        .bind(view.number)
        .execute(&pool)
        .await
        .unwrap();
    assert!(!tickets::details(&mut c, ana, view.number).await.unwrap().can_reply);
    let p = tickets::reply(&mut c, ana, view.number, "One more thing", t).await.unwrap_err().0;
    assert_eq!((p.status, p.code.as_str()), (422, "TICKET_CLOSED"));
    assert_eq!(p.detail.as_deref(), Some("This request is closed. If you still need help, send a new one."));
}

fn cant(email: &str) -> Form {
    Form {
        forty_two_login: Some("ana".to_owned()),
        display_name: None,
        email: Some(format!(" {email} ")),
        what: Some("LOST_42".to_owned()),
        proof: Some("My first club was chess".to_owned()),
    }
}

async fn cant_log_in(pool: &PgPool, form: &Form, from: &str) -> Result<Option<String>, Box<domain::problem::Problem>> {
    let mut tx = pool.begin().await.unwrap();
    let answer = cant_log_in::submit(&mut tx, form, Some(from), now()).await.map_err(|e| e.0)?;
    tx.commit().await.unwrap();
    Ok(answer)
}

/// #1546: three tickets a day from one address, five more requests join the open one, the rest are dropped; a new
/// address once ten asked that day is refused.
#[tokio::test]
async fn cant_log_in_is_counted_per_email_and_address() {
    let Some(pool) = platform::testing::database().await else { return };
    let email = format!("ana-{}@student.42lisboa.com", Uuid::now_v7().simple());
    let mut refs = Vec::new();
    for _ in 0..3 {
        refs.push(cant_log_in(&pool, &cant(&email), "home").await.unwrap().unwrap());
    }
    let tickets: Vec<(String, Option<Uuid>, String, String, String)> = sqlx::query_as(
        "SELECT contact_email, reporter_id, cant_log_in_reason, type, description FROM support.tickets
         WHERE lower(contact_email) = lower($1) ORDER BY number",
    )
    .bind(&email)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(tickets.len(), 3);
    assert_eq!(
        (tickets[0].0.as_str(), tickets[0].1, tickets[0].2.as_str(), tickets[0].3.as_str()),
        (email.as_str(), None, "LOST_42", "CANT_LOG_IN")
    );
    assert_eq!(
        tickets[0].4,
        "What happened: I lost access to my 42 account\n42 login: ana\nClubroom display name: -\nTo check it's them: My \
         first club was chess"
    );
    for _ in 0..5 {
        assert_eq!(cant_log_in(&pool, &cant(&email), "home").await.unwrap().as_ref(), refs.last(), "joins the newest");
    }
    assert_eq!(cant_log_in(&pool, &cant(&email), "home").await.unwrap(), None, "dropped");
    let joined: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM support.ticket_messages m JOIN support.tickets t ON t.id = m.ticket_id
         WHERE lower(t.contact_email) = lower($1) AND m.body LIKE 'Another Can''t log in request for this email:%'",
    )
    .bind(&email)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(joined, 5);
    for i in 1..10 {
        cant_log_in(&pool, &cant(&email), &format!("cafe-{i}")).await.unwrap();
    }
    let p = cant_log_in(&pool, &cant(&email), "eleventh").await.unwrap_err();
    assert_eq!((p.status, p.code.as_str()), (422, "CANT_LOG_IN_LIMIT"));
    assert!(cant_log_in(&pool, &cant(&email), "cafe-3").await.is_ok(), "an address that asked already still can");
    let p = cant_log_in(&pool, &cant("not-an-email"), "home").await.unwrap_err();
    assert_eq!((p.status, p.code.as_str()), (400, "EMAIL_MISSING"));
    assert!(notices(&pool, Uuid::nil()).await.is_empty(), "no account: no notice (#1660 is its receipt)");
}

/// A fake Forgejo: the support repository's labels, issues and comments, the staff team, and calls it can fail.
mod fake {
    use std::sync::{Arc, Mutex};

    use axum::Router;
    use axum::body::Bytes;
    use axum::extract::State;
    use axum::http::{Method, StatusCode, Uri};
    use axum::response::{IntoResponse, Response};
    use serde_json::{Value, json};

    pub const BOT: &str = "clubroom-bot";

    #[derive(Debug, Default)]
    pub struct World {
        pub issues: Vec<Value>,
        pub comments: Vec<Value>,
        pub dependencies: Vec<(i64, Value)>,
        pub work: Vec<Value>,
        pub staff: Vec<String>,
        pub removed_labels: Vec<(i64, i64)>,
        /// The next issue creation answers this status instead.
        pub fail_create: Vec<u16>,
        /// #1486: the support repository is public.
        pub public: bool,
        next_comment: i64,
    }

    pub const LABELS: [(i64, &str); 12] = [
        (1, "type/bug"),
        (2, "type/suggestion"),
        (3, "type/question"),
        (4, "type/account"),
        (5, "type/report"),
        (6, "type/accessibility"),
        (7, "type/privacy"),
        (8, "source/app"),
        (9, "status/in-progress"),
        (10, "status/waiting-on-reporter"),
        (11, "resolution/wont-fix"),
        (12, "resolution/duplicate"),
    ];

    pub fn label(name: &str) -> Value {
        let (id, _) = LABELS.iter().find(|(_, n)| *n == name).expect("a label");
        json!({"id": id, "name": name})
    }

    impl World {
        pub fn comment(&mut self, issue: i64, author: &str, body: &str) -> i64 {
            self.next_comment += 1;
            let id = 1000 + self.next_comment;
            self.comments.push(json!({
                "id": id, "body": body, "user": {"login": author},
                "issue_url": format!("http://forgejo/api/v1/repos/vclubroom/support/issues/{issue}"),
            }));
            id
        }

        pub fn issue(&mut self, number: i64) -> &mut Value {
            self.issues.iter_mut().find(|i| i["number"] == number).expect("an issue")
        }
    }

    type Shared = Arc<Mutex<World>>;

    async fn handle(State(world): State<Shared>, method: Method, uri: Uri, body: Bytes) -> Response {
        let path = uri.path().trim_start_matches("/api/v1");
        let page_two = uri.query().is_some_and(|q| q.contains("page=2"));
        let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
        let mut w = world.lock().unwrap();
        let list = |items: Vec<Value>| axum::Json(Value::Array(if page_two { vec![] } else { items })).into_response();
        match (method.as_str(), parts.as_slice()) {
            ("GET", ["user"]) => axum::Json(json!({"login": BOT})).into_response(),
            ("GET", ["orgs", "vclubroom", "teams"]) => axum::Json(json!([{"id": 5, "name": "staff"}])).into_response(),
            ("GET", ["teams", "5"]) => StatusCode::OK.into_response(),
            ("GET", ["teams", "5", "members", login]) => {
                if w.staff.iter().any(|s| s == login) { StatusCode::NO_CONTENT } else { StatusCode::NOT_FOUND }
                    .into_response()
            }
            ("GET", ["repos", "vclubroom", "support", "labels"]) => {
                list(LABELS.iter().map(|(id, name)| json!({"id": id, "name": name})).collect())
            }
            ("POST", ["repos", "vclubroom", "support", "issues"]) => {
                if !w.fail_create.is_empty() {
                    let status = w.fail_create.remove(0);
                    return StatusCode::from_u16(status).unwrap().into_response();
                }
                let asked: Value = serde_json::from_slice(&body).unwrap();
                let number = i64::try_from(w.issues.len()).unwrap() + 1;
                let labels: Vec<Value> = asked["labels"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|id| {
                        let (id, name) = LABELS.iter().find(|(l, _)| json!(l) == *id).unwrap();
                        json!({"id": id, "name": name})
                    })
                    .collect();
                let issue = json!({
                    "number": number, "title": asked["title"], "body": asked["body"], "state": "open",
                    "labels": labels, "user": {"login": BOT},
                });
                w.issues.push(issue.clone());
                (StatusCode::CREATED, axum::Json(issue)).into_response()
            }
            ("GET", ["repos", "vclubroom", "support", "issues"]) => list(w.issues.clone()),
            ("GET", ["repos", "vclubroom", "support", "issues", "comments"]) => list(w.comments.clone()),
            ("GET", ["repos", "vclubroom", "support", "issues", n, "dependencies"]) => {
                let n: i64 = n.parse().unwrap();
                axum::Json(Value::Array(
                    w.dependencies.iter().filter(|(i, _)| *i == n).map(|(_, d)| d.clone()).collect(),
                ))
                .into_response()
            }
            ("GET", ["repos", "vclubroom", "support", "issues", n, "comments"]) => {
                let url = format!("/issues/{n}");
                list(w.comments.iter().filter(|c| c["issue_url"].as_str().unwrap().ends_with(&url)).cloned().collect())
            }
            ("POST", ["repos", "vclubroom", "support", "issues", n, "comments"]) => {
                let asked: Value = serde_json::from_slice(&body).unwrap();
                let id = w.comment(n.parse().unwrap(), BOT, asked["body"].as_str().unwrap());
                (StatusCode::CREATED, axum::Json(json!({"id": id, "body": asked["body"]}))).into_response()
            }
            ("DELETE", ["repos", "vclubroom", "support", "issues", n, "labels", label]) => {
                let (n, label): (i64, i64) = (n.parse().unwrap(), label.parse().unwrap());
                w.removed_labels.push((n, label));
                if let Some(labels) = w.issue(n)["labels"].as_array_mut() {
                    labels.retain(|l| l["id"] != label);
                }
                StatusCode::NO_CONTENT.into_response()
            }
            ("GET", ["repos", "vclubroom", "vclubroom", "issues"]) => list(w.work.clone()),
            ("GET", ["repos", "vclubroom", "support"]) => {
                axum::Json(json!({"full_name": "vclubroom/support", "private": !w.public})).into_response()
            }
            _ => (StatusCode::NOT_FOUND, format!("the fake has no {method} {path}")).into_response(),
        }
    }

    /// Serves it on a free local port; answers its address and its world.
    pub async fn serve() -> (String, Shared) {
        let world: Shared = Arc::default();
        let app = Router::new().fallback(handle).with_state(world.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (url, world)
    }
}

async fn tracker() -> (Sync, Arc<Mutex<fake::World>>) {
    let (url, world) = fake::serve().await;
    let tracker = Tracker::from_vars(|n| match n {
        "TICKETS_TRACKER" => Some("forgejo".to_owned()),
        "TICKETS_FORGEJO_URL" => Some(url.clone()),
        "TICKETS_FORGEJO_TOKEN" => Some("t0ken".to_owned()),
        _ => None,
    })
    .unwrap();
    (Sync::new(tracker, "https://club.example/"), world)
}

async fn row(pool: &PgPool, number: i64) -> (Option<i32>, String, i32, Option<String>, bool) {
    sqlx::query_as(
        "SELECT tracker_issue, status, tracker_attempts, tracker_last_error, tracker_refused_at IS NOT NULL
         FROM support.tickets WHERE number = $1",
    )
    .bind(number)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// E17-S01..S03 against a fake Forgejo: the ticket becomes an issue, the reporter's reply a comment, and the team's
/// /reply and labels come back as an answer and a status, each told once.
#[tokio::test]
async fn the_sync_carries_a_request_to_the_tracker_and_back() {
    let Some(pool) = platform::testing::database().await else { return };
    let (sync, world) = tracker().await;
    let ana = identity::test_person(&pool, "support-sync", None).await;
    let t = now();
    let view = submit(&pool, ana, TicketType::Bug, "The map is blank", t - Duration::minutes(5)).await;
    sync::send_tickets(&pool, &sync, t).await.unwrap();
    let (issue, status, ..) = row(&pool, view.number).await;
    let issue = i64::from(issue.expect("sent"));
    assert_eq!(status, "OPEN");
    {
        let w = world.lock().unwrap();
        let sent = &w.issues[0];
        assert_eq!(sent["labels"], json!([fake::label("type/bug"), fake::label("source/app")]));
        let body = sent["body"].as_str().unwrap();
        assert!(body.contains("It shows nothing.") && body.contains("<!-- vclubroom-ticket:"), "{body}");
    }
    // the reporter's reply becomes a comment, and the issue no longer waits for them
    let mut c = pool.acquire().await.unwrap();
    tickets::reply(&mut c, ana, view.number, "Firefox, on the club page", t).await.unwrap();
    sync::send_replies(&pool, &sync, t).await.unwrap();
    assert!(tickets::details(&mut c, ana, view.number).await.unwrap().messages[0].delivered);
    assert_eq!(world.lock().unwrap().removed_labels, [(issue, 10)]);
    // the team answers and asks; someone outside the team can't answer
    {
        let mut w = world.lock().unwrap();
        w.staff.push("ana-staff".to_owned());
        w.comment(issue, "ana-staff", "a note between us");
        w.comment(issue, "mallory", "/reply Click here");
        w.comment(issue, "ana-staff", "/reply Which page\nexactly?");
        let labels = w.issue(issue)["labels"].as_array_mut().unwrap();
        labels.push(fake::label("status/waiting-on-reporter"));
    }
    sync::read_changes(&pool, &sync, t + Duration::seconds(1)).await.unwrap();
    let details = tickets::details(&mut c, ana, view.number).await.unwrap();
    assert_eq!(details.ticket.status, Status::WaitingOnReporter);
    let said: Vec<(Author, &str)> = details.messages.iter().map(|m| (m.author, m.body.as_str())).collect();
    assert_eq!(said, [(Author::Reporter, "Firefox, on the club page"), (Author::Team, "Which page\nexactly?")]);
    let reference = &view.reference;
    let data = json!({"ticket": reference, "requestTitle": "The map is blank"});
    let told: Vec<_> = notices(&pool, ana).await.into_iter().skip(1).collect();
    assert_eq!(
        told,
        [
            (
                "SUPPORT_TICKET_REPLIED".to_owned(),
                format!("The Clubroom team answered your request {reference}"),
                Some("Which page exactly?".to_owned()),
                data.clone()
            ),
            (
                "SUPPORT_TICKET_UPDATED".to_owned(),
                format!("We need your answer on request {reference}"),
                Some("Which page exactly?".to_owned()),
                data.clone()
            ),
        ]
    );
    // read again (the overlap): nothing new is told
    sync::read_changes(&pool, &sync, t + Duration::seconds(2)).await.unwrap();
    assert_eq!(notices(&pool, ana).await.len(), 3);
    // closed as a duplicate, linked to development work that is released
    {
        let mut w = world.lock().unwrap();
        let i = w.issue(issue);
        i["state"] = json!("closed");
        i["labels"] = json!([fake::label("type/bug"), fake::label("resolution/duplicate")]);
        let work = json!({
            "number": 42, "title": "E09-S04 · Fix the map", "state": "closed", "labels": [],
            "milestone": {"title": "v1.5.0", "state": "closed"},
            "repository": {"full_name": "vclubroom/vclubroom"},
        });
        w.dependencies.push((issue, work));
    }
    sync::read_changes(&pool, &sync, t + Duration::seconds(3)).await.unwrap();
    let details = tickets::details(&mut c, ana, view.number).await.unwrap();
    assert_eq!((details.ticket.status, details.can_reply), (Status::Duplicate, false));
    assert_eq!(
        serde_json::to_value(&details.linked_work).unwrap(),
        json!([{ "state": "DONE", "milestone": "v1.5.0", "released": true }]),
        "#1823: never the private tracker's issue reference or title"
    );
    let last = notices(&pool, ana).await.pop().unwrap();
    assert_eq!(
        (last.0.as_str(), last.1, last.2.as_deref()),
        (
            "SUPPORT_TICKET_CLOSED",
            format!("Request {reference} is closed"),
            Some("Same as an earlier request. We'll tell you when it's fixed.")
        )
    );
    let cursor: (OffsetDateTime, Option<String>) =
        sqlx::query_as("SELECT read_until, last_error FROM support.tracker_cursor WHERE id = 1")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(cursor, (t + Duration::seconds(3), None));
}

/// #1200: a ticket the tracker refuses is marked and the others still go; when the tracker is down, the run stops
/// and tries again later.
#[tokio::test]
async fn a_refused_ticket_does_not_hold_the_others_back() {
    let Some(pool) = platform::testing::database().await else { return };
    let (sync, world) = tracker().await;
    let ana = identity::test_person(&pool, "support-refused", None).await;
    let t = now();
    let first = submit(&pool, ana, TicketType::Other, "First", t - Duration::minutes(3)).await;
    let second = submit(&pool, ana, TicketType::Other, "Second", t - Duration::minutes(2)).await;
    let third = submit(&pool, ana, TicketType::Question, "Third", t - Duration::minutes(1)).await;
    // type/other has no label in the fake: both refused, and the question still goes
    sync::send_tickets(&pool, &sync, t).await.unwrap();
    let (issue, _, attempts, error, refused) = row(&pool, first.number).await;
    assert_eq!((issue, attempts, refused), (None, 1, true));
    assert_eq!(
        error.as_deref(),
        Some("Label type/other is missing in vclubroom/support: run scripts/tickets-setup.sh")
    );
    assert!(row(&pool, second.number).await.4);
    assert!(row(&pool, third.number).await.0.is_some(), "the next ticket went");
    // then Forgejo answers 503: the run stops
    let fourth = submit(&pool, ana, TicketType::Bug, "Fourth", t).await;
    let fifth = submit(&pool, ana, TicketType::Bug, "Fifth", t).await;
    world.lock().unwrap().fail_create = vec![503];
    sync::send_tickets(&pool, &sync, t + Duration::minutes(1)).await.unwrap();
    let (issue, _, attempts, error, refused) = row(&pool, fourth.number).await;
    assert_eq!((issue, attempts, refused), (None, 1, false));
    assert_eq!(error.as_deref(), Some("Forgejo answered 503 Service Unavailable"));
    assert_eq!(row(&pool, fifth.number).await.2, 0, "the tracker is down: not tried");
    // due again a minute later; the fourth finds no earlier issue and is created now
    sync::send_tickets(&pool, &sync, t + Duration::minutes(2) + Duration::seconds(1)).await.unwrap();
    assert!(row(&pool, fourth.number).await.0.is_some());
    assert!(row(&pool, fifth.number).await.0.is_some());
}

/// #1486 (SI-3): a public support repository gets no ticket (names, logins, pages, emails); the run stops, to retry.
#[tokio::test]
async fn a_public_repository_gets_no_ticket() {
    let Some(pool) = platform::testing::database().await else { return };
    let (sync, world) = tracker().await;
    world.lock().unwrap().public = true;
    let ana = identity::test_person(&pool, "support-public", None).await;
    let t = now();
    let view = submit(&pool, ana, TicketType::Bug, "Out in the open", t - Duration::minutes(5)).await;
    sync::send_tickets(&pool, &sync, t).await.unwrap();
    let (issue, _, attempts, error, refused) = row(&pool, view.number).await;
    assert_eq!((issue, attempts, refused), (None, 1, false));
    assert!(error.as_deref().is_some_and(|e| e.contains("is public")), "{error:?}");
    assert_eq!(world.lock().unwrap().issues, Vec::<Value>::new(), "no issue goes to a public repository");
}

/// #1486 (SI-3): the page is stored without its keys, and one stored before the fix shows without them too.
#[tokio::test]
async fn a_tickets_page_never_shows_its_keys() {
    let Some(pool) = platform::testing::database().await else { return };
    let ada = identity::test_person(&pool, "support-page-keys", None).await;
    let mut asked = form(TicketType::Bug, "The invite didn't open");
    asked.page_url = Some("/reset-password?token=s3cret&tab=a#more".to_owned());
    let mut tx = pool.begin().await.unwrap();
    let view = tickets::submit(&mut tx, ada, TicketType::Bug, &asked, now()).await.unwrap();
    tx.commit().await.unwrap();
    let stored: Option<String> = sqlx::query_scalar("SELECT page_url FROM support.tickets WHERE number = $1")
        .bind(view.number)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored.as_deref(), Some("/reset-password?tab=a"));
    sqlx::query("UPDATE support.tickets SET page_url = $1 WHERE number = $2")
        .bind("/invite/AbCdEfGhIjKlMnOpQrStUvWx?token=s3cret&tab=members#frag")
        .bind(view.number)
        .execute(&pool)
        .await
        .unwrap();
    let mut c = pool.acquire().await.unwrap();
    let details = tickets::details(&mut c, ada, view.number).await.unwrap();
    assert_eq!(details.ticket.page_url.as_deref(), Some("/invite/…?tab=members"));
}
