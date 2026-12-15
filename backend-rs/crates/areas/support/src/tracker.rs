//! Where the team works on tickets (E17-S01): Forgejo in production, a log in development (`TICKETS_TRACKER`, Java's
//! `TicketTracker` and its two implementations). Every call may fail with a [`TrackerError`] when the tracker is
//! unreachable or refuses; the sync then tries again later.
//!
//! Forgejo, as the bot account of scripts/tickets-setup.sh: label ids are looked up once and kept. Issues and comments
//! carry a hidden marker with their ticket's or message's id: that is how a retry finds what an attempt whose answer
//! was lost created after all. The bot's own comments are flagged, so its copies of the reporters' replies are never
//! read back as answers. Linked work (E18-S03) is what a support issue depends on in the development repository, which
//! the bot may only read.

use std::collections::HashMap;
use std::sync::Mutex;

use platform::forgejo::{self, Forgejo, segment};
use serde::Deserialize;
use serde_json::json;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::model::{Status, TicketType, WorkState};

/// Forgejo's largest page.
const PAGE: usize = 50;
/// Java's `app.support.forgejo.*`, which no environment variable changes.
pub const REPOSITORY: &str = "vclubroom/support";
pub const DEVELOPMENT: &str = "vclubroom/vclubroom";
pub const STAFF_TEAM: &str = "staff";
/// How long a login's access is trusted before asking again (#1428).
pub const STAFF_FOR: time::Duration = time::Duration::minutes(10);

/// The labels of deploy/forgejo/labels.txt and deploy/forgejo/development/labels.txt the backend relies on: rename
/// them in both places.
pub mod labels {
    use super::{Status, TicketType, WorkState};

    pub const FROM_APP: &str = "source/app";
    pub const IN_PROGRESS: &str = "status/in-progress";
    pub const WAITING: &str = "status/waiting-on-reporter";
    pub const WONT_FIX: &str = "resolution/wont-fix";
    pub const DUPLICATE: &str = "resolution/duplicate";
    /// Development only.
    pub const IN_REVIEW: &str = "status/in-review";

    /// The tracker label of each ticket type (#1200: said explicitly, so a new type can't ask for a label that
    /// doesn't exist). "Can't log in" tickets are account problems.
    #[must_use]
    pub const fn of(kind: TicketType) -> &'static str {
        match kind {
            TicketType::Bug => "type/bug",
            TicketType::Suggestion => "type/suggestion",
            TicketType::Question => "type/question",
            TicketType::Account | TicketType::CantLogIn => "type/account",
            TicketType::Report => "type/report",
            TicketType::Accessibility => "type/accessibility",
            TicketType::Privacy => "type/privacy",
            TicketType::Other => "type/other",
        }
    }

    /// What an issue's state and labels mean for its reporter (E17-S03).
    #[must_use]
    pub fn status(open: bool, labels: &[String]) -> Status {
        let has = |l: &str| labels.iter().any(|x| x == l);
        match (open, has(WAITING), has(IN_PROGRESS)) {
            (false, ..) if has(WONT_FIX) => Status::Declined,
            (false, ..) if has(DUPLICATE) => Status::Duplicate,
            (false, ..) => Status::Resolved,
            (true, true, _) => Status::WaitingOnReporter,
            (true, false, true) => Status::InProgress,
            (true, false, false) => Status::Open,
        }
    }

    /// How far a development issue is, for the reporters of linked tickets (E18-S03).
    #[must_use]
    pub fn work(open: bool, labels: &[String]) -> WorkState {
        if !open {
            WorkState::Done
        } else if labels.iter().any(|l| l == IN_PROGRESS || l == IN_REVIEW) {
            WorkState::InProgress
        } else {
            WorkState::Planned
        }
    }
}

/// The tracker couldn't take something. `refused` (#1200): the trouble is with this one item (a label it needs is
/// missing, the tracker rejected its content), so the others still go; otherwise the tracker itself is down.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrackerError {
    pub message: String,
    pub refused: bool,
}

