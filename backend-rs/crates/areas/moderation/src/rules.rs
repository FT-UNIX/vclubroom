//! The community rules (E42-S10): versions, the newest is what /rules shows; admins publish a new one on top of the
//! one they opened, and may tell everyone: a notice in the same transaction (#1825; Java's notification listener said
//! it from an outbox row before).

use std::collections::HashSet;

use clubs::Actor;
use domain::problem::{FieldError, Problem};
use domain::text::{java_len, java_strip};
use identity::UserSummary;
use platform::http::ApiProblem;
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgExecutor};
use time::OffsetDateTime;

use crate::{Error, Refusal};

/// The longest rules and note, in UTF-16 units (Java's `String.length`).
pub const MAX_BODY: usize = 20_000;
pub const MAX_NOTE: usize = 300;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Current {
    pub version: i32,
    pub body: String,
    pub note: Option<String>,
    #[serde(with = "platform::instant")]
    pub published_at: OffsetDateTime,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionSummary {
    pub version: i32,
    #[serde(with = "platform::instant")]
    pub published_at: OffsetDateTime,
    pub published_by: Option<UserSummary>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub version: i32,
    pub body: String,
    pub note: Option<String>,
    #[serde(with = "platform::instant")]
    pub published_at: OffsetDateTime,
    pub published_by: Option<UserSummary>,
}

/// What the console sends. Java validates it first: `baseVersion` required, `body` and `note` a little over the
/// service's limits.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishRequest {
    pub base_version: Option<i32>,
    pub body: Option<String>,
    pub note: Option<String>,
    pub tell_everyone: Option<bool>,
}

impl PublishRequest {
    /// Java's bean validation, in Java's words.
    ///
    /// # Errors
    /// 400 `VALIDATION_FAILED`, listing each field.
    pub fn validate(&self) -> Result<(), ApiProblem> {
        let mut errors = Vec::new();
        if self.base_version.is_none() {
            errors.push(FieldError { field: "baseVersion".into(), message: "must not be null".into() });
        }
        let too_long = |value: &Option<String>, max: usize| value.as_deref().is_some_and(|v| java_len(v) > max);
        if too_long(&self.body, MAX_BODY + 1000) {
            errors.push(FieldError {
                field: "body".into(),
                message: format!("size must be between 0 and {}", MAX_BODY + 1000),
            });
        }
        if too_long(&self.note, MAX_NOTE + 100) {
            errors.push(FieldError {
                field: "note".into(),
                message: format!("size must be between 0 and {}", MAX_NOTE + 100),
            });
        }
        if errors.is_empty() { Ok(()) } else { Err(Problem::validation_failed(errors).into()) }
    }
}

/// The newest version.
///
/// # Errors
/// [`Refusal::RulesNotFound`], or the database's.
pub async fn current(db: impl PgExecutor<'_>) -> Result<Current, Error> {
    sqlx::query_as!(
        Current,
        "SELECT version, body, note, published_at FROM report.community_rules ORDER BY version DESC LIMIT 1"
    )
    .fetch_optional(db)
    .await?
    .ok_or_else(|| Refusal::RulesNotFound.into())
}

/// Every version, newest first.
///
/// # Errors
/// The database's.
pub async fn history(conn: &mut PgConnection) -> Result<Vec<VersionSummary>, Error> {
    let rows = sqlx::query!(
        "SELECT version, published_at, published_by, note FROM report.community_rules ORDER BY version DESC"
    )
    .fetch_all(&mut *conn)
    .await?;
    let by: HashSet<_> = rows.iter().filter_map(|r| r.published_by).collect();
    let people = identity::summaries(&mut *conn, &by.into_iter().collect::<Vec<_>>()).await?;
    Ok(rows
        .into_iter()
        .map(|r| VersionSummary {
            version: r.version,
            published_at: r.published_at,
            published_by: r.published_by.and_then(|p| people.get(&p).cloned()),
            note: r.note,
        })
        .collect())
}

/// One version.
///
/// # Errors
/// [`Refusal::VersionNotFound`], or the database's.
pub async fn version(conn: &mut PgConnection, version: i32) -> Result<Version, Error> {
    let row = sqlx::query!(
        "SELECT body, note, published_at, published_by FROM report.community_rules WHERE version = $1",
        version
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Refusal::VersionNotFound)?;
    let published_by = match row.published_by {
        Some(by) => identity::summaries(&mut *conn, &[by]).await?.remove(&by),
        None => None,
    };
    Ok(Version { version, body: row.body, note: row.note, published_at: row.published_at, published_by })
}

