//! A club's timeline (`history.timeline_entries`), built from the clubs' events as Java's `TimelineProjector` did,
//! and read newest first a page at a time (Java's `TimelineQueryService`).
//!
//! Each fact has Java's dedup key, unique per club, so a redelivered event, or the same event projected by Java's
//! projector and this one during the release both backends run, is one row. The keys of owner events end with the
//! instant as Java's `Instant.toString` writes it, which `platform::instant::format` matches.

use std::collections::HashMap;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use identity::UserSummary;
use platform::db::PgPool;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use time::OffsetDateTime;
use time::macros::datetime;
use uuid::Uuid;

/// `club.creation_requested`: Java's `ClubCreationRequested`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreationRequested {
    pub club_id: Uuid,
    pub founder_id: Uuid,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

/// `club.approved`: Java's `ClubApproved`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Approved {
    pub club_id: Uuid,
    pub founder_id: Uuid,
    pub approved_by: Option<Uuid>,
    pub era: i32,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

/// `club.archived`: Java's `ClubArchived`. Rows raised before S07's second part carried only the club, for the
/// calendar; those are left to Java's projector, which still ran then.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Archived {
    pub club_id: Uuid,
    pub ended_era: Option<i32>,
    pub archived_by: Option<Uuid>,
    pub reason: Option<String>,
    #[serde(default, with = "platform::instant::option")]
    pub occurred_at: Option<OffsetDateTime>,
}

/// `club.revived`: Java's `ClubRevived`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Revived {
    pub club_id: Uuid,
    pub new_era: i32,
    pub new_owner_id: Uuid,
    pub approved_by: Option<Uuid>,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

/// `membership.owner_added` and `membership.owner_removed`: Java's `OwnerAdded` and `OwnerRemoved`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnerChanged {
    pub club_id: Uuid,
    pub user_id: Uuid,
    pub reason: Option<String>,
    pub by: Option<Uuid>,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

/// `membership.owner_stepped_down`: Java's `OwnerSteppedDown`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnerSteppedDown {
    pub club_id: Uuid,
    pub user_id: Uuid,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

/// One fact to record.
struct Fact<'a> {
    club: Uuid,
    era: i32,
    kind: &'a str,
    actor: Option<Uuid>,
    subject: Option<Uuid>,
    data: Value,
    occurred_at: OffsetDateTime,
    dedup_key: String,
}

async fn record(pool: &PgPool, f: Fact<'_>) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "INSERT INTO history.timeline_entries (id, club_id, era, type, actor_id, subject_id, data, occurred_at, dedup_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (club_id, dedup_key) DO NOTHING",
        Uuid::now_v7(),
        f.club,
        f.era,
        f.kind,
        f.actor,
        f.subject,
        f.data,
        f.occurred_at,
        f.dedup_key
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// Owner events carry no era: the club's era when the event is projected is the one it happened in, since eras only
/// change at an archival or a revival, which owners can't overlap with.
async fn era_now(pool: &PgPool, club: Uuid) -> Result<i32, sqlx::Error> {
    clubs::current_era(pool, club).await?.ok_or(sqlx::Error::RowNotFound)
}

fn reason(text: Option<&str>) -> Value {
    json!({ "reason": text.unwrap_or("") })
}

pub async fn creation_requested(pool: &PgPool, e: CreationRequested) -> Result<(), sqlx::Error> {
    let key = format!("CREATION_REQUESTED:{}", e.club_id);
    let fact = Fact {
        club: e.club_id,
        era: 0,
        kind: "CREATION_REQUESTED",
        actor: Some(e.founder_id),
        subject: Some(e.founder_id),
        data: json!({}),
        occurred_at: e.occurred_at,
        dedup_key: key,
    };
    record(pool, fact).await
}

pub async fn approved(pool: &PgPool, e: Approved) -> Result<(), sqlx::Error> {
    let fact = Fact {
        club: e.club_id,
        era: e.era,
        kind: "FOUNDED",
        actor: e.approved_by,
        subject: Some(e.founder_id),
        data: json!({}),
        occurred_at: e.occurred_at,
        dedup_key: format!("FOUNDED:{}", e.club_id),
    };
    record(pool, fact).await
}

/// Returns whether it was recorded: an old row without the archival's details isn't.
pub async fn archived(pool: &PgPool, e: Archived) -> Result<bool, sqlx::Error> {
    let (Some(era), Some(occurred_at)) = (e.ended_era, e.occurred_at) else { return Ok(false) };
    let fact = Fact {
        club: e.club_id,
        era,
        kind: "ARCHIVED",
        actor: e.archived_by,
        subject: None,
        data: reason(e.reason.as_deref()),
        occurred_at,
        dedup_key: format!("ARCHIVED:{}:{era}", e.club_id),
    };
    record(pool, fact).await?;
    Ok(true)
}

/// The first line of the new era: approved by the admin, about the new owner.
pub async fn revived(pool: &PgPool, e: Revived) -> Result<(), sqlx::Error> {
    let fact = Fact {
        club: e.club_id,
        era: e.new_era,
        kind: "REVIVED",
        actor: e.approved_by,
        subject: Some(e.new_owner_id),
        data: json!({}),
        occurred_at: e.occurred_at,
        dedup_key: format!("REVIVED:{}:{}", e.club_id, e.new_era),
    };
    record(pool, fact).await
}

async fn owner(pool: &PgPool, kind: &str, e: OwnerChanged) -> Result<(), sqlx::Error> {
    let at = platform::instant::format(e.occurred_at);
    let fact = Fact {
        club: e.club_id,
        era: era_now(pool, e.club_id).await?,
        kind,
        actor: e.by,
        subject: Some(e.user_id),
        data: reason(e.reason.as_deref()),
        occurred_at: e.occurred_at,
        dedup_key: format!("{kind}:{}:{}:{at}", e.club_id, e.user_id),
    };
    record(pool, fact).await
}

pub async fn owner_added(pool: &PgPool, e: OwnerChanged) -> Result<(), sqlx::Error> {
    owner(pool, "OWNER_ADDED", e).await
}

pub async fn owner_removed(pool: &PgPool, e: OwnerChanged) -> Result<(), sqlx::Error> {
    owner(pool, "OWNER_REMOVED", e).await
}

pub async fn owner_stepped_down(pool: &PgPool, e: OwnerSteppedDown) -> Result<(), sqlx::Error> {
    let at = platform::instant::format(e.occurred_at);
    let fact = Fact {
        club: e.club_id,
        era: era_now(pool, e.club_id).await?,
        kind: "OWNER_STEPPED_DOWN",
        actor: Some(e.user_id),
        subject: Some(e.user_id),
        data: json!({}),
        occurred_at: e.occurred_at,
        dedup_key: format!("OWNER_STEPPED_DOWN:{}:{}:{at}", e.club_id, e.user_id),
    };
    record(pool, fact).await
}

/// One fact of a club's life (Java's `TimelineEntryView`): `actor` did it, `subject` is who it concerns (none for an
/// archival).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: Uuid,
    pub era: i32,
    #[serde(rename = "type")]
    pub kind: String,
    pub actor: Option<UserSummary>,
    pub subject: Option<UserSummary>,
    pub data: Value,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

/// A keyset page (Java's `CursorPage`): `nextCursor` is null on the last one.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<Entry>,
    pub next_cursor: Option<String>,
}

