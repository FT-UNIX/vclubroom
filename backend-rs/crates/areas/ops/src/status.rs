//! The status page's health, per thing people do (E61-S14, the design lead's specs/status-page.md, ARCHITECTURE.md
//! §15). Pure: [`Snapshot`] is what was read (heartbeats and the deploy window from Redis, signals from PostgreSQL),
//! and [`derive`] turns it into each row's state. Reading is [`crate::collect`].
//!
//! - A row is **Not working** when anything it needs is down: a process with no beat for [`ALIVE`], the database,
//!   Redis (sessions), storage. Its reason is the design lead's sentence for that row.
//! - **Partly working** when a signal says so (late notifications, failing emails, slow ticket sync, public pages
//!   served by the fallback).
//! - **Can't check** (Redis can't be read, so no process's beat is known; or a signal can't be read): the row keeps
//!   its last known state, with its own `checkedAt`, for [`KEEP_LAST_KNOWN`]; then Partly working, "We can't check
//!   this right now."
//! - In a deploy window (deploy.sh), a row that isn't working shows **Updating**; after [`UPDATE_TOO_LONG`], Partly
//!   working, "This update is taking longer than usual." (SP-2b: the window is whole-site.)
//! - The summary is the worst row, in the order Down, Degraded, Updating, Operational; and at least Updating (then
//!   Degraded after 10 minutes) while a window is open.

use std::collections::HashMap;
use std::time::Duration;

use platform::heartbeat::{Beat, DeployWindow};
use serde::Serialize;
use time::OffsetDateTime;

/// A process counts as alive this long after its last beat: four missed beats. A crash then shows in about 25 s (the
/// 10 s check and nginx's 10 s cache add up to 20 s at worst); a graceful stop removes the beat, so it shows at the
/// next check.
pub const ALIVE: Duration = Duration::from_secs(20);
/// How long a row that can't be checked keeps its last known state.
pub const KEEP_LAST_KNOWN: Duration = Duration::from_secs(120);
/// A deploy window older than this is no longer an ordinary update.
pub const UPDATE_TOO_LONG: Duration = Duration::from_secs(600);
/// Notifications are late when the oldest one waiting is older than this.
const LATE: f64 = 120.0;
/// Java's rule (`StatusService.TRACKER_LATE`): the ticket sync is slow past 10 minutes.
const TRACKER_LATE: Duration = Duration::from_secs(600);

/// Worst last, so `max` is the worst.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum State {
    Operational,
    Updating,
    Degraded,
    Down,
}

pub const CANT_CHECK: &str = "We can't check this right now.";
pub const TAKING_LONGER: &str = "This update is taking longer than usual.";
pub const SLOWER: &str = "Slower than usual.";
pub const ARRIVING_LATE: &str = "Notifications and emails are arriving late.";
pub const NOT_DELIVERED: &str = "Some emails aren't being delivered.";
pub const REPLIES_SLOW: &str = "Replies to requests may be slow.";
/// #1200: a ticket the tracker refused waits for the team (it no longer counts as late, but isn't fine either).
/// #1363 (LG-5): 42 is a soft dependency of logging in: refused or down makes the row Partly working, never Down.
pub const FORTY_TWO_LOGIN: &str = "Log in with 42 isn't working right now. If you've set a password, you can use it.";
pub const TICKETS_NEED_ATTENTION: &str = "Requests may take longer to reach the team, and topic statuses may be late.";

/// #1363: what Java's 42 app check says, worst last (so `max` is the worst said).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FortyTwoLogin {
    Working,
    Down,
    Refused,
}

impl FortyTwoLogin {
    #[must_use]
    pub fn parse(said: &str) -> Option<Self> {
        match said {
            "working" => Some(Self::Working),
            "down" => Some(Self::Down),
            "refused" => Some(Self::Refused),
            _ => None,
        }
    }
}

/// What a row needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Need {
    /// A process with this role beating (`java` for what Java still serves).
    Process(&'static str),
    /// The public role, or the api role standing in for it (nginx's backup): Partly working on the fallback.
    PublicOrApi,
    Database,
    /// Redis, where sessions live: sign-in, live updates and pushes need it.
    Redis,
    /// Object storage, as the beats report it (`storageReachable`: Java's, and backend-rs's media role's).
    Storage,
}

/// One row of the status page, in display order.
#[derive(Debug, Clone, Copy)]
pub struct Row {
    pub id: &'static str,
    pub name: &'static str,
    /// `clubroom` (In Clubroom) or `outside` (Outside Clubroom).
    pub group: &'static str,
    pub needs: &'static [Need],
    /// What people notice when it's down.
    pub down: &'static str,
}

