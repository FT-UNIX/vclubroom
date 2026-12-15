//! Admin › Audit log (E35-S02), moved from Java's `AuditController` and `AuditService` in #598 F1: the entries newest
//! first, 50 at a time, each filter only when given; every admin who appears in it (U-21); the action codes seen so
//! far; and the daily prune that keeps a year (/privacy: "Moderation and audit log entries: 1 year").

use std::time::Duration;

use axum::Json;
use axum::extract::State;
use platform::AppState;
use platform::db::PgPool;
use platform::http::{Access, ApiProblem, ApiRoutes, Params, bad_parameter};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use time::OffsetDateTime;
use uuid::Uuid;

/// Java's page size.
pub const PAGE: i64 = 50;
/// Java's `KEPT`: entries older than this are pruned.
pub const KEPT: time::Duration = time::Duration::days(365);
/// The prune's first run after the worker starts, then [`EVERY`] (Java: daily at 04:37; both are idempotent, and
/// Java's runs alongside until #598 F6 removes it).
const FIRST_AFTER: Duration = Duration::from_mins(10);
const EVERY: Duration = Duration::from_hours(24);

/// #1603: the actor of what Clubroom did itself (a one-off migration, the break-glass command), which no person is.
/// The same value as `audit::SETUP_ACTOR` (#1338) once that lands.
const SETUP_ACTOR: Uuid = Uuid::nil();

/// The api role's: admins only, as Java's /api/admin/**.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .get("/api/admin/audit", Access::Admin, page_route)
        .get("/api/admin/audit/actors", Access::Admin, actors_route)
        .get("/api/admin/audit/actions", Access::Admin, actions_route)
}

/// One entry, as Java's `AuditEntry` writes it (its fields in its order, nulls included).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: Uuid,
    #[serde(with = "platform::instant")]
    pub at: OffsetDateTime,
    pub actor_id: Uuid,
    pub action: String,
    pub target_type: String,
    pub target_id: String,
    pub target_label: Option<String>,
    /// The stored object, keys in the database's order as Java re-writes it; `{}` for anything else.
    pub details: Box<RawValue>,
    /// The name the log shows for an actor that isn't a person; null for people (the page looks them up).
    pub actor_label: Option<&'static str>,
}

/// Java's `AuditPage`: `nextBefore` is the last entry's `at` when the page is full, for the next page's `before`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<Entry>,
    #[serde(with = "platform::instant::option")]
    pub next_before: Option<OffsetDateTime>,
}

/// The filters, as the query string gives them. An empty value is no filter, as Spring converts it to null.
#[derive(Debug, Default, Clone, Deserialize)]
pub struct Filters {
    pub action: Option<String>,
    pub actor: Option<String>,
    pub target: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub before: Option<String>,
}

/// The filters once read: Java's `page(action, actorId, target, from, to, before)`.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Query {
    pub action: Option<String>,
    pub actor: Option<Uuid>,
    pub target: Option<String>,
    pub from: Option<OffsetDateTime>,
    /// The earlier of `to` and `before`.
    pub until: Option<OffsetDateTime>,
}

impl Filters {
    /// 400 `INVALID_PARAMETER` for an actor that isn't a UUID or a time that isn't ISO-8601 (Java: Spring's 400).
    ///
    /// # Errors
    /// The parameter that doesn't parse.
    pub fn read(self) -> Result<Query, ApiProblem> {
        let given = |v: Option<String>| v.filter(|v| !v.is_empty());
        let instant = |name: &str, v: Option<String>| {
            given(v)
                .map(|t| platform::instant::parse(&t).ok_or_else(|| bad_parameter(format!("{name} isn't a time: {t}"))))
                .transpose()
        };
        let actor = given(self.actor)
            .map(|a| Uuid::parse_str(&a).map_err(|_| bad_parameter(format!("actor isn't an id: {a}"))))
            .transpose()?;
        let from = instant("from", self.from)?;
        let to = instant("to", self.to)?;
        let before = instant("before", self.before)?;
        let until = match (before, to) {
            (Some(b), Some(t)) if b < t => Some(b),
            (Some(b), None) => Some(b),
            (_, t) => t,
        };
        Ok(Query {
            action: self.action.filter(|a| !a.trim().is_empty()),
            actor,
            target: self.target.filter(|t| !t.trim().is_empty()).map(|t| t.trim().to_owned()),
            from,
            until,
        })
    }
}

/// jsonb's text with the spaces it puts after `,` and `:` taken out: Java's compact form, keys in the same order.
/// Anything but an object is `{}`, as Java's `details` reads it.
fn compact(text: &str) -> Box<RawValue> {
    let mut out = String::with_capacity(text.len());
    let (mut in_string, mut escaped) = (false, false);
    for c in text.chars() {
        if in_string {
            out.push(c);
            match (escaped, c) {
                (true, _) => escaped = false,
                (false, '\\') => escaped = true,
                (false, '"') => in_string = false,
                _ => {}
            }
        } else if c == '"' {
            in_string = true;
            out.push(c);
        } else if !c.is_ascii_whitespace() {
            out.push(c);
        }
    }
    if out.starts_with('{')
        && let Ok(raw) = RawValue::from_string(out)
    {
        return raw;
    }
    RawValue::from_string("{}".to_owned()).expect("{} is JSON")
}