/// Publishes a new version on top of the one the admin opened; if someone published since, it's refused
/// (`RULES_CHANGED`). A notice to everyone needs a note: "updated" alone says nothing.
///
/// # Errors
/// A [`Refusal`], or the database's.
pub async fn publish(
    conn: &mut PgConnection,
    actor: Actor,
    request: PublishRequest,
    now: OffsetDateTime,
) -> Result<Current, Error> {
    let text = java_strip(request.body.as_deref().unwrap_or("")).to_owned();
    let note = request.note.as_deref().map(java_strip).filter(|n| !n.is_empty()).map(str::to_owned);
    let tell_everyone = request.tell_everyone.unwrap_or(false);
    if text.is_empty() {
        return Err(Refusal::RulesEmpty.into());
    }
    if java_len(&text) > MAX_BODY {
        return Err(Refusal::RulesTooLong.into());
    }
    if note.as_deref().is_some_and(|n| java_len(n) > MAX_NOTE) {
        return Err(Refusal::NoteTooLong.into());
    }
    if tell_everyone && note.is_none() {
        return Err(Refusal::NoteRequired.into());
    }
    let latest = current(&mut *conn).await?;
    let base = request.base_version.unwrap_or_default();
    if latest.version != base {
        return Err(Refusal::RulesChanged.into());
    }
    if java_strip(&latest.body) == text {
        return Err(Refusal::RulesUnchanged.into());
    }
    let version = base + 1;
    // As stored: the answer and the next read agree.
    let now = now.replace_nanosecond(now.nanosecond() / 1000 * 1000).unwrap_or(now);
    let inserted = sqlx::query!(
        "INSERT INTO report.community_rules (version, body, note, published_by, published_at) VALUES ($1, $2, $3, $4, $5)",
        version,
        text,
        note,
        actor.user,
        now
    )
    .execute(&mut *conn)
    .await;
    match inserted {
        // two admins at the same moment
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => return Err(Refusal::RulesChanged.into()),
        other => {
            other?;
        }
    }
    let mut details = serde_json::json!({ "version": version, "toldEveryone": tell_everyone });
    if let Some(note) = &note {
        details["note"] = note.clone().into();
    }
    let entry = admin::audit::Entry {
        actor: actor.user,
        action: "RULES_UPDATED",
        target_type: "COMMUNITY_RULES",
        target_id: version.to_string(),
        label: Some(format!("Community rules v{version}")),
        details,
    };
    admin::audit::record(&mut *conn, entry, now).await?;
    if tell_everyone {
        tell(&mut *conn, version, note.as_deref()).await?;
    }
    Ok(Current { version, body: text, note, published_at: now })
}

/// NT-1 (the design lead, 2026-12-16): "The Community rules changed", with the admin's "what changed" note as its body
/// (Java said "The community rules were updated" / "What changed: …"), opening /rules at its note (#1834), to
/// everyone who can sign in; in the app only, and people can turn it off. Telling everyone needs a note, so there's
/// always one.
async fn tell(conn: &mut PgConnection, version: i32, note: Option<&str>) -> Result<(), sqlx::Error> {
    let recipients = sqlx::query_scalar!("SELECT id FROM identity.users WHERE status = 'ACTIVE' ORDER BY id")
        .fetch_all(&mut *conn)
        .await?;
    let draft = notify::Draft {
        kind: notify::Type::CommunityRulesUpdated,
        title: "The Community rules changed".to_owned(),
        body: note.map(str::to_owned),
        // #1834: the "What changed" card's heading takes focus; without a note there's no card
        link: Some(if note.is_some() { "/rules#what-changed" } else { "/rules" }.to_owned()),
        data: serde_json::json!({ "version": version }),
        dedup_key: format!("COMMUNITY_RULES_UPDATED:{version}"),
    };
    notify::request(conn, &notify::Request { draft, recipients, actor_id: None, through_busy: false }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_are_validated_like_java_s_bean_validation() {
        let fine =
            PublishRequest { base_version: Some(1), body: Some("x".repeat(21_000)), ..PublishRequest::default() };
        assert!(fine.validate().is_ok());
        let bad =
            PublishRequest { body: Some("x".repeat(21_001)), note: Some("n".repeat(401)), ..PublishRequest::default() };
        let problem = bad.validate().unwrap_err();
        let fields: Vec<_> = problem.0.errors.iter().map(|e| (e.field.as_str(), e.message.as_str())).collect();
        assert_eq!(
            fields,
            [
                ("baseVersion", "must not be null"),
                ("body", "size must be between 0 and 21000"),
                ("note", "size must be between 0 and 400")
            ]
        );
    }
}
