//! My feed (E30-S02, ported in #1320), as Java's `FeedService`, newest first: posts and events in my clubs that I can
//! read; new clubs; and my friends' activity when they share it (joining a club; posting or creating an event in a
//! public space). Nothing of my own, nothing by people blocked either way, each item once. The design lead's feed pass:
//! nothing by an account that isn't active (disabled, deleted, merged; FF-3), and a new club only while it's active
//! (FF-4). Java's `ActivityRecorder`
//! still writes `social.activities`.

use std::collections::{HashMap, HashSet};

use clubs::Actor;
use identity::UserSummary;
use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

pub const PAGE: usize = 30;
/// Rows read per page before the access filters (some fall out: spaces I can't read).
const READ_AHEAD: i64 = 4;

/// One item; `link`: where it opens in the app; `friend`: shown because a friend did it (Java's `FeedItem`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedItem {
    pub id: Uuid,
    pub kind: String,
    pub actor: Option<UserSummary>,
    pub club_id: Uuid,
    pub club_slug: String,
    pub club_name: String,
    pub target_id: Uuid,
    pub title: Option<String>,
    pub excerpt: Option<String>,
    pub link: String,
    #[serde(with = "platform::instant")]
    pub at: OffsetDateTime,
    pub friend: bool,
}

/// A page, newest first; `next_before`: ask with `before` = it for the next (null: no more).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedPage {
    pub items: Vec<FeedItem>,
    #[serde(with = "platform::instant::option")]
    pub next_before: Option<OffsetDateTime>,
}

struct Row {
    id: Uuid,
    kind: String,
    actor_id: Uuid,
    club_id: Uuid,
    space_id: Option<Uuid>,
    target_id: Uuid,
    title: Option<String>,
    excerpt: Option<String>,
    at: OffsetDateTime,
}

