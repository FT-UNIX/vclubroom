//! #1610 (U-321): when each release line (major.minor of `APP_VERSION`) first started, as Java's `ReleaseStarts` records
//! it: whichever process gets there first writes the row; the "Clubroom has been updated" card keys on 1.5's moment.

use platform::db::PgPool;
use time::OffsetDateTime;

/// "1.5" for "v1.5.2"; None for anything that isn't a release ("local", "main@…").
#[must_use]
pub fn line(version: &str) -> Option<String> {
    let rest = version.trim().strip_prefix('v')?;
    let mut parts = rest.split('.');
    let (major, minor, patch) = (parts.next()?, parts.next()?, parts.next()?);
    let numeric = |p: &str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit());
    (parts.next().is_none() && numeric(major) && numeric(minor) && numeric(patch)).then(|| format!("{major}.{minor}"))
}

/// Records this release line's first start, if it's a release, retrying while the database isn't there yet (the pool
/// connects lazily). Never fails the process.
pub async fn record_first_start(pool: PgPool, version: String) {
    let Some(release) = line(&version) else { return };
    for attempt in 0..30u32 {
        let done = sqlx::query(
            "INSERT INTO identity.release_starts (release, first_started_at) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        )
        .bind(&release)
        .bind(OffsetDateTime::now_utc())
        .execute(&pool)
        .await;
        match done {
            Ok(_) => return,
            Err(e) if attempt == 29 => {
                tracing::warn!(error = %e, %release, "couldn't record the release's first start");
            }
            Err(_) => tokio::time::sleep(std::time::Duration::from_secs(2)).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::line;

    #[test]
    fn release_lines_are_major_dot_minor() {
        assert_eq!(line("v1.5.2").as_deref(), Some("1.5"));
        assert_eq!(line("v10.0.0").as_deref(), Some("10.0"));
        for not in ["local", "main@abc123", "v1.5", "v1.5.2-rc1", "1.5.2", ""] {
            assert_eq!(line(not), None, "{not}");
        }
    }
}