impl std::fmt::Display for TrackerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<forgejo::Error> for TrackerError {
    /// #1200: 400, 404 and 422 are about this item, not Forgejo.
    fn from(e: forgejo::Error) -> Self {
        let refused = matches!(e.status(), Some(400 | 404 | 422));
        Self { message: e.to_string(), refused }
    }
}

impl TrackerError {
    fn down(message: impl Into<String>) -> Self {
        Self { message: message.into(), refused: false }
    }

    /// The setup's fault, not the person's (#1428): nobody counts as staff, and the reading stops until it's fixed.
    fn setup(problem: &str) -> Self {
        Self::down(format!(
            "The tracker's account {problem}: rerun scripts/tickets-setup.sh, which puts it in the team and gives its \
             token read:organization"
        ))
    }
}

/// What the tracker gets for a ticket. `retry`: an earlier attempt failed, so its issue may exist after all (a lost
/// answer); the tracker looks for it before creating one.
#[derive(Debug, Clone)]
pub struct NewIssue {
    pub ticket_id: Uuid,
    pub number: i64,
    pub kind: TicketType,
    pub title: String,
    pub body: String,
    pub retry: bool,
}

/// A development issue, as a ticket shows it (E18-S03): its number in the development repository, its release
/// ("v1.2.0") or none, and whether that release is out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkedWork {
    pub issue: i32,
    pub title: String,
    pub state: WorkState,
    pub milestone: Option<String>,
    pub released: bool,
}

/// What changed in the tracker since the last read.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Changes {
    /// Support issues, with the status their state and labels mean and the development issues they depend on now.
    pub issues: Vec<IssueChange>,
    /// Comments added since, the tracker's own included.
    pub comments: Vec<Comment>,
    /// Development issues changed since.
    pub work: Vec<LinkedWork>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssueChange {
    pub number: i32,
    pub status: Status,
    pub links: Vec<LinkedWork>,
}

/// `by_tracker`: written by the app's own account (the reporters' replies it passes on), never an answer. `author`:
/// the commenter's login (#1428: only the support team's `/reply` reaches the reporter), None when not said.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Comment {
    pub id: i64,
    pub issue: i32,
    pub by_tracker: bool,
    pub author: Option<String>,
    pub body: Option<String>,
}

/// The tracker this process uses.
#[derive(Debug)]
pub enum Tracker {
    /// `TICKETS_TRACKER=log` (the default): no tracker at all (development, tests). The issue number is the ticket's;
    /// nothing ever changes on that side.
    Log,
    Forgejo(Box<ForgejoTracker>),
}

