//! Icons for profile links (E42-S04), served from here so profiles never load anything from other sites. Saving links
//! queues their hosts (Java, with profile looks); the `media` role fetches due hosts a few at a time, keeps 32 and
//! 64 px PNGs, refreshes them monthly, retries failures weekly, and drops hosts nobody links to any more, as Java's
//! `LinkIcons` did. Hosts are claimed with skip locked and a lease, so any number of instances, and a Java backend
//! from before this release, can run it together. A failed refresh keeps the old icon.

use std::time::Duration;

use platform::egress::Egress;
use sqlx::{PgExecutor, PgPool};
use time::OffsetDateTime;

/// How often the media role looks for due hosts: often, so a host saved a moment ago shows its icon within seconds
/// (Java fetched those right after the save; here the next look does).
pub const EVERY: Duration = Duration::from_secs(5);
pub const BATCH: i64 = 5;
pub const LEASE: time::Duration = time::Duration::minutes(10);
pub const REFRESH: time::Duration = time::Duration::days(30);
pub const RETRY: time::Duration = time::Duration::days(7);
/// Hosts nobody links to any more go once a day.
const PRUNE_EVERY: Duration = Duration::from_hours(24);

/// Sites people often put on their profiles: fetched ahead when the app starts, so a link to them shows its icon at
/// once, and kept even while nobody links to them. As Java's `CommonLinkHosts` (a test keeps them the same).
pub const COMMON: &[&str] = &[
    // code
    "github.com",
    "www.github.com",
    "gitlab.com",
    "bitbucket.org",
    "codeberg.org",
    "gitea.com",
    "sr.ht",
    "stackoverflow.com",
    "codepen.io",
    "dev.to",
    "hashnode.com",
    "medium.com",
    "substack.com",
    "npmjs.com",
    "www.npmjs.com",
    "pypi.org",
    "crates.io",
    "hub.docker.com",
    "huggingface.co",
    "kaggle.com",
    "www.kaggle.com",
    "leetcode.com",
    "hackerrank.com",
    "www.hackerrank.com",
    "codeforces.com",
    "codewars.com",
    "www.codewars.com",
    "tryhackme.com",
    "www.hackthebox.com",
    "app.hackthebox.com",
    "root-me.org",
    "www.root-me.org",
    // 42 and us
    "profile.intra.42.fr",
    "42.fr",
    "www.42.fr",
    "42lisboa.com",
    "www.42lisboa.com",
    "42porto.com",
    "www.42porto.com",
    "ft-unix.club",
    "clubroom.ft-unix.club",
    // social
    "linkedin.com",
    "www.linkedin.com",
    "x.com",
    "twitter.com",
    "bsky.app",
    "mastodon.social",
    "threads.net",
    "www.threads.net",
    "instagram.com",
    "www.instagram.com",
    "facebook.com",
    "www.facebook.com",
    "tiktok.com",
    "www.tiktok.com",
    "reddit.com",
    "www.reddit.com",
    "discord.com",
    "discord.gg",
    "t.me",
    "telegram.me",
    "linktr.ee",
    "about.me",
    "keybase.io",
    // video, music, games, art
    "youtube.com",
    "www.youtube.com",
    "youtu.be",
    "twitch.tv",
    "www.twitch.tv",
    "vimeo.com",
    "spotify.com",
    "open.spotify.com",
    "soundcloud.com",
    "bandcamp.com",
    "itch.io",
    "steamcommunity.com",
    "store.steampowered.com",
    "chess.com",
    "www.chess.com",
    "lichess.org",
    "behance.net",
    "www.behance.net",
    "dribbble.com",
    "artstation.com",
    "www.artstation.com",
    "figma.com",
    "www.figma.com",
    "pinterest.com",
    "www.pinterest.com",
    "flickr.com",
    "www.flickr.com",
    "unsplash.com",
    // support and writing
    "patreon.com",
    "www.patreon.com",
    "ko-fi.com",
    "buymeacoffee.com",
    "www.buymeacoffee.com",
    "notion.so",
    "www.notion.so",
    "orcid.org",
    "scholar.google.com",
    "researchgate.net",
    "www.researchgate.net",
    "google.com",
    "www.google.com",
];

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

