//! What a report about a custom emoji shows (#598 F3, Java's `EmojiCatalog.find`): its club (None: the Community's),
//! who added it, and its name.

use sqlx::PgConnection;
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reported {
    pub club: Option<Uuid>,
    pub added_by: Uuid,
    pub name: String,
}

/// An emoji by id.
///
/// # Errors
/// The database's.
pub async fn find(conn: &mut PgConnection, id: Uuid) -> Result<Option<Reported>, sqlx::Error> {
    sqlx::query_as!(Reported, "SELECT club_id AS club, created_by AS added_by, name FROM emoji.emoji WHERE id = $1", id)
        .fetch_optional(conn)
        .await
}