impl Tracker {
    /// From Java's variables: `TICKETS_TRACKER` (`forgejo` or `log`), `TICKETS_FORGEJO_URL`, `TICKETS_FORGEJO_TOKEN`.
    ///
    /// # Errors
    /// An unknown tracker, or a Forgejo client that can't be built.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        match var("TICKETS_TRACKER").as_deref().unwrap_or("log") {
            "log" | "" => Ok(Self::Log),
            "forgejo" => {
                let url = var("TICKETS_FORGEJO_URL").unwrap_or_else(|| "http://localhost:3000".to_owned());
                let token = var("TICKETS_FORGEJO_TOKEN").unwrap_or_default();
                Ok(Self::Forgejo(Box::new(ForgejoTracker::new(Forgejo::new(&url, &token)?))))
            }
            other => Err(format!("TICKETS_TRACKER={other}: forgejo or log")),
        }
    }

    /// Creates the issue and answers its number; on a retry, the issue an earlier attempt created if there is one.
    ///
    /// # Errors
    /// See [`TrackerError`].
    pub async fn create_issue(&self, issue: &NewIssue) -> Result<i32, TrackerError> {
        match self {
            Self::Log => {
                tracing::info!("[tracker] {} ({})\n{}", issue.title, issue.kind.name(), issue.body);
                i32::try_from(issue.number).map_err(|_| TrackerError::down("a ticket number past the tracker's"))
            }
            Self::Forgejo(f) => f.create_issue(issue).await,
        }
    }

    /// Adds the reporter's reply to the issue as a comment, and takes the issue off "waiting on reporter". Answers
    /// the comment's id; on a retry, the comment an earlier attempt created if there is one.
    ///
    /// # Errors
    /// See [`TrackerError`].
    pub async fn add_reporter_reply(
        &self,
        issue: i32,
        message: Uuid,
        body: &str,
        retry: bool,
    ) -> Result<i64, TrackerError> {
        match self {
            Self::Log => {
                tracing::info!("[tracker] comment on issue {issue}\n{body}");
                Ok(i64::try_from(message.as_u64_pair().0 & 0x7FFF_FFFF_FFFF_FFFF).unwrap_or_default())
            }
            Self::Forgejo(f) => f.add_reporter_reply(issue, message, body, retry).await,
        }
    }

    /// What changed since then.
    ///
    /// # Errors
    /// See [`TrackerError`].
    pub async fn changes_since(&self, since: OffsetDateTime) -> Result<Changes, TrackerError> {
        match self {
            Self::Log => Ok(Changes::default()),
            Self::Forgejo(f) => f.changes_since(since).await,
        }
    }

    /// #1428: whether this login is on the support team; only their answers reach reporters.
    ///
    /// # Errors
    /// See [`TrackerError`]; `refused` when Forgejo refused this login.
    pub async fn is_staff(&self, login: Option<&str>, now: OffsetDateTime) -> Result<bool, TrackerError> {
        match self {
            Self::Log => Ok(false), // no tracker, no comments to trust
            Self::Forgejo(f) => f.is_staff(login, now).await,
        }
    }
}

#[derive(Debug, Deserialize)]
struct Issue {
    number: i32,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    labels: Option<Vec<Label>>,
    #[serde(default)]
    milestone: Option<Milestone>,
    #[serde(default)]
    repository: Option<Repository>,
}

impl Issue {
    fn open(&self) -> bool {
        self.state.as_deref() == Some("open")
    }

    fn label_names(&self) -> Vec<String> {
        self.labels.iter().flatten().map(|l| l.name.clone()).collect()
    }

    fn work(&self) -> LinkedWork {
        LinkedWork {
            issue: self.number,
            title: self.title.clone().unwrap_or_default(),
            state: labels::work(self.open(), &self.label_names()),
            milestone: self.milestone.as_ref().and_then(|m| m.title.clone()),
            released: self.milestone.as_ref().is_some_and(|m| m.state.as_deref() == Some("closed")),
        }
    }
}

#[derive(Debug, Deserialize)]
struct Milestone {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    state: Option<String>,
}

/// #1486: the repository's visibility, as Forgejo answers `GET /repos/{repo}`.
#[derive(Debug, Deserialize)]
struct Visibility {
    #[serde(default)]
    private: bool,
}

#[derive(Debug, Deserialize)]
struct Repository {
    #[serde(default)]
    full_name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawComment {
    id: i64,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    issue_url: Option<String>,
    #[serde(default)]
    user: Option<User>,
}

#[derive(Debug, Deserialize)]
struct Label {
    id: i64,
    name: String,
}

#[derive(Debug, Deserialize)]
struct User {
    login: String,
}

#[derive(Debug, Deserialize)]
struct Team {
    id: i64,
    name: String,
}

/// Forgejo, with what it looked up once.
#[derive(Debug)]
pub struct ForgejoTracker {
    api: Forgejo,
    repo: String,
    labels: Mutex<HashMap<String, i64>>,
    bot: Mutex<Option<String>>,
    staff: Mutex<HashMap<String, (bool, OffsetDateTime)>>,
    staff_team: Mutex<Option<i64>>,
    /// #1486: until when the repository is known to be private.
    private_until: Mutex<Option<OffsetDateTime>>,
}

impl ForgejoTracker {
    #[must_use]
    pub fn new(api: Forgejo) -> Self {
        Self {
            api,
            repo: format!("/repos/{REPOSITORY}"),
            labels: Mutex::new(HashMap::new()),
            bot: Mutex::new(None),
            staff: Mutex::new(HashMap::new()),
            staff_team: Mutex::new(None),
            private_until: Mutex::new(None),
        }
    }

