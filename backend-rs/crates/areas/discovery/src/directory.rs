//! The public directory, landing page and club profiles (Java's `DirectoryQueryService`): reads of the club cards
//! only, so they're the same for everyone and nginx can keep them a few seconds.

use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// The club categories (R-20): Java's `app.clubs.categories`, in its order. A test keeps this list and
/// application.yml's the same, while clubs are still created in Java.
pub const CATEGORIES: [&str; 9] = ["Tech", "Games", "Arts", "Music", "Sports", "Culture", "Social", "Science", "Other"];

const LANDING_LIST_SIZE: i64 = 6;
const MAX_PAGE_SIZE: i64 = 50;
/// page × size stays far from overflow.
const MAX_PAGE: i64 = 10_000;

/// One club in the directory or on the landing page: anonymous-safe fields only (Java's `ClubCardResponse`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub club_id: Uuid,
    pub slug: String,
    pub name: String,
    pub tagline: Option<String>,
    pub category: Option<String>,
    pub avatar_url: Option<String>,
    pub status: String,
    pub join_policy: Option<String>,
    pub member_count: i32,
    #[serde(with = "platform::instant::option")]
    pub last_activity_at: Option<OffsetDateTime>,
    #[serde(with = "platform::instant::option")]
    pub founded_at: Option<OffsetDateTime>,
}

/// The public club profile (R-24, Java's `ClubProfileResponse`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub club_id: Uuid,
    pub slug: String,
    pub name: String,
    pub tagline: Option<String>,
    pub description: Option<String>,
    pub category: Option<String>,
    pub tags: Vec<String>,
    pub avatar_url: Option<String>,
    pub banner_url: Option<String>,
    pub status: String,
    pub join_policy: Option<String>,
    pub current_era: i32,
    pub member_count: i32,
    #[serde(with = "platform::instant::option")]
    pub founded_at: Option<OffsetDateTime>,
    #[serde(with = "platform::instant::option")]
    pub last_activity_at: Option<OffsetDateTime>,
}

/// An offset page (Java's `PageResponse`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    pub page: i64,
    pub size: i64,
    pub total_elements: i64,
}

/// Everything the landing page shows, in one answer (Java's `LandingResponse`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Landing {
    pub stats: Stats,
    pub most_active: Vec<Card>,
    pub newest: Vec<Card>,
    pub categories: Vec<CategoryCount>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub active_clubs: i64,
    pub archived_clubs: i64,
    pub memberships: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryCount {
    pub name: String,
    pub count: i64,
}

/// The directory's status filter (R-21): active clubs by default, archived ones only on request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Status {
    #[default]
    Active,
    Archived,
    All,
}

impl Status {
    /// Java's enum names, exactly (Spring's conversion trims but is case-sensitive).
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        match text.trim() {
            "ACTIVE" => Some(Self::Active),
            "ARCHIVED" => Some(Self::Archived),
            "ALL" => Some(Self::All),
            _ => None,
        }
    }

    fn statuses(self) -> Vec<String> {
        match self {
            Self::Active => vec!["ACTIVE".to_owned()],
            Self::Archived => vec!["ARCHIVED".to_owned()],
            Self::All => vec!["ACTIVE".to_owned(), "ARCHIVED".to_owned()],
        }
    }
}

/// The directory's order: `active` (and anything unknown), `new`, `members` or `name`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Sort {
    #[default]
    Active,
    New,
    Members,
    Name,
}

impl Sort {
    #[must_use]
    pub fn parse(text: &str) -> Self {
        match text {
            "new" => Self::New,
            "members" => Self::Members,
            "name" => Self::Name,
            _ => Self::Active,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::New => "new",
            Self::Members => "members",
            Self::Name => "name",
        }
    }
}

/// A directory search. Blank filters are no filters.
#[derive(Debug, Clone, Default)]
pub struct Query {
    pub q: Option<String>,
    pub category: Option<String>,
    pub tag: Option<String>,
    pub status: Status,
    pub sort: Sort,
    pub page: i64,
    pub size: i64,
}