use Need::{Database, Process, PublicOrApi, Redis, Storage};

/// The rows and what each needs (confirmed by the design lead, 2026-12-08). As areas move, `java` gives way to the
/// role that serves them: the gateway for live updates (S10), media for pictures (S07), api for sign-in (S11).
pub const ROWS: [Row; 7] = [
    Row {
        id: "signing-in",
        name: "Signing in",
        group: "clubroom",
        needs: &[Process("java"), Process("api"), Database, Redis],
        down: "You can't log in right now. If you're already logged in, you may stay logged in.",
    },
    Row {
        id: "clubs",
        name: "Clubs, posts and messages",
        group: "clubroom",
        needs: &[Process("java"), Process("api"), Database, Redis],
        down: "Clubroom can't load or save anything right now.",
    },
    Row {
        id: "live-updates",
        name: "Live updates",
        group: "clubroom",
        needs: &[Process("java"), Redis],
        down: "New messages won't appear by themselves. Refresh to see them.",
    },
    Row {
        id: "pictures",
        name: "Pictures and files",
        group: "clubroom",
        needs: &[Process("java"), Storage, Database],
        down: "Pictures and files won't upload or show right now.",
    },
    Row {
        id: "notifications",
        name: "Notifications and email",
        group: "outside",
        // The worker tells people, the mail role emails them (E61-S08), the push role pushes to their devices
        // (E46-S01), and Java's listeners still decide who for most areas. Both outboxes keep what they couldn't send: the rows, and the emails (attempts aren't used up
        // while nothing runs), so this is true.
        needs: &[Process("worker"), Process("mail"), Process("push"), Process("java"), Database, Redis],
        down: "No notifications or emails are going out right now. They'll be sent when this is fixed.",
    },
    Row {
        id: "public-pages",
        name: "Calendar feeds and public pages",
        group: "outside",
        needs: &[PublicOrApi, Database, Process("java")],
        down: "Calendar subscriptions and public club pages aren't loading right now.",
    },
    Row {
        id: "tickets",
        name: "Help and feedback",
        group: "outside",
        needs: &[Process("java"), Database],
        down: "You can't send requests or feedback right now.",
    },
];

/// What PostgreSQL said, when it could be read.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct DbSignals {
    /// The Rust outbox (both targets): rows waiting, the oldest one's age, and the last hour's deliveries.
    pub outbox_pending: i64,
    pub outbox_oldest_pending_secs: Option<f64>,
    pub outbox_delivered_last_hour: i64,
    pub outbox_dead_last_hour: i64,
    /// Java's email outbox (`EmailOutboxQuery`'s counts). People who opted out never get an email requested, and a
    /// missing address stops the request, so neither is counted; bounces aren't reported back to us.
    pub emails_waiting: i64,
    pub emails_oldest_waiting_secs: Option<f64>,
    pub emails_retrying: i64,
    /// Retried, and first asked for more than 10 minutes ago: the first try is within 30 s of that.
    pub emails_retrying_over_10_min: i64,
    pub emails_given_up: i64,
    pub emails_requested_last_hour: i64,
    pub emails_failing_last_hour: i64,
    /// Emails tried in the last hour (sent, failed or refused), and how many of those the server refused for good:
    /// a server refusing most addresses is a relay problem, not theirs (`notify::email::refusing_everyone`).
    pub emails_tried_last_hour: i64,
    pub emails_refused_last_hour: i64,
    /// Device pushes (E46-S01) given up in the last hour (a 4xx other than gone, or the 8th attempt), and sent.
    pub pushes_failed_last_hour: i64,
    pub pushes_sent_last_hour: i64,
    /// The ticket sync (TrackerQueueQuery): the oldest ticket or reply the tracker doesn't have, and when its
    /// changes were last read.
    pub tracker_oldest_unsent: Option<OffsetDateTime>,
    pub tracker_read_until: Option<OffsetDateTime>,
    /// #1200: tickets the tracker refused (a missing label…): how many, and the latest reason.
    pub tracker_refused: i64,
    pub tracker_refused_error: Option<String>,
    pub oldest_pending_upload_secs: Option<f64>,
    pub connections: i64,
    pub max_connections: i64,
}

/// Everything read for one check.
#[derive(Debug, Clone)]
pub struct Snapshot {
    pub now: OffsetDateTime,
    /// None: Redis couldn't be read, so no beat is known (and sessions are down).
    pub beats: Option<Vec<Beat>>,
    pub deploy: Option<DeployWindow>,
    pub database_up: bool,
    /// None: couldn't be read.
    pub db: Option<DbSignals>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Check {
    Up,
    Down,
    Unknown,
    /// Only for [`Need::PublicOrApi`]: public is down, api serves its routes.
    Fallback,
}

/// What a row's own signals say.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Signal {
    Fine,
    Degraded(&'static str),
}

/// A row's state and why, and when it was really checked (it may be older than this check: a kept state).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Found {
    pub state: State,
    pub reason: Option<&'static str>,
    pub checked_at: Option<OffsetDateTime>,
}