    /// #1486 (SI-3): issues carry names, logins, browsers, pages and contact emails, so they go to a private
    /// repository only. Asked at most hourly; a public one stops the run (retried later) and is logged as an error.
    async fn require_private(&self) -> Result<(), TrackerError> {
        let now = OffsetDateTime::now_utc();
        if self.private_until.lock().expect("not poisoned").is_some_and(|until| now < until) {
            return Ok(());
        }
        let visibility: Visibility = self.api.get(&self.repo).await?;
        if !visibility.private {
            tracing::error!(
                "The support repository {REPOSITORY} is public: no ticket goes to it until it is private (#1486)"
            );
            return Err(TrackerError::down(format!(
                "The support repository {REPOSITORY} is public, so no ticket goes to it."
            )));
        }
        *self.private_until.lock().expect("not poisoned") = Some(now + time::Duration::hours(1));
        Ok(())
    }

    async fn create_issue(&self, issue: &NewIssue) -> Result<i32, TrackerError> {
        self.require_private().await?;
        let marker = format!("<!-- vclubroom-ticket:{} -->", issue.ticket_id);
        if issue.retry {
            // The newest issues the bot created: a retry comes within the hour after its failed attempt.
            let bot = segment(&self.bot().await?);
            let mine: Vec<Issue> = self
                .api
                .get(&format!("{}/issues?state=all&type=issues&created_by={bot}&limit={PAGE}", self.repo))
                .await?;
            if let Some(existing) = mine.iter().find(|i| i.body.as_deref().is_some_and(|b| b.contains(&marker))) {
                return Ok(existing.number);
            }
        }
        let kind = self.label_id(labels::of(issue.kind)).await?;
        let from_app = self.label_id(labels::FROM_APP).await?;
        let created: Issue = self
            .api
            .post(
                &format!("{}/issues", self.repo),
                &json!({ "title": issue.title, "body": format!("{}\n{marker}", issue.body), "labels": [kind, from_app] }),
            )
            .await?;
        Ok(created.number)
    }

    async fn add_reporter_reply(
        &self,
        issue: i32,
        message: Uuid,
        body: &str,
        retry: bool,
    ) -> Result<i64, TrackerError> {
        self.require_private().await?;
        let marker = format!("<!-- vclubroom-message:{message} -->");
        let mut id = None;
        if retry {
            let comments: Vec<RawComment> = self.pages(&format!("{}/issues/{issue}/comments?", self.repo)).await?;
            id = comments.iter().find(|c| c.body.as_deref().is_some_and(|b| b.contains(&marker))).map(|c| c.id);
        }
        let id = if let Some(id) = id {
            id
        } else {
            let created: RawComment = self
                .api
                .post(
                    &format!("{}/issues/{issue}/comments", self.repo),
                    &json!({ "body": format!("{body}\n{marker}") }),
                )
                .await?;
            created.id
        };
        // They answered, so the team no longer waits for them. Removing a label the issue doesn't have changes nothing.
        let waiting = self.label_id(labels::WAITING).await?;
        self.api.delete(&format!("{}/issues/{issue}/labels/{waiting}", self.repo)).await?;
        Ok(id)
    }

