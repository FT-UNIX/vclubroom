//! "Show when I'm typing" (E40-S01, Settings › Privacy): on unless turned off.

use sqlx::PgExecutor;
use uuid::Uuid;

pub async fn shown(db: impl PgExecutor<'_>, me: Uuid) -> Result<bool, sqlx::Error> {
    Ok(sqlx::query_scalar!("SELECT show_typing FROM social.settings WHERE user_id = $1", me)
        .fetch_optional(db)
        .await?
        .unwrap_or(true))
}

pub async fn choose(db: impl PgExecutor<'_>, me: Uuid, show: bool) -> Result<bool, sqlx::Error> {
    sqlx::query!(
        "INSERT INTO social.settings (user_id, show_typing) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET show_typing = excluded.show_typing",
        me,
        show
    )
    .execute(db)
    .await?;
    Ok(show)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn on_until_turned_off() {
        let Some(pool) = platform::testing::database().await else { return };
        let me = identity::test_person(&pool, "me", None).await;
        assert!(shown(&pool, me).await.unwrap());
        assert!(!choose(&pool, me, false).await.unwrap());
        assert!(!shown(&pool, me).await.unwrap());
        assert!(choose(&pool, me, true).await.unwrap());
        assert!(shown(&pool, me).await.unwrap());
    }
}