/// The hosts of links someone just saved (Java's `LinkIcons.queue`): new ones are due at once, so the media role's
/// next round (every [`EVERY`]) fetches them; known ones keep their schedule. Over 253 characters isn't a host.
///
/// # Errors
/// The database's.
pub async fn queue(db: impl PgExecutor<'_>, hosts: &[String], now: OffsetDateTime) -> Result<u64, sqlx::Error> {
    let mut wanted: Vec<String> = hosts.iter().filter(|h| h.len() <= 253).map(|h| h.to_lowercase()).collect();
    wanted.sort();
    wanted.dedup();
    if wanted.is_empty() {
        return Ok(0);
    }
    let done = sqlx::query!(
        "INSERT INTO social.link_icons (host, next_check_at) SELECT h, $2 FROM unnest($1::text[]) h
         ON CONFLICT (host) DO NOTHING",
        &wanted,
        now
    )
    .execute(db)
    .await?;
    Ok(done.rows_affected())
}

/// The common sites, due at once if they're new.
pub async fn seed(db: impl PgExecutor<'_>, now: OffsetDateTime) -> Result<u64, sqlx::Error> {
    let hosts: Vec<String> = COMMON.iter().map(|h| (*h).to_owned()).collect();
    let done = sqlx::query!(
        "INSERT INTO social.link_icons (host, next_check_at) SELECT h, $2 FROM unnest($1::text[]) h
         ON CONFLICT (host) DO NOTHING",
        &hosts,
        now
    )
    .execute(db)
    .await?;
    Ok(done.rows_affected())
}

/// A few due hosts, oldest due first, each leased for [`LEASE`] so nobody else takes it meanwhile.
pub async fn claim_due(db: impl PgExecutor<'_>, now: OffsetDateTime) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar!(
        "UPDATE social.link_icons SET next_check_at = $2
         WHERE host IN (SELECT host FROM social.link_icons WHERE next_check_at <= $1
                        ORDER BY next_check_at LIMIT $3 FOR UPDATE SKIP LOCKED)
         RETURNING host",
        now,
        now + LEASE,
        BATCH
    )
    .fetch_all(db)
    .await
}

/// A fetch's result: the icon, due again in [`REFRESH`]; or nothing, due again in [`RETRY`] with any old icon kept.
pub async fn store(
    db: impl PgExecutor<'_>,
    host: &str,
    icon: Option<(Vec<u8>, Vec<u8>)>,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    match icon {
        Some((i32, i64)) => sqlx::query!(
            "UPDATE social.link_icons SET icon_32 = $2, icon_64 = $3, checked_at = $4, next_check_at = $5 WHERE host = $1",
            host,
            i32,
            i64,
            now,
            now + REFRESH
        )
        .execute(db)
        .await
        .map(drop),
        None => sqlx::query!(
            "UPDATE social.link_icons SET checked_at = $2, next_check_at = $3 WHERE host = $1",
            host,
            now,
            now + RETRY
        )
        .execute(db)
        .await
        .map(drop),
    }
}

/// Hosts no profile links to any more, except the common ones.
pub async fn prune(db: impl PgExecutor<'_>) -> Result<u64, sqlx::Error> {
    let common: Vec<String> = COMMON.iter().map(|h| (*h).to_owned()).collect();
    let done = sqlx::query!(
        r"DELETE FROM social.link_icons i WHERE i.host <> ALL($1::text[]) AND NOT EXISTS (
              SELECT 1 FROM social.profile_looks l, jsonb_array_elements(l.links) e
              WHERE lower(substring(e->>'url' from '^https://([^/:?#]+)')) = i.host)",
        &common
    )
    .execute(db)
    .await?;
    Ok(done.rows_affected())
}

/// Claims and fetches due hosts until none are left. Returns how many were tried.
pub async fn fetch_due(pool: &PgPool, egress: &Egress) -> Result<usize, sqlx::Error> {
    let mut tried = 0;
    loop {
        let hosts = claim_due(pool, OffsetDateTime::now_utc()).await?;
        if hosts.is_empty() {
            return Ok(tried);
        }
        tried += hosts.len();
        let mut fetches = tokio::task::JoinSet::new();
        for host in hosts {
            let egress = egress.clone();
            fetches.spawn(async move {
                let icon = crate::icon_fetch::fetch(&egress, &host).await;
                (host, icon)
            });
        }
        while let Some(done) = fetches.join_next().await {
            // A fetch that panicked leaves its host leased: it's tried again when the lease ends.
            let Ok((host, icon)) = done else { continue };
            store(pool, &host, icon, OffsetDateTime::now_utc()).await?;
        }
    }
}