/// Java's `TimeCursor`: base64url, without padding, of `<instant>|<id>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cursor {
    pub at: OffsetDateTime,
    pub id: Uuid,
}

impl Cursor {
    /// "Newer than any entry": where the first page starts.
    pub const FIRST: Self = Self { at: datetime!(9999-12-31 23:59:59 UTC), id: Uuid::max() };

    #[must_use]
    pub fn encode(self) -> String {
        URL_SAFE_NO_PAD.encode(format!("{}|{}", platform::instant::format(self.at), self.id))
    }

    #[must_use]
    pub fn decode(token: &str) -> Option<Self> {
        let raw = String::from_utf8(URL_SAFE_NO_PAD.decode(token.trim_end_matches('=')).ok()?).ok()?;
        let (at, id) = raw.split_once('|')?;
        Some(Self { at: platform::instant::parse(at)?, id: Uuid::parse_str(id).ok()? })
    }
}

/// Up to `limit` entries older than `after`, newest first.
pub async fn page(conn: &mut PgConnection, club: Uuid, after: Cursor, limit: i64) -> Result<Page, sqlx::Error> {
    let mut rows = sqlx::query!(
        r#"SELECT id, era, type AS kind, actor_id, subject_id, data, occurred_at FROM history.timeline_entries
           WHERE club_id = $1 AND (occurred_at < $2 OR (occurred_at = $2 AND id < $3))
           ORDER BY occurred_at DESC, id DESC
           LIMIT $4"#,
        club,
        after.at,
        after.id,
        limit + 1
    )
    .fetch_all(&mut *conn)
    .await?;
    let more = i64::try_from(rows.len()).unwrap_or(i64::MAX) > limit;
    rows.truncate(usize::try_from(limit).unwrap_or(usize::MAX));
    let next_cursor = more.then(|| rows.last().map(|r| Cursor { at: r.occurred_at, id: r.id }.encode())).flatten();
    let mut ids: Vec<Uuid> = rows.iter().flat_map(|r| [r.actor_id, r.subject_id]).flatten().collect();
    ids.sort_unstable();
    ids.dedup();
    let people: HashMap<Uuid, UserSummary> = identity::summaries(&mut *conn, &ids).await?;
    let person = |id: Option<Uuid>| id.and_then(|id| people.get(&id).cloned());
    let items = rows
        .into_iter()
        .map(|r| Entry {
            id: r.id,
            era: r.era,
            kind: r.kind,
            actor: person(r.actor_id),
            subject: person(r.subject_id),
            data: r.data,
            occurred_at: r.occurred_at,
        })
        .collect();
    Ok(Page { items, next_cursor })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursors_are_java_s() {
        // Java: new TimeCursor(Instant.parse("2026-12-08T10:00:00.123400Z"), id).encode()
        let id = Uuid::parse_str("0190f0e4-0000-7000-8000-000000000001").unwrap();
        let cursor = Cursor { at: datetime!(2026-12-08 10:00:00.1234 UTC), id };
        let token = cursor.encode();
        assert_eq!(
            String::from_utf8(URL_SAFE_NO_PAD.decode(&token).unwrap()).unwrap(),
            "2026-12-08T10:00:00.123400Z|0190f0e4-0000-7000-8000-000000000001"
        );
        assert_eq!(Cursor::decode(&token), Some(cursor));
        assert_eq!(Cursor::decode("not a cursor"), None);
        assert_eq!(Cursor::decode(&URL_SAFE_NO_PAD.encode("2026-12-08T10:00:00Z")), None);
    }

    #[test]
    fn an_old_archival_row_is_read_and_left_alone() {
        let old: Archived = serde_json::from_value(json!({"clubId": "0190f0e4-0000-7000-8000-000000000001"})).unwrap();
        assert_eq!((old.ended_era, old.occurred_at), (None, None));
    }
}