/// Each row's last known state, for rows that can't be checked for a while. One per process.
#[derive(Debug, Default)]
pub struct LastKnown(HashMap<&'static str, (State, Option<&'static str>, OffsetDateTime)>);

impl Snapshot {
    fn alive(&self) -> Option<impl Iterator<Item = &Beat>> {
        let now = self.now;
        self.beats.as_ref().map(move |beats| beats.iter().filter(move |b| now - b.beat_at <= ALIVE))
    }

    fn process(&self, role: &str) -> Check {
        match self.alive() {
            None => Check::Unknown,
            Some(mut alive) => {
                if alive.any(|b| b.has_role(role)) {
                    Check::Up
                } else {
                    Check::Down
                }
            }
        }
    }

    /// Whether storage answers, from the live beats' `storageReachable` (Java's and the media role's): any yes is yes.
    #[must_use]
    pub fn storage(&self) -> Option<bool> {
        let said: Vec<bool> = self
            .alive()?
            .filter_map(|b| b.signals.get("storageReachable").and_then(serde_json::Value::as_bool))
            .collect();
        if said.is_empty() { None } else { Some(said.contains(&true)) }
    }

    /// #1363 (FD-3, LG-5): whether 42 accepts Clubroom's app, from Java's beats' `fortyTwoLogin`: the worst said
    /// ("refused", then "down", then "working"); None while no live beat knows.
    #[must_use]
    pub fn forty_two_login(&self) -> Option<FortyTwoLogin> {
        self.alive()?
            .filter_map(|b| b.signals.get("fortyTwoLogin").and_then(serde_json::Value::as_str))
            .filter_map(FortyTwoLogin::parse)
            .max()
    }

    /// The largest of a numeric signal over the live beats.
    #[must_use]
    pub fn signal_max(&self, name: &str) -> Option<f64> {
        self.alive()?.filter_map(|b| b.signals.get(name).and_then(serde_json::Value::as_f64)).reduce(f64::max)
    }

    /// The sum of a count over the live beats.
    #[must_use]
    pub fn signal_sum(&self, name: &str) -> Option<i64> {
        self.alive()?.filter_map(|b| b.signals.get(name).and_then(serde_json::Value::as_i64)).reduce(|a, b| a + b)
    }

    fn check(&self, need: Need) -> Check {
        match need {
            Process(role) => self.process(role),
            PublicOrApi => match (self.process("public"), self.process("api")) {
                (Check::Up, _) => Check::Up,
                (Check::Down, Check::Up) => Check::Fallback,
                (Check::Down, Check::Down) => Check::Down,
                _ => Check::Unknown,
            },
            Database => {
                if self.database_up {
                    Check::Up
                } else {
                    Check::Down
                }
            }
            Redis => {
                if self.beats.is_some() {
                    Check::Up
                } else {
                    Check::Down
                }
            }
            Storage => match self.storage() {
                Some(true) => Check::Up,
                Some(false) => Check::Down,
                None => Check::Unknown,
            },
        }
    }

    /// The oldest notification or email still waiting, in seconds, across both backends.
    #[must_use]
    pub fn oldest_waiting_secs(&self) -> Option<f64> {
        let db = self.db.as_ref();
        [
            db.and_then(|d| d.outbox_oldest_pending_secs),
            db.and_then(|d| d.emails_oldest_waiting_secs),
            self.signal_max("oldestPendingEventSeconds"),
        ]
        .into_iter()
        .flatten()
        .reduce(f64::max)
    }