    async fn changes_since(&self, since: OffsetDateTime) -> Result<Changes, TrackerError> {
        let from = platform::instant::format(since.replace_nanosecond(0).unwrap_or(since));
        let bot = self.bot().await?;
        let mut issues = Vec::new();
        for i in self.pages::<Issue>(&format!("{}/issues?state=all&type=issues&since={from}&", self.repo)).await? {
            let status = labels::status(i.open(), &i.label_names());
            issues.push(IssueChange { number: i.number, status, links: self.linked_work(i.number).await? });
        }
        let mut comments = Vec::new();
        for c in self.pages::<RawComment>(&format!("{}/issues/comments?since={from}&", self.repo)).await? {
            let issue = c
                .issue_url
                .as_deref()
                .and_then(|u| u.rsplit('/').next())
                .and_then(|n| n.parse().ok())
                .ok_or_else(|| TrackerError::down("Forgejo unreachable: a comment without its issue"))?;
            let author = c.user.map(|u| u.login);
            comments.push(Comment {
                id: c.id,
                issue,
                by_tracker: author.as_deref() == Some(bot.as_str()),
                author,
                body: c.body,
            });
        }
        let work = self
            .pages::<Issue>(&format!("/repos/{DEVELOPMENT}/issues?state=all&type=issues&since={from}&"))
            .await?
            .iter()
            .map(Issue::work)
            .collect();
        Ok(Changes { issues, comments, work })
    }

    /// #1428: the support team is the members of the organisation's staff team (owner's choice B), asked once per
    /// login every 10 minutes. Forgejo shows a team's members only to its members, so the bot is one. A 403 or a
    /// missing team is the setup's fault, not the person's: nobody counts and the reading stops until it's fixed.
    async fn is_staff(&self, login: Option<&str>, now: OffsetDateTime) -> Result<bool, TrackerError> {
        let Some(login) = login.filter(|l| !l.trim().is_empty()) else { return Ok(false) };
        if let Some((staff, until)) = self.staff.lock().expect("not poisoned").get(login).copied()
            && now < until
        {
            return Ok(staff);
        }
        let team = self.staff_team().await?;
        let member = match self.api.head(&format!("/teams/{team}/members/{}", segment(login))).await {
            Ok(()) => true,
            // not in the team, or no such user: unless the team is gone
            Err(e) if e.status() == Some(404) => {
                self.team_still_there(team).await?;
                false
            }
            Err(e) if e.status() == Some(403) => {
                return Err(TrackerError::setup(&format!("can't see the members of the team {STAFF_TEAM}")));
            }
            Err(e) => return Err(e.into()),
        };
        self.staff.lock().expect("not poisoned").insert(login.to_owned(), (member, now + STAFF_FOR));
        Ok(member)
    }

    /// The staff team's id, looked up once by its name.
    async fn staff_team(&self) -> Result<i64, TrackerError> {
        if let Some(id) = *self.staff_team.lock().expect("not poisoned") {
            return Ok(id);
        }
        let organisation = REPOSITORY.split('/').next().unwrap_or(REPOSITORY);
        let teams: Vec<Team> = match self.api.get(&format!("/orgs/{}/teams?limit={PAGE}", segment(organisation))).await
        {
            Ok(teams) => teams,
            Err(e) if matches!(e.status(), Some(403 | 404)) => {
                return Err(TrackerError::setup(&format!("can't list the teams of {organisation}")));
            }
            Err(e) => return Err(e.into()),
        };
        let id = teams
            .iter()
            .find(|t| t.name == STAFF_TEAM)
            .map(|t| t.id)
            .ok_or_else(|| TrackerError::setup(&format!("finds no team {STAFF_TEAM} in {organisation}")))?;
        *self.staff_team.lock().expect("not poisoned") = Some(id);
        Ok(id)
    }

    /// A team deleted (or recreated under a new id) answers 404 too: then nobody counts until it's looked up again.
    async fn team_still_there(&self, team: i64) -> Result<(), TrackerError> {
        match self.api.head(&format!("/teams/{team}")).await {
            Ok(()) => Ok(()),
            Err(e) if matches!(e.status(), Some(403 | 404)) => {
                *self.staff_team.lock().expect("not poisoned") = None;
                Err(TrackerError::setup(&format!("can't find the team {STAFF_TEAM} it was in")))
            }
            Err(e) => Err(e.into()),
        }
    }

