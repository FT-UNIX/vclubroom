//! The activity feed's log (#1634): what an area records for `social`'s feed (Java's `ActivityRecorder`), through the
//! outbox in the transaction of the change it records, as [`crate::realtime`] does for pushes (ARCHITECTURE.md §8).
//! `social::activity::record` writes the row; a repeat records nothing new.

use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::outbox::{self, Target};

/// The outbox kind.
pub const KIND: &str = "social.activity";

/// One activity: `kind` is `JOINED_CLUB`, `POSTED`, `SCHEDULED_EVENT` or `NEW_CLUB`; `target_id` the membership, post,
/// event or club. `private_join` and `closed_join` are a join's (U-20, #1351 PV-3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub kind: String,
    pub actor_id: Uuid,
    pub club_id: Uuid,
    pub space_id: Option<Uuid>,
    pub target_id: Uuid,
    pub title: Option<String>,
    pub excerpt: Option<String>,
    #[serde(with = "crate::instant")]
    pub at: OffsetDateTime,
    #[serde(default)]
    pub private_join: bool,
    #[serde(default)]
    pub closed_join: bool,
}

/// Records `activity` once the caller's transaction commits.
///
/// # Errors
/// The outbox insert failed.
pub async fn queue(tx: &mut PgConnection, activity: &Activity) -> Result<(), sqlx::Error> {
    let payload = serde_json::to_value(activity).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
    outbox::append(tx, Target::Rust, KIND, &payload).await.map(|_| ())
}
