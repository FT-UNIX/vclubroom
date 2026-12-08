//! Icons for profile links (E42-S04), served from here so profiles never load anything from other sites. Only
//! serving them has moved: queueing hosts when links are saved, fetching icons and pruning them stay with the Java
//! backend until profile looks move, and both read `social.link_icons`.

use sqlx::PgExecutor;

/// What the table knows about a host.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lookup {
    /// The PNG at the size asked, when there is one.
    pub png: Option<Vec<u8>>,
    /// Whether the host has been tried at least once: until then, no icon only means "not yet".
    pub checked: bool,
}

/// The icon at 32 px, or 64 for `size >= 64`.
pub async fn icon(db: impl PgExecutor<'_>, host: &str, size: i32) -> Result<Lookup, sqlx::Error> {
    let host = host.to_lowercase();
    let row = sqlx::query!(
        r#"SELECT CASE WHEN $2 THEN icon_64 ELSE icon_32 END AS png, checked_at IS NOT NULL AS "checked!"
           FROM social.link_icons WHERE host = $1"#,
        host,
        size >= 64
    )
    .fetch_optional(db)
    .await?;
    Ok(row.map_or(Lookup { png: None, checked: false }, |r| Lookup { png: r.png, checked: r.checked }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn icons_by_size_and_hosts_not_yet_tried() {
        let Some(pool) = platform::testing::database().await else { return };
        sqlx::query(
            "INSERT INTO social.link_icons (host, icon_32, icon_64, checked_at, next_check_at)
             VALUES ('github.com', '\\x3332', '\\x3634', now(), now()), ('tried.invalid', NULL, NULL, now(), now()),
                    ('new.invalid', NULL, NULL, NULL, now())",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(icon(&pool, "GitHub.com", 32).await.unwrap(), Lookup { png: Some(b"32".to_vec()), checked: true });
        assert_eq!(icon(&pool, "github.com", 64).await.unwrap().png, Some(b"64".to_vec()));
        assert_eq!(icon(&pool, "github.com", 500).await.unwrap().png, Some(b"64".to_vec()));
        assert_eq!(icon(&pool, "tried.invalid", 32).await.unwrap(), Lookup { png: None, checked: true });
        assert_eq!(icon(&pool, "new.invalid", 32).await.unwrap(), Lookup { png: None, checked: false });
        assert_eq!(icon(&pool, "unknown.invalid", 32).await.unwrap(), Lookup { png: None, checked: false });
    }
}