    /// The development issues a support issue depends on; dependencies elsewhere aren't shown to reporters.
    async fn linked_work(&self, issue: i32) -> Result<Vec<LinkedWork>, TrackerError> {
        let dependencies: Vec<Issue> = self.api.get(&format!("{}/issues/{issue}/dependencies", self.repo)).await?;
        Ok(dependencies
            .iter()
            .filter(|d| d.repository.as_ref().and_then(|r| r.full_name.as_deref()) == Some(DEVELOPMENT))
            .map(Issue::work)
            .collect())
    }

    /// Every page of a list; `uri` ends with "?" or "&".
    async fn pages<T: serde::de::DeserializeOwned>(&self, uri: &str) -> Result<Vec<T>, TrackerError> {
        let mut all = Vec::new();
        for page in 1.. {
            let batch: Vec<T> = self.api.get(&format!("{uri}limit={PAGE}&page={page}")).await?;
            let last = batch.len() < PAGE;
            all.extend(batch);
            if last {
                break;
            }
        }
        Ok(all)
    }

    async fn bot(&self) -> Result<String, TrackerError> {
        if let Some(login) = self.bot.lock().expect("not poisoned").clone() {
            return Ok(login);
        }
        let me: User = self.api.get("/user").await?;
        *self.bot.lock().expect("not poisoned") = Some(me.login.clone());
        Ok(me.login)
    }

    async fn label_id(&self, name: &str) -> Result<i64, TrackerError> {
        if !self.labels.lock().expect("not poisoned").contains_key(name) {
            let all: Vec<Label> = self.pages(&format!("{}/labels?", self.repo)).await?;
            let mut known = self.labels.lock().expect("not poisoned");
            for l in all {
                known.insert(l.name, l.id);
            }
        }
        self.labels.lock().expect("not poisoned").get(name).copied().ok_or_else(|| TrackerError {
            message: format!("Label {name} is missing in {REPOSITORY}: run scripts/tickets-setup.sh"),
            refused: true,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(l: &[&str]) -> Vec<String> {
        l.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn labels_mean_what_they_meant_in_java() {
        assert_eq!(labels::status(true, &[]), Status::Open);
        assert_eq!(labels::status(true, &names(&[labels::IN_PROGRESS])), Status::InProgress);
        assert_eq!(labels::status(true, &names(&[labels::IN_PROGRESS, labels::WAITING])), Status::WaitingOnReporter);
        assert_eq!(labels::status(false, &names(&[labels::WAITING])), Status::Resolved);
        assert_eq!(labels::status(false, &names(&[labels::WONT_FIX, labels::DUPLICATE])), Status::Declined);
        assert_eq!(labels::status(false, &names(&[labels::DUPLICATE])), Status::Duplicate);
        assert_eq!(labels::work(true, &names(&[labels::IN_REVIEW])), WorkState::InProgress);
        assert_eq!(labels::work(true, &[]), WorkState::Planned);
        assert_eq!(labels::work(false, &names(&[labels::IN_PROGRESS])), WorkState::Done);
        assert_eq!(labels::of(TicketType::CantLogIn), "type/account");
    }

    #[test]
    fn errors_split_as_java_split_them() {
        let refused = |status| TrackerError::from(forgejo::Error::Status { status, reason: String::new() }).refused;
        assert!(refused(400) && refused(404) && refused(422));
        assert!(!refused(401) && !refused(403) && !refused(500));
        assert!(!TrackerError::from(forgejo::Error::Unreachable("timed out".into())).refused);
    }

    #[test]
    fn the_log_tracker_answers_with_the_ticket_and_the_message() {
        let id = Uuid::parse_str("ffffffff-ffff-ffff-0000-000000000000").unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
        let comment = rt.block_on(Tracker::Log.add_reporter_reply(1, id, "x", false)).unwrap();
        assert_eq!(comment, i64::MAX, "Java's getMostSignificantBits() & Long.MAX_VALUE");
        let issue = NewIssue {
            ticket_id: id,
            number: 17,
            kind: TicketType::Bug,
            title: "T-17 x".into(),
            body: String::new(),
            retry: false,
        };
        assert_eq!(rt.block_on(Tracker::Log.create_issue(&issue)).unwrap(), 17);
    }
}
