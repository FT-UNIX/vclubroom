//! The changelog (E19-S03), from what git-cliff wrote at the last deploy: deploy/deploy.sh's `--context`, a JSON list
//! of releases with their commits. Read again only when the file changes. git-cliff's commits carry their authors'
//! names and emails: only the version, date, section, scope, description and breaking flag go out. No file, or one
//! that doesn't parse: no changelog.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use serde::Serialize;
use serde_json::Value;
use time::OffsetDateTime;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Changelog {
    /// The newest release's version: the one running.
    pub current: Option<String>,
    pub releases: Vec<Release>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Release {
    /// None for unreleased changes.
    pub version: Option<String>,
    #[serde(with = "platform::instant::option")]
    pub date: Option<OffsetDateTime>,
    pub sections: Vec<Section>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Section {
    pub title: String,
    pub changes: Vec<Change>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Change {
    pub scope: Option<String>,
    pub description: String,
    pub breaking: bool,
}

impl Changelog {
    const NONE: Self = Self { current: None, releases: Vec::new() };
}

/// The sections users care most about, first; the others follow in the order they first appear.
const ORDER: [&str; 3] = ["Features", "Fixes", "Performance"];

/// git-cliff's context as a changelog. A commit without a group is one users wouldn't notice; a release with none
/// of those is left out.
#[must_use]
pub fn parse(releases: &Value) -> Changelog {
    let mut out = Vec::new();
    for release in releases.as_array().into_iter().flatten() {
        let mut sections: Vec<Section> = Vec::new();
        for commit in release["commits"].as_array().into_iter().flatten() {
            let Some(group) = text(&commit["group"]) else { continue };
            let change = Change {
                scope: text(&commit["scope"]),
                description: commit["message"].as_str().and_then(|m| m.lines().next()).unwrap_or("").to_owned(),
                breaking: flag(&commit["breaking"]),
            };
            match sections.iter_mut().find(|s| s.title == group) {
                Some(section) => section.changes.push(change),
                None => sections.push(Section { title: group, changes: vec![change] }),
            }
        }
        if sections.is_empty() {
            continue;
        }
        sections.sort_by_key(|s| ORDER.iter().position(|o| *o == s.title).unwrap_or(ORDER.len()));
        let date = release["timestamp"].as_i64().and_then(|t| OffsetDateTime::from_unix_timestamp(t).ok());
        out.push(Release { version: text(&release["version"]), date, sections });
    }
    Changelog { current: out.iter().find_map(|r| r.version.clone()), releases: out }
}

/// A field as Jackson's `asText` reads it, missing and null being None.
fn text(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}

/// Jackson's `asBoolean`: true, or the text "true".
fn flag(value: &Value) -> bool {
    value.as_bool().unwrap_or_else(|| value.as_str().is_some_and(|s| s.trim() == "true"))
}

struct Cached {
    file: PathBuf,
    modified: SystemTime,
    changelog: Arc<Changelog>,
}

static CACHE: Mutex<Option<Cached>> = Mutex::new(None);

/// The changelog in `file` (`RELEASE_NOTES_FILE`), parsed again only when the file's modification time changes.
pub fn read(file: Option<&Path>) -> Arc<Changelog> {
    let none = || Arc::new(Changelog::NONE);
    let Some(file) = file else { return none() };
    let Ok(modified) = std::fs::metadata(file)
        .and_then(|m| if m.is_file() { m.modified() } else { Err(std::io::ErrorKind::NotFound.into()) })
    else {
        return none();
    };
    let mut cache = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(c) = cache.as_ref()
        && c.file == file
        && c.modified == modified
    {
        return c.changelog.clone();
    }
    let parsed = std::fs::read(file)
        .map_err(|e| e.to_string())
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).map_err(|e| e.to_string()));
    match parsed {
        Ok(releases) => {
            let changelog = Arc::new(parse(&releases));
            *cache = Some(Cached { file: file.to_owned(), modified, changelog: changelog.clone() });
            changelog
        }
        Err(error) => {
            tracing::warn!(file = %file.display(), %error, "couldn't read the release notes");
            none()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_what_users_notice_in_a_fixed_order_and_no_authors() {
        let log = parse(&json!([
            {"version": null, "timestamp": null, "commits": [{"message": "next", "group": "Fixes"}]},
            {"version": "v2.0.0", "timestamp": 1_796_030_100, "commits": [
                {"message": "docs: a guide", "group": "Documentation", "author": {"email": "a@x.invalid"}},
                {"message": "fix it\n\nbody", "group": "Fixes", "scope": "E1-S2"},
                {"message": "chore", "group": null},
                {"message": "faster", "group": "Performance", "breaking": "true"},
                {"message": "hello", "group": "Features", "breaking": true},
            ]},
            {"version": "v1.9.0", "timestamp": 1_796_000_000, "commits": [{"message": "chore", "group": null}]},
        ]));
        assert_eq!(log.current.as_deref(), Some("v2.0.0"), "the first release with a version");
        assert_eq!(log.releases.len(), 2, "a release with nothing users notice is left out");
        let titles: Vec<&str> = log.releases[1].sections.iter().map(|s| s.title.as_str()).collect();
        assert_eq!(titles, ["Features", "Fixes", "Performance", "Documentation"]);
        assert_eq!(
            log.releases[1].sections[1].changes[0],
            Change { scope: Some("E1-S2".into()), description: "fix it".into(), breaking: false }
        );
        assert!(log.releases[1].sections[2].changes[0].breaking);
        let wire = serde_json::to_string(&log).unwrap();
        assert!(!wire.contains("x.invalid"));
        assert!(wire.contains(r#""date":"2026-11-30T09:15:00Z""#), "{wire}");
    }

    #[test]
    fn nothing_without_a_readable_file() {
        assert_eq!(*read(None), Changelog::NONE);
        assert_eq!(*read(Some(Path::new("/nonexistent/changelog.json"))), Changelog::NONE);
        assert_eq!(parse(&json!({"not": "a list"})), Changelog::NONE);
    }

    #[test]
    fn read_again_when_the_file_changes() {
        let dir = std::env::temp_dir().join(format!("changelog-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("changelog.json");
        let write = |version: &str, mtime: u64| {
            std::fs::write(
                &file,
                json!([{"version": version, "commits": [{"message": "x", "group": "Fixes"}]}]).to_string(),
            )
            .unwrap();
            let at = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(mtime);
            std::fs::File::options().write(true).open(&file).unwrap().set_modified(at).unwrap();
        };
        write("v1.0.0", 1_000);
        assert_eq!(read(Some(&file)).current.as_deref(), Some("v1.0.0"));
        write("v1.1.0", 2_000);
        assert_eq!(read(Some(&file)).current.as_deref(), Some("v1.1.0"));
        std::fs::write(&file, "not json").unwrap();
        assert_eq!(*read(Some(&file)), Changelog::NONE, "a broken file: no changelog");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

/// #1611 SWW-4: when logins carried over from before the 1.5.0 cut-over end, the cut-over (`CLUBROOM_CUTOVER_AT`, as
/// Java reads it) + 7 days; None while it's unset, and (FP-1) until the cut-over has passed at `now`, so a cut-over
/// set ahead of time isn't published on the public, cached changelog. The setting is read once; the comparison is
/// each request's. A malformed value stops Java's start, so a deploy rolls back; here it's logged and read as unset.
#[must_use]
pub fn sessions_end_at(now: OffsetDateTime) -> Option<OffsetDateTime> {
    static AT: std::sync::OnceLock<Option<OffsetDateTime>> = std::sync::OnceLock::new();
    ends_at(*AT.get_or_init(|| cutover(std::env::var("CLUBROOM_CUTOVER_AT").ok().as_deref())), now)
}

fn ends_at(cutover: Option<OffsetDateTime>, now: OffsetDateTime) -> Option<OffsetDateTime> {
    cutover.filter(|at| now >= *at).map(|at| at + time::Duration::days(7))
}

fn cutover(raw: Option<&str>) -> Option<OffsetDateTime> {
    let raw = raw.map(str::trim).filter(|r| !r.is_empty())?;
    match OffsetDateTime::parse(raw, &time::format_description::well_known::Rfc3339) {
        Ok(at) => Some(at),
        Err(e) => {
            tracing::error!(error = %e, "CLUBROOM_CUTOVER_AT isn't an instant like 2026-12-20T10:00:00Z");
            None
        }
    }
}

#[cfg(test)]
mod cutover_tests {
    use super::{cutover, ends_at};
    use time::macros::datetime;

    #[test]
    fn carried_over_logins_end_seven_days_after_the_cutover() {
        assert_eq!(cutover(None), None);
        assert_eq!(cutover(Some("  ")), None);
        assert_eq!(cutover(Some("next friday")), None);
        let at = cutover(Some(" 2026-12-20T10:00:00Z "));
        assert_eq!(at, Some(datetime!(2026-12-20 10:00 UTC)));
        assert_eq!(ends_at(at, datetime!(2026-12-20 10:00 UTC)), Some(datetime!(2026-12-27 10:00 UTC)));
        assert_eq!(ends_at(at, datetime!(2026-12-21 08:00 UTC)), Some(datetime!(2026-12-27 10:00 UTC)));
    }

    /// FP-1: set ahead of time, nothing shows until the moment comes.
    #[test]
    fn nothing_shows_before_the_cutover() {
        let at = cutover(Some("2026-12-20T10:00:00Z"));
        assert_eq!(ends_at(at, datetime!(2026-12-20 09:59:59 UTC)), None);
        assert_eq!(ends_at(None, datetime!(2026-12-30 10:00 UTC)), None);
    }
}