    /// A row's own signals: None when they can't be read.
    fn signal(&self, row: &Row) -> Option<Signal> {
        match row.id {
            "notifications" => {
                let db = self.db.as_ref()?;
                let failing = db.emails_failing_last_hour + db.outbox_dead_last_hour + db.pushes_failed_last_hour;
                let tried = db.emails_requested_last_hour
                    + db.outbox_delivered_last_hour
                    + db.outbox_dead_last_hour
                    + db.pushes_sent_last_hour
                    + db.pushes_failed_last_hour;
                let refusing = notify::email::refusing_everyone(db.emails_tried_last_hour, db.emails_refused_last_hour);
                Some(if refusing || (failing > 0 && failing * 10 > tried) {
                    Signal::Degraded(NOT_DELIVERED)
                } else if db.emails_retrying_over_10_min > 0 || self.oldest_waiting_secs().is_some_and(|s| s > LATE) {
                    Signal::Degraded(ARRIVING_LATE)
                } else {
                    Signal::Fine
                })
            }
            "tickets" => {
                let db = self.db.as_ref()?;
                let late = self.now - TRACKER_LATE;
                let slow = db.tracker_oldest_unsent.is_some_and(|t| t < late)
                    || db.tracker_read_until.is_some_and(|t| t < late);
                Some(if slow {
                    Signal::Degraded(REPLIES_SLOW)
                } else if db.tracker_refused > 0 {
                    Signal::Degraded(TICKETS_NEED_ATTENTION)
                } else {
                    Signal::Fine
                })
            }
            "signing-in" => Some(match self.forty_two_login() {
                Some(FortyTwoLogin::Refused | FortyTwoLogin::Down) => Signal::Degraded(FORTY_TWO_LOGIN),
                _ => Signal::Fine, // unknown: a soft dependency doesn't make the row unknown
            }),
            _ => Some(Signal::Fine),
        }
    }

    /// A row as this snapshot shows it; None: it can't be checked.
    fn evaluate(&self, row: &Row) -> Option<(State, Option<&'static str>)> {
        let checks: Vec<Check> = row.needs.iter().map(|n| self.check(*n)).collect();
        if checks.contains(&Check::Down) {
            return Some((State::Down, Some(row.down)));
        }
        if checks.contains(&Check::Unknown) {
            return None;
        }
        if checks.contains(&Check::Fallback) {
            return Some((State::Degraded, Some(SLOWER)));
        }
        match self.signal(row)? {
            Signal::Degraded(reason) => Some((State::Degraded, Some(reason))),
            Signal::Fine => Some((State::Operational, None)),
        }
    }

    /// The deploy window's own state: Updating, then Degraded once it has run too long.
    fn window(&self) -> Option<(State, Option<&'static str>)> {
        let since = self.deploy.as_ref()?.since;
        Some(if self.now - since > UPDATE_TOO_LONG {
            (State::Degraded, Some(TAKING_LONGER))
        } else {
            (State::Updating, None)
        })
    }
}

impl LastKnown {
    fn resolve(&mut self, row: &Row, found: Option<(State, Option<&'static str>)>, now: OffsetDateTime) -> Found {
        if let Some((state, reason)) = found {
            self.0.insert(row.id, (state, reason, now));
            return Found { state, reason, checked_at: Some(now) };
        }
        match self.0.get(row.id) {
            Some(&(state, reason, at)) if now - at <= KEEP_LAST_KNOWN => Found { state, reason, checked_at: Some(at) },
            last => Found { state: State::Degraded, reason: Some(CANT_CHECK), checked_at: last.map(|l| l.2) },
        }
    }
}

/// Each row's state, in [`ROWS`]' order, and the summary.
pub fn derive(snapshot: &Snapshot, last: &mut LastKnown) -> (State, Vec<Found>) {
    let window = snapshot.window();
    let rows: Vec<Found> = ROWS
        .iter()
        .map(|row| {
            let found = last.resolve(row, snapshot.evaluate(row), snapshot.now);
            match window {
                Some((state, reason)) if found.state != State::Operational => Found { state, reason, ..found },
                _ => found,
            }
        })
        .collect();
    let summary = rows.iter().map(|r| r.state).chain(window.map(|w| w.0)).max().unwrap_or(State::Operational);
    (summary, rows)
}

/// The rows that are Clubroom itself: when one is down, Clubroom isn't working; any other row down is only part of it.
const CORE: [&str; 2] = ["signing-in", "clubs"];

/// The summary in a sentence (the design lead's status-page.md, SP-2), so every client says the same: the web app,
/// and native apps without the rule. `rows` are in [`ROWS`]' order.
#[must_use]
pub fn sentence(summary: State, rows: &[Found]) -> &'static str {
    match summary {
        State::Operational => "Everything is working.",
        State::Updating => "We're updating Clubroom. Some things may pause for a minute.",
        State::Degraded => "Some things are slow or not working. Everything else works.",
        State::Down => {
            let core_down = ROWS.iter().zip(rows).any(|(row, f)| CORE.contains(&row.id) && f.state == State::Down);
            if core_down {
                "Clubroom isn't working right now. The team is on it."
            } else {
                "Some things aren't working. Everything else works."
            }
        }
    }
}

