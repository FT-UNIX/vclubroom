//! The activity log behind the feed (#1634, Java's `ActivityRecorder`): a row per join, post, event and new club, from
//! what areas queue ([`platform::activity`]). Who sees a row is decided when the feed is read. A repeat records nothing
//! new (one row per kind and target), so Java's recorder, while it runs, and this one never write it twice.

use std::time::Duration;

use platform::activity::Activity;
use platform::db::PgPool;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// The feed only goes back so far.
pub const KEPT: time::Duration = time::Duration::days(90);
/// How often the old rows go.
pub const PRUNE_EVERY: Duration = Duration::from_hours(24);

/// At most `max` UTF-16 units, as Java's `clip`: the first `max - 1` and an ellipsis when longer.
fn clip(text: Option<String>, max: usize) -> Option<String> {
    let text = text?;
    if domain::text::java_len(&text) <= max {
        return Some(text);
    }
    let mut out = String::new();
    let mut units = 0;
    for c in text.chars() {
        if units + c.len_utf16() > max - 1 {
            break;
        }
        units += c.len_utf16();
        out.push(c);
    }
    out.push('…');
    Some(out)
}

/// Writes one activity; a repeat changes nothing.
///
/// # Errors
/// The database's.
pub async fn record(pool: &PgPool, a: Activity) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "INSERT INTO social.activities (id, kind, actor_id, club_id, space_id, target_id, title, excerpt, at,
                                        private_join, closed_join)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (kind, target_id) DO NOTHING",
        Uuid::new_v4(),
        a.kind,
        a.actor_id,
        a.club_id,
        a.space_id,
        a.target_id,
        clip(a.title, 200),
        clip(a.excerpt, 300),
        a.at,
        a.private_join,
        a.closed_join
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// Deletes what's older than [`KEPT`].
///
/// # Errors
/// The database's.
pub async fn prune(pool: &PgPool, now: OffsetDateTime) -> Result<u64, sqlx::Error> {
    let old =
        sqlx::query!("DELETE FROM social.activities WHERE at < $1", now - KEPT).execute(pool).await?.rows_affected();
    // #1246 (R9V-4), as Java's: rows whose post was deleted or removed, whose event was cancelled or whose join ended
    // go too, so their old title and excerpt aren't kept (the feed already hides them). A membership ends for good:
    // ACTIVE, LEFT and REMOVED are its only states, and a rejoin is a new membership with its own row.
    let gone = sqlx::query!(
        "DELETE FROM social.activities a WHERE
              (a.kind = 'POSTED' AND NOT EXISTS (SELECT 1 FROM forum.posts p WHERE p.id = a.target_id AND p.status = 'PUBLISHED'))
           OR (a.kind = 'SCHEDULED_EVENT'
               AND NOT EXISTS (SELECT 1 FROM calendar.events e WHERE e.id = a.target_id AND e.status = 'SCHEDULED'))
           OR (a.kind = 'JOINED_CLUB'
               AND NOT EXISTS (SELECT 1 FROM membership.memberships m WHERE m.id = a.target_id AND m.status = 'ACTIVE'))"
    )
    .execute(pool)
    .await?
    .rows_affected();
    Ok(old + gone)
}

/// The worker role's: [`prune`] daily until `stop`. Harmless on several instances, and next to Java's own while it runs.
pub async fn prune_periodically(pool: PgPool, stop: impl std::future::Future<Output = ()>) {
    tokio::pin!(stop);
    let mut every = tokio::time::interval(PRUNE_EVERY);
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            () = &mut stop => return,
            _ = every.tick() => match prune(&pool, OffsetDateTime::now_utc()).await {
                Ok(0) => {}
                Ok(n) => tracing::info!(rows = n, "activity: old rows pruned"),
                Err(error) => tracing::warn!(%error, "activity: the prune failed"),
            },
        }
    }
}

// #1482: a post's `POSTED` row follows the post, so nothing it no longer says lives on in anyone's feed (the feed
// also reads the post live, #1320: both agree).

/// The post's row shows its new title and excerpt (up to 200 and 300 UTF-16 units, as Java's `clip`).
///
/// # Errors
/// The database's.
pub async fn post_edited(
    conn: &mut PgConnection,
    post: Uuid,
    title: Option<&str>,
    excerpt: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE social.activities SET title = $2, excerpt = $3 WHERE kind = 'POSTED' AND target_id = $1",
        post,
        clip(title.map(str::to_owned), 200),
        clip(Some(excerpt.to_owned()), 300)
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// A deleted post leaves the feed.
///
/// # Errors
/// The database's.
pub async fn post_deleted(conn: &mut PgConnection, posts: &[Uuid]) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM social.activities WHERE kind = 'POSTED' AND target_id = ANY($1)", posts)
        .execute(conn)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::clip;

    #[test]
    fn clips_as_java_does_without_splitting_a_character() {
        assert_eq!(clip("short", 5), "short");
        assert_eq!(clip("abcdef", 5), "abcd\u{2026}");
        assert_eq!(clip("abc\u{1F600}x", 5), "abc\u{2026}"); // the emoji is two units: it doesn't fit before "…"
    }
}

#[cfg(test)]
mod tests {
    use super::clip;

    #[test]
    fn titles_and_excerpts_are_clipped_as_java_clips_them() {
        assert_eq!(clip(None, 5), None);
        assert_eq!(clip(Some("short".into()), 5).as_deref(), Some("short"));
        assert_eq!(clip(Some("longer".into()), 5).as_deref(), Some("long…"));
    }
}