/// My feed from `before` (now when none).
///
/// # Errors
/// The database's.
#[allow(clippy::too_many_lines)] // Java's loop, filters and all, in one place
pub async fn feed(
    conn: &mut PgConnection,
    me: Uuid,
    before: Option<OffsetDateTime>,
    now: OffsetDateTime,
) -> Result<FeedPage, sqlx::Error> {
    let my_clubs: Vec<Uuid> = clubs::club_ids_of(&mut *conn, me).await?.into_iter().collect();
    let sharing = sharing_friends(conn, me).await?;
    let hidden: Vec<Uuid> = identity::blocked_either_way(&mut *conn, me).await?.into_iter().collect();
    let viewer = Actor { user: me, admin: false };
    let anyone = Actor { user: Uuid::nil(), admin: false }; // signed in, member of nothing: what's public
    let mut items: Vec<FeedItem> = Vec::new();
    let mut cursor = before.unwrap_or(now);
    let mut more = true;
    while items.len() < PAGE && more {
        // a few rounds at most: most rows pass
        let rows = sqlx::query_as!(
            Row,
            r#"SELECT a.id, a.kind, a.actor_id, a.club_id, a.space_id, a.target_id, a.excerpt, a.at,
                      coalesce((SELECT e.title FROM calendar.events e WHERE a.kind = 'SCHEDULED_EVENT' AND e.id = a.target_id), a.title) AS title
               FROM social.activities a
               LEFT JOIN social.settings s ON s.user_id = a.actor_id
               WHERE a.at < $1 AND a.actor_id <> $2
                 AND (a.kind <> 'SCHEDULED_EVENT'
                      OR EXISTS (SELECT 1 FROM calendar.events e WHERE e.id = a.target_id AND e.status = 'SCHEDULED'))
                 AND NOT (a.actor_id = ANY($3))
                 AND EXISTS (SELECT 1 FROM identity.users u
                             WHERE u.id = a.actor_id AND u.status = 'ACTIVE' AND u.merged_into IS NULL)
                 AND ((a.kind IN ('POSTED', 'SCHEDULED_EVENT') AND a.club_id = ANY($4))
                      OR (a.kind = 'NEW_CLUB' AND EXISTS (SELECT 1 FROM club.clubs c WHERE c.id = a.club_id AND c.status = 'ACTIVE'))
                      OR (a.actor_id = ANY($5) AND NOT (a.kind = 'JOINED_CLUB'
                          AND (a.private_join OR (a.closed_join AND NOT coalesce(s.share_closed_club_joins, false))))))
               ORDER BY a.at DESC, a.id
               LIMIT $6"#,
            cursor,
            me,
            &hidden,
            &my_clubs,
            &sharing.iter().copied().collect::<Vec<_>>(),
            i64::try_from(PAGE).unwrap_or(30) * READ_AHEAD
        )
        .fetch_all(&mut *conn)
        .await?;
        more = i64::try_from(rows.len()).unwrap_or(0) == i64::try_from(PAGE).unwrap_or(30) * READ_AHEAD;
        if rows.is_empty() {
            break;
        }
        let spaces: Vec<Uuid> = rows.iter().filter_map(|r| r.space_id).collect::<HashSet<_>>().into_iter().collect();
        let readable = clubs::spaces::readable(&mut *conn, &spaces, viewer).await?;
        let open = clubs::spaces::readable(&mut *conn, &spaces, anyone).await?;
        // #1088: a post also needs its channel to be readable (an archived channel of a readable space isn't). The code
        // review on #1320: only a post that's still published shows, under its title and text now, so a deletion, a
        // removal or an edit shows in the feed at once.
        let posts: Vec<Uuid> = rows.iter().filter(|r| r.kind == "POSTED").map(|r| r.target_id).collect();
        let current: HashMap<Uuid, Current> = if posts.is_empty() {
            HashMap::new()
        } else {
            sqlx::query!(
                "SELECT id, channel_id, title, body FROM forum.posts WHERE id = ANY($1) AND status = 'PUBLISHED'",
                &posts
            )
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .map(|p| (p.id, Current { channel: p.channel_id, title: p.title, excerpt: excerpt(&p.body) }))
            .collect()
        };
        let channels: Vec<Uuid> = current.values().map(|c| c.channel).collect::<HashSet<_>>().into_iter().collect();
        let readable_channels: HashSet<Uuid> = clubs::spaces::channels(&mut *conn, &channels, viewer)
            .await?
            .into_values()
            .filter(|c| c.can_read)
            .map(|c| c.channel)
            .collect();
        let open_channels: HashSet<Uuid> = clubs::spaces::channels(&mut *conn, &channels, anyone)
            .await?
            .into_values()
            .filter(|c| c.can_read)
            .map(|c| c.channel)
            .collect();
        let club_ids: Vec<Uuid> = rows.iter().map(|r| r.club_id).collect::<HashSet<_>>().into_iter().collect();
        let club_by_id = clubs::find_many(&mut *conn, &club_ids).await?;
        let actors: Vec<Uuid> = rows.iter().map(|r| r.actor_id).collect::<HashSet<_>>().into_iter().collect();
        let people = identity::summaries(&mut *conn, &actors).await?;
        for row in rows {
            cursor = row.at;
            let mine = my_clubs.contains(&row.club_id);
            let friend = sharing.contains(&row.actor_id);
            let in_space = |set: &HashSet<Uuid>| row.space_id.is_some_and(|s| set.contains(&s));
            let shown = match row.kind.as_str() {
                "NEW_CLUB" => true,
                "JOINED_CLUB" => friend,
                "POSTED" => current.get(&row.target_id).is_some_and(|post| {
                    (mine && in_space(&readable) && readable_channels.contains(&post.channel))
                        || (friend && in_space(&open) && open_channels.contains(&post.channel))
                }),
                _ => (mine && in_space(&readable)) || (friend && in_space(&open)),
            };
            if let Some(club) = club_by_id.get(&row.club_id).filter(|_| shown && items.len() < PAGE) {
                let (title, excerpt) = match current.get(&row.target_id).filter(|_| row.kind == "POSTED") {
                    Some(post) => (post.title.clone(), Some(post.excerpt.clone())),
                    None => (row.title, row.excerpt),
                };
                items.push(FeedItem {
                    link: link(&row.kind, row.target_id, &club.slug),
                    id: row.id,
                    kind: row.kind,
                    actor: people.get(&row.actor_id).cloned(),
                    club_id: club.id,
                    club_slug: club.slug.clone(),
                    club_name: club.name.clone(),
                    target_id: row.target_id,
                    title,
                    excerpt,
                    at: row.at,
                    friend,
                });
            }
        }
    }
    let next_before = if items.len() == PAGE { items.last().map(|i| i.at) } else { None };
    Ok(FeedPage { items, next_before })
}

/// A post as it is now.
struct Current {
    channel: Uuid,
    title: Option<String>,
    excerpt: String,
}

/// The forum's excerpt (`posts::excerpt`, which this crate can't call): up to 140 UTF-16 units, else 137 and "...".
fn excerpt(text: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    if units.len() <= 140 { text.to_owned() } else { format!("{}...", String::from_utf16_lossy(&units[..137])) }
}

/// My friends who share their activity (no row: they do, as decided).
async fn sharing_friends(conn: &mut PgConnection, me: Uuid) -> Result<HashSet<Uuid>, sqlx::Error> {
    let ids = sqlx::query_scalar!(
        r#"SELECT CASE WHEN f.user_a = $1 THEN f.user_b ELSE f.user_a END AS "person!"
           FROM social.friendships f
           WHERE (f.user_a = $1 OR f.user_b = $1)
             AND EXISTS (SELECT 1 FROM identity.users u WHERE u.id = CASE WHEN f.user_a = $1 THEN f.user_b ELSE f.user_a END)
             AND NOT EXISTS (SELECT 1 FROM social.settings s
                             WHERE s.user_id = CASE WHEN f.user_a = $1 THEN f.user_b ELSE f.user_a END AND NOT s.share_activity)"#,
        me
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(ids.into_iter().collect())
}

/// Where an item opens: a post, an event, or a club's public page (a join, a new club).
fn link(kind: &str, target: Uuid, slug: &str) -> String {
    match kind {
        "POSTED" => format!("/posts/{target}"),
        "SCHEDULED_EVENT" => format!("/events/{target}"),
        _ => format!("/clubs/{slug}/about"),
    }
}