/// Newest first, [`PAGE`] at a time.
///
/// # Errors
/// The database's.
pub async fn page(pool: &PgPool, q: &Query) -> Result<Page, sqlx::Error> {
    let rows = sqlx::query!(
        r#"SELECT id, at, actor_id, action, target_type, target_id, target_label, details::text AS "details!"
           FROM audit.entries
           WHERE ($1::text IS NULL OR action = $1)
             AND ($2::uuid IS NULL OR actor_id = $2)
             AND ($3::text IS NULL OR target_id = $3)
             AND ($4::timestamptz IS NULL OR at >= $4)
             AND ($5::timestamptz IS NULL OR at < $5)
           ORDER BY at DESC, id
           LIMIT $6"#,
        q.action,
        q.actor,
        q.target,
        q.from,
        q.until,
        PAGE,
    )
    .fetch_all(pool)
    .await?;
    let items: Vec<Entry> = rows
        .into_iter()
        .map(|r| Entry {
            id: r.id,
            at: r.at,
            actor_id: r.actor_id,
            action: r.action,
            target_type: r.target_type,
            target_id: r.target_id,
            target_label: r.target_label,
            details: compact(&r.details),
            actor_label: (r.actor_id == SETUP_ACTOR).then_some("Clubroom setup"),
        })
        .collect();
    let full = i64::try_from(items.len()).is_ok_and(|n| n == PAGE);
    let next_before = if full { items.last().map(|e| e.at) } else { None };
    Ok(Page { items, next_before })
}

/// U-21: everyone who has done something in the log, for the admin filter (Java's query, so its order).
///
/// # Errors
/// The database's.
pub async fn actors(pool: &PgPool) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(r#"SELECT DISTINCT actor_id AS "actor!" FROM audit.entries WHERE actor_id IS NOT NULL"#)
        .fetch_all(pool)
        .await
}

/// The action codes seen so far, for the filter.
///
/// # Errors
/// The database's.
pub async fn actions(pool: &PgPool) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar!("SELECT DISTINCT action FROM audit.entries ORDER BY action").fetch_all(pool).await
}

/// Deletes the entries older than [`KEPT`]; how many.
///
/// # Errors
/// The database's.
pub async fn prune(pool: &PgPool, now: OffsetDateTime) -> Result<u64, sqlx::Error> {
    Ok(sqlx::query!("DELETE FROM audit.entries WHERE at < $1", now - KEPT).execute(pool).await?.rows_affected())
}

/// The worker role's: [`prune`] after [`FIRST_AFTER`], then every [`EVERY`], until `stop`. Safe on several instances.
pub async fn prune_periodically(pool: PgPool, stop: impl Future<Output = ()>) {
    tokio::pin!(stop);
    let mut wait = FIRST_AFTER;
    loop {
        tokio::select! {
            () = &mut stop => return,
            () = tokio::time::sleep(wait) => {}
        }
        wait = EVERY;
        match prune(&pool, OffsetDateTime::now_utc()).await {
            Ok(n) if n > 0 => tracing::info!(deleted = n, "audit log: entries older than a year pruned"),
            Ok(_) => {}
            Err(error) => tracing::warn!(%error, "audit log: the prune failed"),
        }
    }
}

type Answer<T> = Result<Json<T>, ApiProblem>;

async fn page_route(State(state): State<AppState>, Params(filters): Params<Filters>) -> Answer<Page> {
    let query = filters.read()?;
    Ok(Json(page(&state.pool, &query).await?))
}

async fn actors_route(State(state): State<AppState>) -> Answer<Vec<Uuid>> {
    Ok(Json(actors(&state.pool).await?))
}

async fn actions_route(State(state): State<AppState>) -> Answer<Vec<String>> {
    Ok(Json(actions(&state.pool).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn details_keep_jsonbs_order_without_its_spaces() {
        let text = r#"{"reason": "Leaked, token: \"x\" ok", "previous": [1, 2], "n": {"a b": true}}"#;
        assert_eq!(compact(text).get(), r#"{"reason":"Leaked, token: \"x\" ok","previous":[1,2],"n":{"a b":true}}"#);
        assert_eq!(compact(r#"{"a": "\\"}"#).get(), r#"{"a":"\\"}"#);
        assert_eq!(compact("[1, 2]").get(), "{}");
        assert_eq!(compact("{}").get(), "{}");
    }

    #[test]
    fn empty_filters_are_none_and_until_is_the_earlier_of_to_and_before() {
        assert_eq!(
            Filters { action: Some(" ".into()), actor: Some(String::new()), ..Filters::default() }.read().unwrap(),
            Query::default()
        );
        let t = |s: &str| platform::instant::parse(s).unwrap();
        let read = |to: Option<&str>, before: Option<&str>| {
            Filters { to: to.map(Into::into), before: before.map(Into::into), ..Filters::default() }
                .read()
                .unwrap()
                .until
        };
        let (early, late) = ("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z");
        assert_eq!(read(Some(late), Some(early)), Some(t(early)));
        assert_eq!(read(Some(early), Some(late)), Some(t(early)));
        assert_eq!(read(None, Some(late)), Some(t(late)));
        assert_eq!(read(Some(late), None), Some(t(late)));
        let target = Filters { target: Some(" abc ".into()), ..Filters::default() }.read().unwrap().target;
        assert_eq!(target.as_deref(), Some("abc"));
    }

    #[test]
    fn a_bad_actor_or_time_is_a_400() {
        for bad in [
            Filters { actor: Some("nope".into()), ..Filters::default() },
            Filters { from: Some("yesterday".into()), ..Filters::default() },
        ] {
            assert!(bad.read().is_err());
        }
    }
}