/// The entries the status had before S14 (E19-S02), with Java's rules, kept for whoever reads them; `tickets` is
/// one of the rows now. Deprecated: removing them needs the owner (routes.toml).
#[must_use]
pub fn legacy(snapshot: &Snapshot) -> [(&'static str, &'static str, State); 5] {
    let up = |ok: bool| if ok { State::Operational } else { State::Down };
    [
        ("app", "App", State::Operational),
        ("database", "Database", up(snapshot.database_up)),
        ("sessions", "Logins and live updates", up(snapshot.beats.is_some())),
        (
            "storage",
            "Pictures and files",
            match snapshot.storage() {
                Some(ok) => up(ok),
                None => State::Degraded,
            },
        ),
        (
            "email",
            "Email",
            match &snapshot.db {
                Some(db) if db.emails_retrying == 0 => State::Operational,
                _ => State::Degraded,
            },
        ),
    ]
}

/// An instance's own state from its last beat: Degraded once it has missed beats, Down past [`ALIVE`].
#[must_use]
pub fn instance_state(beat: &Beat, now: OffsetDateTime) -> State {
    let age = now - beat.beat_at;
    if age <= Duration::from_secs(10) {
        State::Operational
    } else if age <= ALIVE {
        State::Degraded
    } else {
        State::Down
    }
}

#[cfg(test)]
mod sentence_tests {
    use super::*;

    fn rows(down: &[&str]) -> Vec<Found> {
        ROWS.iter()
            .map(|r| Found {
                state: if down.contains(&r.id) { State::Down } else { State::Operational },
                reason: None,
                checked_at: None,
            })
            .collect()
    }

    #[test]
    fn the_summary_is_the_design_lead_s_sentence() {
        assert_eq!(sentence(State::Operational, &rows(&[])), "Everything is working.");
        assert_eq!(
            sentence(State::Updating, &rows(&[])),
            "We're updating Clubroom. Some things may pause for a minute."
        );
        assert_eq!(
            sentence(State::Degraded, &rows(&[])),
            "Some things are slow or not working. Everything else works."
        );
    }

