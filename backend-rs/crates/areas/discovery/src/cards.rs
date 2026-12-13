//! The club cards (`discovery.club_cards`), kept up to date from the clubs' events as Java's `ClubCardProjector` did.
//!
//! Every function is idempotent and safe out of order, so Java's projector and this one can both run during the
//! release both backends do: a profile only replaces an older one, member counts are recounted (never incremented),
//! and the last activity only moves forward.

use platform::db::PgPool;
use platform::storage::PublicFiles;
use serde::Deserialize;
use time::OffsetDateTime;
use uuid::Uuid;

/// `club.profile_updated`: Java's `ClubProfileUpdated`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileUpdated {
    pub club_id: Uuid,
    pub slug: String,
    pub name: String,
    pub tagline: Option<String>,
    pub description: Option<String>,
    pub category: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub avatar_media_id: Option<Uuid>,
    pub banner_media_id: Option<Uuid>,
    pub join_policy: String,
    pub status: String,
    pub current_era: i32,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

/// `club.approved`: what the card needs of Java's `ClubApproved`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Approved {
    pub club_id: Uuid,
    pub slug: String,
    pub name: String,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

/// `membership.member_joined` and `membership.member_left`: the club whose members changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MembersChanged {
    pub club_id: Uuid,
}

/// `forum.post_published`: what the card needs of Java's `PostPublished`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostPublished {
    pub club_id: Uuid,
    #[serde(with = "platform::instant")]
    pub occurred_at: OffsetDateTime,
}

/// A club's public profile changed. Pending and rejected clubs get no card (BR-03). Avatar and banner are stored as
/// their paths ("/media-public/…"), so the directory never asks media and a card outlives the site's address.
pub async fn profile_updated(pool: &PgPool, files: &PublicFiles, p: ProfileUpdated) -> Result<(), sqlx::Error> {
    if p.status != "ACTIVE" && p.status != "ARCHIVED" {
        return Ok(());
    }
    let search_document = [
        p.name.as_str(),
        p.tagline.as_deref().unwrap_or(""),
        &p.tags.join(" "),
        p.description.as_deref().unwrap_or(""),
    ]
    .join(" ");
    let ids: Vec<Uuid> = [p.avatar_media_id, p.banner_media_id].into_iter().flatten().collect();
    let media = media::public_views(pool, files, &ids).await?;
    let path = |id: Option<Uuid>| id.and_then(|id| media.get(&id)).map(|v| host_free(&v.url));
    sqlx::query!(
        "INSERT INTO discovery.club_cards (club_id, slug, name, tagline, description, category, tags, avatar_url,
                banner_url, status, join_policy, current_era, search_document, member_count, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 0, $14)
         ON CONFLICT (club_id) DO UPDATE SET
                slug = excluded.slug, name = excluded.name, tagline = excluded.tagline,
                description = excluded.description, category = excluded.category, tags = excluded.tags,
                avatar_url = excluded.avatar_url, banner_url = excluded.banner_url, status = excluded.status,
                join_policy = excluded.join_policy, current_era = excluded.current_era,
                search_document = excluded.search_document, updated_at = excluded.updated_at
         WHERE discovery.club_cards.updated_at <= excluded.updated_at",
        p.club_id,
        p.slug,
        p.name,
        p.tagline,
        p.description,
        p.category,
        &p.tags,
        path(p.avatar_media_id),
        path(p.banner_media_id),
        p.status,
        p.join_policy,
        p.current_era,
        search_document,
        p.occurred_at
    )
    .execute(pool)
    .await?;
    // Events may come out of order: recount here too, in case a join came before the card existed.
    recount(pool, p.club_id).await
}

/// A club was approved: its founding date, on a placeholder card if its profile hasn't come yet (`-infinity`, so the
/// profile always wins).
pub async fn approved(pool: &PgPool, a: Approved) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "INSERT INTO discovery.club_cards (club_id, slug, name, status, member_count, founded_at, updated_at)
         VALUES ($1, $2, $3, 'ACTIVE', 0, $4, '-infinity')
         ON CONFLICT (club_id) DO UPDATE SET founded_at = coalesce(discovery.club_cards.founded_at, excluded.founded_at)",
        a.club_id,
        a.slug,
        a.name,
        a.occurred_at
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// Someone joined or left: the card's member count, recounted from the memberships.
pub async fn recount(pool: &PgPool, club: Uuid) -> Result<(), sqlx::Error> {
    let members = i32::try_from(clubs::active_member_ids(pool, club).await?.len()).unwrap_or(i32::MAX);
    sqlx::query!("UPDATE discovery.club_cards SET member_count = $2 WHERE club_id = $1", club, members)
        .execute(pool)
        .await?;
    Ok(())
}

