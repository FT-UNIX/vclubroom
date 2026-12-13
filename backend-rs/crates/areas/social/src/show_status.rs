//! "Show my status" (U-153 A, PM-4; #1110): on by default; off, everyone sees me offline with no status, as if
//! invisible, for good rather than for a while.

use sqlx::PgExecutor;
use uuid::Uuid;

pub async fn shown(db: impl PgExecutor<'_>, me: Uuid) -> Result<bool, sqlx::Error> {
    Ok(sqlx::query_scalar!("SELECT show_status FROM social.settings WHERE user_id = $1", me)
        .fetch_optional(db)
        .await?
        .unwrap_or(true))
}

pub async fn choose(db: impl PgExecutor<'_>, me: Uuid, show: bool) -> Result<bool, sqlx::Error> {
    sqlx::query!(
        "INSERT INTO social.settings (user_id, show_status) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET show_status = excluded.show_status",
        me,
        show
    )
    .execute(db)
    .await?;
    Ok(show)
}
