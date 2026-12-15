//! The audit log: what admins and moderators did, written in the action's transaction so it rolls
//! back with it (Java's `AuditTrail.record`). Admin › Audit log reads it, and Java prunes it, until audit moves.

use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// One entry: an action code (`EMOJI_ADDED`), what it was done to (`EMOJI` and its id) and something readable about
/// it at that moment.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry<'a> {
    pub actor: Uuid,
    pub action: &'a str,
    pub target_type: &'a str,
    pub target_id: String,
    pub label: Option<String>,
    pub details: serde_json::Value,
}

/// #1338 (FA-2): the actor of what's done on the server itself (the break-glass command), shown as "Clubroom setup".
pub const SETUP_ACTOR: Uuid = Uuid::nil();

/// Java keeps labels to 200 UTF-16 units.
const LABEL: usize = 200;

fn shortened(label: String) -> String {
    let mut units = 0;
    let end = label.char_indices().find_map(|(i, c)| {
        units += c.len_utf16();
        (units > LABEL).then_some(i)
    });
    match end {
        // Java's substring could split a surrogate pair; a char boundary is as close as Rust's strings allow.
        Some(i) => label[..i].to_owned(),
        None => label,
    }
}

/// Writes an entry, in the caller's transaction.
///
/// # Errors
/// The database's.
pub async fn record(conn: &mut PgConnection, entry: Entry<'_>, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "INSERT INTO audit.entries (id, at, actor_id, action, target_type, target_id, target_label, details)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        Uuid::now_v7(),
        now,
        entry.actor,
        entry.action,
        entry.target_type,
        entry.target_id,
        entry.label.map(shortened),
        entry.details,
    )
    .execute(conn)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_keep_200_utf16_units() {
        assert_eq!(shortened("a".repeat(201)).len(), 200);
        assert_eq!(shortened(":ok:".into()), ":ok:");
        let emoji = "😀".repeat(101); // 2 units each
        assert_eq!(shortened(emoji).chars().count(), 100);
    }
}