fn blank_to_none(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

pub async fn search(conn: &mut PgConnection, query: Query) -> Result<Page<Card>, sqlx::Error> {
    let size = query.size.clamp(1, MAX_PAGE_SIZE);
    let page = query.page.clamp(0, MAX_PAGE);
    let (q, category, tag) = (blank_to_none(query.q), blank_to_none(query.category), blank_to_none(query.tag));
    let statuses = query.status.statuses();
    // The filters absent are no-ops; the order's other branches are NULL for every row, so they add nothing.
    let items = sqlx::query_as!(
        Card,
        r#"SELECT club_id, slug, name, tagline, category, avatar_url, status, join_policy, member_count,
                  last_activity_at, founded_at
           FROM discovery.club_cards
           WHERE status = ANY($1)
             AND ($2::text IS NULL OR search @@ plainto_tsquery('simple', $2) OR name ILIKE '%' || $2 || '%')
             AND ($3::text IS NULL OR category = $3)
             AND ($4::text IS NULL OR tags @> array[$4::text])
           ORDER BY CASE WHEN $5 = 'active' THEN last_activity_at END DESC NULLS LAST,
                    CASE WHEN $5 = 'active' THEN member_count END DESC,
                    CASE WHEN $5 = 'new' THEN founded_at END DESC NULLS LAST,
                    CASE WHEN $5 = 'members' THEN member_count END DESC,
                    CASE WHEN $5 IN ('members', 'name') THEN name END
           LIMIT $6 OFFSET $7"#,
        &statuses,
        q,
        category,
        tag,
        query.sort.as_str(),
        size,
        page * size
    )
    .fetch_all(&mut *conn)
    .await?;
    let total = sqlx::query_scalar!(
        r#"SELECT count(*) AS "count!" FROM discovery.club_cards
           WHERE status = ANY($1)
             AND ($2::text IS NULL OR search @@ plainto_tsquery('simple', $2) OR name ILIKE '%' || $2 || '%')
             AND ($3::text IS NULL OR category = $3)
             AND ($4::text IS NULL OR tags @> array[$4::text])"#,
        &statuses,
        q,
        category,
        tag
    )
    .fetch_one(&mut *conn)
    .await?;
    Ok(Page { items, page, size, total_elements: total })
}

pub async fn landing(conn: &mut PgConnection) -> Result<Landing, sqlx::Error> {
    let stats = sqlx::query_as!(
        Stats,
        r#"SELECT count(*) FILTER (WHERE status = 'ACTIVE') AS "active_clubs!",
                  count(*) FILTER (WHERE status = 'ARCHIVED') AS "archived_clubs!",
                  coalesce(sum(member_count) FILTER (WHERE status = 'ACTIVE'), 0)::bigint AS "memberships!"
           FROM discovery.club_cards"#
    )
    .fetch_one(&mut *conn)
    .await?;
    let per_category = sqlx::query!(
        r#"SELECT category AS "category!", count(*) AS "clubs!" FROM discovery.club_cards
           WHERE status = 'ACTIVE' AND category IS NOT NULL GROUP BY category"#
    )
    .fetch_all(&mut *conn)
    .await?;
    let first_active = |sort| Query { sort, size: LANDING_LIST_SIZE, ..Query::default() };
    let most_active = search(conn, first_active(Sort::Active)).await?.items;
    let newest = search(conn, first_active(Sort::New)).await?.items;
    // The configured order, zeros included.
    let categories = CATEGORIES
        .iter()
        .map(|&name| CategoryCount {
            name: name.to_owned(),
            count: per_category.iter().find(|c| c.category == name).map_or(0, |c| c.clubs),
        })
        .collect();
    Ok(Landing { stats, most_active, newest, categories })
}

/// A club's public profile by its address. Pending and rejected clubs have no card, so they're simply not found
/// (BR-03); an old address (E04-S05) finds the club, whose card answers with its slug now.
pub async fn profile(conn: &mut PgConnection, slug: &str) -> Result<Option<Profile>, sqlx::Error> {
    let by_slug = sqlx::query_scalar!("SELECT club_id FROM discovery.club_cards WHERE slug = $1 LIMIT 1", slug)
        .fetch_optional(&mut *conn)
        .await?;
    let club = match by_slug {
        Some(club) => club,
        None => match clubs::id_by_slug(&mut *conn, slug).await? {
            Some(club) => club,
            None => return Ok(None),
        },
    };
    sqlx::query_as!(
        Profile,
        "SELECT club_id, slug, name, tagline, description, category, tags, avatar_url, banner_url, status,
                join_policy, current_era, member_count, founded_at, last_activity_at
         FROM discovery.club_cards WHERE club_id = $1",
        club
    )
    .fetch_optional(conn)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_categories_are_java_s() {
        let yml = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../../backend/src/main/resources/application.yml"
        ))
        .expect("application.yml");
        let line = yml.lines().find(|l| l.trim_start().starts_with("categories:")).expect("app.clubs.categories");
        let list = line.split_once('[').and_then(|(_, r)| r.split_once(']')).map(|(l, _)| l).expect("a list");
        let java: Vec<&str> = list.split(',').map(str::trim).collect();
        assert_eq!(java, CATEGORIES);
    }

    #[test]
    fn statuses_are_java_s_names_and_sorts_fall_back_to_active() {
        assert_eq!(Status::parse(" ALL "), Some(Status::All));
        assert_eq!(Status::parse("active"), None);
        assert_eq!(Sort::parse("members"), Sort::Members);
        assert_eq!(Sort::parse("popular"), Sort::Active);
    }
}