/// A post was published: the "most active" order of the directory and the landing page.
pub async fn post_published(pool: &PgPool, p: PostPublished) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE discovery.club_cards SET last_activity_at = greatest(coalesce(last_activity_at, $2), $2)
         WHERE club_id = $1",
        p.club_id,
        p.occurred_at
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// #1180 (QS-1, R4E-22): what counts as a club being active: forum posts, chat messages people wrote, events planned,
/// answers to events, and goal check-ins and ticks. Each card's last activity rises to the latest of them since
/// `since` (never falls: a deleted message doesn't make a club look older). Returns how many cards moved.
pub async fn refresh_activity(pool: &PgPool, since: OffsetDateTime) -> Result<u64, sqlx::Error> {
    let moved = sqlx::query!(
        r#"WITH latest AS (
               SELECT club_id, created_at AS at FROM forum.posts WHERE created_at > $1 AND status = 'PUBLISHED'
               UNION ALL
               SELECT club_id, created_at FROM chat.messages WHERE created_at > $1 AND system_kind IS NULL
               UNION ALL
               SELECT club_id, created_at FROM calendar.events WHERE created_at > $1
               UNION ALL
               SELECT e.club_id, r.updated_at FROM calendar.rsvps r JOIN calendar.events e ON e.id = r.event_id
                WHERE r.updated_at > $1
               UNION ALL
               SELECT g.club_id, c.at FROM goals.checkins c JOIN goals.goals g ON g.id = c.goal_id WHERE c.at > $1
               UNION ALL
               SELECT g.club_id, m.at FROM goals.milestone_marks m JOIN goals.items i ON i.id = m.item_id
                 JOIN goals.goals g ON g.id = i.goal_id WHERE m.at > $1
           ), per_club AS (SELECT club_id, max(at) AS at FROM latest GROUP BY club_id)
           UPDATE discovery.club_cards c SET last_activity_at = p.at
           FROM per_club p
           WHERE c.club_id = p.club_id AND (c.last_activity_at IS NULL OR c.last_activity_at < p.at)"#,
        since
    )
    .execute(pool)
    .await?
    .rows_affected();
    Ok(moved)
}

/// How often the activity is brought up to date, and how far back each pass looks (overlapping, so nothing is missed
/// between passes or while the worker restarts briefly).
pub const ACTIVITY_EVERY: std::time::Duration = std::time::Duration::from_secs(60);
const ACTIVITY_LOOKBACK: time::Duration = time::Duration::minutes(15);

/// Runs [`refresh_activity`] every minute until `stop`.
pub async fn refresh_activity_periodically(pool: PgPool, stop: impl std::future::Future<Output = ()>) {
    tokio::pin!(stop);
    let mut every = tokio::time::interval(ACTIVITY_EVERY);
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            () = &mut stop => return,
            _ = every.tick() => {
                if let Err(error) = refresh_activity(&pool, OffsetDateTime::now_utc() - ACTIVITY_LOOKBACK).await {
                    tracing::warn!(%error, "couldn't bring the clubs' last activity up to date");
                }
            }
        }
    }
}

/// A URL without its scheme and host (Java's `hostFree`): the path and query, or the text as it was if it has no host.
#[must_use]
pub fn host_free(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else { return url.to_owned() };
    if scheme.is_empty() || !scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)) {
        return url.to_owned();
    }
    let rest = rest.split_once('#').map_or(rest, |(before, _)| before);
    rest.find(['/', '?']).map_or_else(String::new, |i| rest[i..].to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_lose_their_scheme_and_host() {
        assert_eq!(host_free("https://club.example/media-public/a/b.png"), "/media-public/a/b.png");
        assert_eq!(host_free("http://127.0.0.1:18080/media-public/x.png?v=2"), "/media-public/x.png?v=2");
        assert_eq!(host_free("https://cdn.example/base/media-public/x.png#top"), "/base/media-public/x.png");
        assert_eq!(host_free("/media-public/x.png"), "/media-public/x.png");
        assert_eq!(host_free("https://club.example"), "");
    }

    #[test]
    fn a_profile_reads_java_s_record() {
        let json = serde_json::json!({
            "clubId": "0190f0e4-0000-7000-8000-000000000001", "slug": "chess", "name": "Chess", "tagline": null,
            "description": "d", "category": "Games", "tags": ["a"], "avatarMediaId": null, "bannerMediaId": null,
            "joinPolicy": "OPEN", "status": "ACTIVE", "currentEra": 1, "occurredAt": "2026-12-08T10:00:00.123456Z"
        });
        let p: ProfileUpdated = serde_json::from_value(json).unwrap();
        assert_eq!((p.slug.as_str(), p.tags.len(), p.current_era), ("chess", 1, 1));
    }
}