/// The media role's icon work: seeds the common sites, then fetches due hosts every [`EVERY`] and prunes daily.
pub async fn run_periodically(pool: PgPool, egress: Egress, stop: impl Future<Output = ()>) {
    if let Err(error) = seed(&pool, OffsetDateTime::now_utc()).await {
        tracing::warn!(?error, "link icons: couldn't queue the common sites");
    }
    let mut tick = tokio::time::interval(EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut prune_tick = tokio::time::interval_at(tokio::time::Instant::now() + Duration::from_secs(3600), PRUNE_EVERY);
    prune_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tokio::pin!(stop);
    loop {
        tokio::select! {
            () = &mut stop => return,
            _ = tick.tick() => match fetch_due(&pool, &egress).await {
                Ok(0) => {}
                Ok(n) => tracing::debug!(hosts = n, "link icons: fetched"),
                Err(error) => tracing::error!(?error, "link icons: the fetch failed"),
            },
            _ = prune_tick.tick() => match prune(&pool).await {
                Ok(0) => {}
                Ok(n) => tracing::info!(hosts = n, "link icons: hosts nobody links to dropped"),
                Err(error) => tracing::error!(?error, "link icons: the prune failed"),
            },
        }
    }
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

    #[test]
    fn the_common_sites_are_java_s() {
        let java =
            include_str!("../../../../../backend/src/main/java/pt/vclubroom/social/application/CommonLinkHosts.java");
        let listed: Vec<&str> = java.split('"').skip(1).step_by(2).collect();
        assert_eq!(listed, COMMON);
    }

    #[tokio::test]
    async fn hosts_are_claimed_once_stored_retried_and_pruned() {
        let Some(pool) = platform::testing::database().await else { return };
        let now = time::macros::datetime!(2026-12-08 10:00 UTC);
        assert_eq!(seed(&pool, now).await.unwrap(), COMMON.len() as u64);
        assert_eq!(seed(&pool, now).await.unwrap(), 0);
        sqlx::query("INSERT INTO social.link_icons (host, next_check_at) VALUES ('later.example', $1)")
            .bind(now + time::Duration::hours(1))
            .execute(&pool)
            .await
            .unwrap();
        let mut claimed = Vec::new();
        loop {
            let batch = claim_due(&pool, now).await.unwrap();
            if batch.is_empty() {
                break;
            }
            assert!(batch.len() <= 5);
            claimed.extend(batch);
        }
        assert_eq!(claimed.len(), COMMON.len(), "each due host once, the later one not yet");
        store(&pool, "github.com", Some((b"32".to_vec(), b"64".to_vec())), now).await.unwrap();
        store(&pool, "gitlab.com", None, now).await.unwrap();
        let next = |host: &'static str| {
            let pool = pool.clone();
            async move {
                sqlx::query_scalar::<_, OffsetDateTime>("SELECT next_check_at FROM social.link_icons WHERE host = $1")
                    .bind(host)
                    .fetch_one(&pool)
                    .await
                    .unwrap()
            }
        };
        assert_eq!(next("github.com").await, now + REFRESH);
        assert_eq!(next("gitlab.com").await, now + RETRY);
        assert_eq!(icon(&pool, "gitlab.com", 32).await.unwrap(), Lookup { png: None, checked: true });
        // A failed refresh keeps the icon.
        store(&pool, "github.com", None, now).await.unwrap();
        assert_eq!(icon(&pool, "github.com", 32).await.unwrap().png, Some(b"32".to_vec()));
        // Nobody links to later.example; the common sites stay.
        assert_eq!(prune(&pool).await.unwrap(), 1);
        assert_eq!(icon(&pool, "github.com", 64).await.unwrap().png, Some(b"64".to_vec()));
    }
}