    #[test]
    fn down_is_all_of_clubroom_only_when_signing_in_or_clubs_is() {
        let whole = "Clubroom isn't working right now. The team is on it.";
        let part = "Some things aren't working. Everything else works.";
        assert_eq!(sentence(State::Down, &rows(&["signing-in"])), whole);
        assert_eq!(sentence(State::Down, &rows(&["clubs", "tickets"])), whole);
        assert_eq!(sentence(State::Down, &rows(&["notifications"])), part);
        assert_eq!(sentence(State::Down, &rows(&["live-updates", "pictures"])), part);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::datetime;

    const NOW: OffsetDateTime = datetime!(2026-12-08 22:19 UTC);

    fn beat(instance: &str, roles: &[&str], age_secs: i64) -> Beat {
        let mut b = Beat {
            instance: instance.into(),
            roles: roles.iter().map(|r| (*r).to_owned()).collect(),
            version: "v1.9.0".into(),
            revision: None,
            started_at: NOW - time::Duration::hours(1),
            beat_at: NOW - time::Duration::seconds(age_secs),
            memory: None,
            signals: serde_json::Map::new(),
        };
        if roles == ["java"] {
            b.signals.insert("storageReachable".into(), true.into());
            b.signals.insert("openConnections".into(), 3.into());
        }
        b
    }

    /// Everything running and quiet.
    fn healthy() -> Snapshot {
        Snapshot {
            now: NOW,
            beats: Some(vec![
                beat("j1", &["java"], 2),
                beat("a1", &["api"], 1),
                beat("p1", &["public"], 3),
                beat("w1", &["worker"], 4),
                beat("m1", &["media", "mail", "push"], 5),
            ]),
            deploy: None,
            database_up: true,
            db: Some(DbSignals {
                emails_requested_last_hour: 40,
                outbox_delivered_last_hour: 60,
                ..DbSignals::default()
            }),
        }
    }

    fn without(mut s: Snapshot, instance: &str) -> Snapshot {
        s.beats.as_mut().unwrap().retain(|b| b.instance != instance);
        s
    }

    type Rows = Vec<(&'static str, State, Option<&'static str>)>;

    fn states(s: &Snapshot) -> (State, Rows) {
        let (summary, rows) = derive(s, &mut LastKnown::default());
        (summary, ROWS.iter().zip(rows).map(|(r, f)| (r.id, f.state, f.reason)).collect())
    }

    fn row(s: &Snapshot, id: &str) -> (State, Option<&'static str>) {
        let (_, rows) = states(s);
        rows.into_iter().find(|r| r.0 == id).map(|r| (r.1, r.2)).unwrap()
    }

    fn not_working_except(s: &Snapshot, down: &[&str]) {
        let (_, rows) = states(s);
        for (id, state, _) in rows {
            let want = if down.contains(&id) { State::Down } else { State::Operational };
            assert_eq!(state, want, "{id}");
        }
    }

    #[test]
    fn everything_working() {
        let (summary, rows) = states(&healthy());
        assert_eq!(summary, State::Operational);
        assert!(rows.iter().all(|r| r.1 == State::Operational && r.2.is_none()), "{rows:?}");
    }

    #[test]
    fn with_the_worker_stopped_only_notifications_is_down() {
        let s = without(healthy(), "w1");
        not_working_except(&s, &["notifications"]);
        assert_eq!(states(&s).0, State::Down);
        assert_eq!(row(&s, "notifications").1, Some(ROWS[4].down));
    }

    #[test]
    fn a_process_counts_as_gone_after_20_s_without_a_beat() {
        let mut s = healthy();
        s.beats.as_mut().unwrap()[3] = beat("w1", &["worker"], 19);
        assert_eq!(row(&s, "notifications").0, State::Operational);
        s.beats.as_mut().unwrap()[3] = beat("w1", &["worker"], 21);
        assert_eq!(row(&s, "notifications").0, State::Down);
    }

    #[test]
    fn with_the_database_down_every_row_that_needs_it_is_down() {
        let s = Snapshot { database_up: false, db: None, ..healthy() };
        not_working_except(&s, &["signing-in", "clubs", "pictures", "notifications", "public-pages", "tickets"]);
        assert_eq!(row(&s, "clubs").1, Some("Clubroom can't load or save anything right now."));
    }

    #[test]
    fn java_stopped_takes_what_it_still_serves() {
        let s = without(healthy(), "j1");
        let (_, rows) = states(&s);
        assert!(rows.iter().all(|r| r.1 == State::Down), "Java still serves a part of every row: {rows:?}");
    }

    #[test]
    fn public_pages_fall_back_to_api_and_are_down_without_either() {
        let s = without(healthy(), "p1");
        assert_eq!(row(&s, "public-pages"), (State::Degraded, Some(SLOWER)));
        let s = without(s, "a1");
        assert_eq!(row(&s, "public-pages"), (State::Down, Some(ROWS[5].down)));
    }

    #[test]
    fn one_process_running_every_role_is_enough() {
        let s = Snapshot {
            beats: Some(vec![
                beat("j1", &["java"], 1),
                beat("dev", &["api", "public", "worker", "gateway", "media", "mail", "push"], 1),
            ]),
            ..healthy()
        };
        assert_eq!(states(&s).0, State::Operational);
    }

    /// #1363 (LG-5): 42 refusing our app, or down, leaves Signing in Partly working (passwords still work), never Down.
    #[test]
    fn forty_two_trouble_leaves_signing_in_partly_working() {
        for said in ["refused", "down"] {
            let mut s = healthy();
            s.beats.as_mut().unwrap()[0].signals.insert("fortyTwoLogin".into(), said.into());
            assert_eq!(row(&s, "signing-in"), (State::Degraded, Some(FORTY_TWO_LOGIN)), "{said}");
            assert_eq!(row(&s, "clubs").0, State::Operational);
        }
        assert_eq!(
            FORTY_TWO_LOGIN,
            "Log in with 42 isn't working right now. If you've set a password, you can use it."
        );
        let mut s = healthy();
        assert_eq!(row(&s, "signing-in").0, State::Operational); // unknown: fine
        s.beats.as_mut().unwrap()[0].signals.insert("fortyTwoLogin".into(), "working".into());
        assert_eq!(row(&s, "signing-in").0, State::Operational);
        assert_eq!(s.forty_two_login(), Some(FortyTwoLogin::Working));
    }

    #[test]
    fn storage_unreachable_takes_pictures() {
        let mut s = healthy();
        s.beats.as_mut().unwrap()[0].signals.insert("storageReachable".into(), false.into());
        not_working_except(&s, &["pictures"]);
        assert_eq!(row(&s, "pictures").1, Some("Pictures and files won't upload or show right now."));
    }

    #[test]
    fn notifications_are_late_on_an_old_queue_or_long_retries_only() {
        let late = |f: &dyn Fn(&mut Snapshot)| {
            let mut s = healthy();
            f(&mut s);
            row(&s, "notifications")
        };
        let fine = (State::Operational, None);
        let slow = (State::Degraded, Some(ARRIVING_LATE));
        assert_eq!(late(&|s| s.db.as_mut().unwrap().outbox_oldest_pending_secs = Some(119.0)), fine);
        assert_eq!(late(&|s| s.db.as_mut().unwrap().outbox_oldest_pending_secs = Some(121.0)), slow);
        assert_eq!(late(&|s| s.db.as_mut().unwrap().emails_oldest_waiting_secs = Some(300.0)), slow);
        assert_eq!(
            late(&|s| {
                s.beats.as_mut().unwrap()[0].signals.insert("oldestPendingEventSeconds".into(), 130.into());
            }),
            slow,
            "Java's listener backlog, from its beat"
        );
        assert_eq!(late(&|s| s.db.as_mut().unwrap().emails_retrying = 3), fine, "a retry alone isn't late");
        assert_eq!(
            late(&|s| {
                let db = s.db.as_mut().unwrap();
                db.emails_retrying = 3;
                db.emails_retrying_over_10_min = 1;
            }),
            slow
        );
    }

    #[test]
    fn notifications_degrade_past_10_percent_of_the_last_hour_failing() {
        let mut s = healthy(); // 100 tried in the last hour
        s.db.as_mut().unwrap().emails_failing_last_hour = 10;
        assert_eq!(row(&s, "notifications").0, State::Operational, "10 % exactly");
        s.db.as_mut().unwrap().outbox_dead_last_hour = 1;
        assert_eq!(row(&s, "notifications"), (State::Degraded, Some(NOT_DELIVERED)));
    }

    #[test]
    fn a_relay_refusing_most_addresses_is_not_delivering() {
        let mut s = healthy();
        let db = s.db.as_mut().unwrap();
        (db.emails_tried_last_hour, db.emails_refused_last_hour) = (10, 5);
        assert_eq!(row(&s, "notifications").0, State::Operational, "half isn't most");
        s.db.as_mut().unwrap().emails_refused_last_hour = 6;
        assert_eq!(row(&s, "notifications"), (State::Degraded, Some(NOT_DELIVERED)));
    }

    #[test]
    fn notifications_need_the_mail_role() {
        assert_eq!(row(&without(healthy(), "m1"), "notifications").0, State::Down);
    }

    #[test]
    fn the_ticket_sync_is_slow_after_10_minutes() {
        let mut s = healthy();
        s.db.as_mut().unwrap().tracker_read_until = Some(NOW - time::Duration::minutes(9));
        assert_eq!(row(&s, "tickets").0, State::Operational);
        s.db.as_mut().unwrap().tracker_oldest_unsent = Some(NOW - time::Duration::minutes(11));
        assert_eq!(row(&s, "tickets"), (State::Degraded, Some(REPLIES_SLOW)));
        assert_eq!(REPLIES_SLOW, "Replies to requests may be slow."); // #1352 (RC-2, SP-4)
    }

    /// #1200: a ticket the tracker refused doesn't make the sync late, but the row needs attention.
    #[test]
    fn a_refused_ticket_needs_attention() {
        let mut s = healthy();
        s.db.as_mut().unwrap().tracker_refused = 1;
        assert_eq!(row(&s, "tickets"), (State::Degraded, Some(TICKETS_NEED_ATTENTION)));
        assert_eq!(
            TICKETS_NEED_ATTENTION,
            "Requests may take longer to reach the team, and topic statuses may be late."
        );
    }

    /// #1352 (RC-2): help is "requests", never "tickets", on the status page.
    #[test]
    fn help_and_feedback_speaks_of_requests() {
        let help = ROWS.iter().find(|r| r.id == "tickets").unwrap();
        assert_eq!(help.down, "You can't send requests or feedback right now.");
        for row in &ROWS {
            assert!(!row.down.contains("ticket"), "{}", row.down);
        }
    }

    /// #1352 (RC-3): "They'll be sent when this is fixed" is true only because every sender works from a queue
    /// that keeps what it couldn't send: the worker the notice rows, the mail and push roles their outboxes. A new
    /// sender on this row must keep one too, or the sentence has to change.
    #[test]
    fn notifications_promise_rests_on_the_notice_queue() {
        let row = ROWS.iter().find(|r| r.id == "notifications").unwrap();
        assert!(row.down.ends_with(" They'll be sent when this is fixed."), "{}", row.down);
        let senders: Vec<_> =
            row.needs.iter().filter_map(|n| if let Need::Process(p) = n { Some(*p) } else { None }).collect();
        assert_eq!(senders, ["worker", "mail", "push", "java"], "queued senders (java's listeners write rows)");
    }

    #[test]
    fn redis_unreachable_downs_what_needs_it_and_keeps_the_rest_for_2_minutes() {
        let mut last = LastKnown::default();
        let (_, before) = derive(&healthy(), &mut last);
        assert!(before.iter().all(|r| r.state == State::Operational));

        let blind = |minutes: i64, seconds: i64| Snapshot {
            now: NOW + time::Duration::minutes(minutes) + time::Duration::seconds(seconds),
            beats: None,
            deploy: None,
            ..healthy()
        };
        let (summary, rows) = derive(&blind(1, 0), &mut last);
        let by_id: HashMap<_, _> = ROWS.iter().map(|r| r.id).zip(rows).collect();
        for id in ["signing-in", "clubs", "live-updates", "notifications"] {
            assert_eq!(by_id[id].state, State::Down, "{id} needs Redis");
        }
        for id in ["pictures", "public-pages", "tickets"] {
            assert_eq!(by_id[id].state, State::Operational, "{id}: last known");
            assert_eq!(by_id[id].checked_at, Some(NOW), "{id}: with when it was really checked");
        }
        assert_eq!(summary, State::Down);

        let (_, rows) = derive(&blind(2, 1), &mut last);
        let pictures = rows[3];
        assert_eq!((pictures.state, pictures.reason), (State::Degraded, Some(CANT_CHECK)), "after 2 minutes");
        assert_eq!(pictures.checked_at, Some(NOW));
    }

    #[test]
    fn a_row_never_checked_and_unknown_can_t_be_checked() {
        let s = Snapshot { beats: None, ..healthy() };
        assert_eq!(row(&s, "tickets"), (State::Degraded, Some(CANT_CHECK)));
    }

    #[test]
    fn a_deploy_shows_updating_not_down_and_the_summary_is_updating() {
        let mut s = without(healthy(), "j1");
        s.deploy = Some(DeployWindow { since: NOW - time::Duration::minutes(2), version: Some("v1.9.1".into()) });
        let (summary, rows) = states(&s);
        assert_eq!(summary, State::Updating);
        assert!(rows.iter().all(|r| r.1 == State::Updating && r.2.is_none()), "{rows:?}");
    }

    #[test]
    fn in_a_window_rows_that_pass_stay_working_and_degraded_ones_show_updating() {
        let mut s = healthy();
        s.deploy = Some(DeployWindow { since: NOW - time::Duration::minutes(1), version: None });
        s.db.as_mut().unwrap().outbox_oldest_pending_secs = Some(500.0);
        let (summary, rows) = states(&s);
        assert_eq!(summary, State::Updating, "SP-2b: the summary says updating even when every row passes");
        assert_eq!(rows[4].1, State::Updating, "Updating beats Partly working in the window");
        assert!(rows.iter().filter(|r| r.0 != "notifications").all(|r| r.1 == State::Operational));
    }

    #[test]
    fn an_update_running_past_10_minutes_is_partly_working() {
        let mut s = without(healthy(), "w1");
        s.deploy = Some(DeployWindow { since: NOW - time::Duration::minutes(11), version: None });
        let (summary, rows) = states(&s);
        assert_eq!(summary, State::Degraded);
        assert_eq!((rows[4].1, rows[4].2), (State::Degraded, Some(TAKING_LONGER)));
        assert_eq!(rows[0].1, State::Operational);

        let quiet = Snapshot { deploy: s.deploy.clone(), ..healthy() };
        assert_eq!(states(&quiet).0, State::Degraded, "the whole window counts, even with every row passing");
    }

    #[test]
    fn down_beats_degraded_beats_updating() {
        assert!(
            State::Down > State::Degraded && State::Degraded > State::Updating && State::Updating > State::Operational
        );
    }

    #[test]
    fn legacy_entries_keep_java_s_rules() {
        let mut s = healthy();
        s.db.as_mut().unwrap().emails_retrying = 1;
        let legacy = legacy(&s);
        assert_eq!(legacy[3].1, "Pictures and files", "#1352 (RC-4): the row's own name");
        assert_eq!(
            legacy.map(|l| l.2),
            [State::Operational, State::Operational, State::Operational, State::Operational, State::Degraded]
        );
        let blind = Snapshot { beats: None, database_up: false, db: None, ..healthy() };
        assert_eq!(
            legacy_states(&blind),
            [State::Operational, State::Down, State::Down, State::Degraded, State::Degraded]
        );
    }

    fn legacy_states(s: &Snapshot) -> [State; 5] {
        legacy(s).map(|l| l.2)
    }

    #[test]
    fn instances_miss_beats_then_count_as_down() {
        assert_eq!(instance_state(&beat("a", &["api"], 5), NOW), State::Operational);
        assert_eq!(instance_state(&beat("a", &["api"], 15), NOW), State::Degraded);
        assert_eq!(instance_state(&beat("a", &["api"], 21), NOW), State::Down);
    }
}
