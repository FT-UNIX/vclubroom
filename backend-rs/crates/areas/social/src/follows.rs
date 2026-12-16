//! Followers (E32-S07, ported in #1320), as Java's `FollowService`: follow anyone without being friends. A block in
//! either direction prevents following, and blocking ends follows both ways. Who sees someone's lists is theirs to
//! choose (E42-S08); a list and its counts leave out people blocked either way with the viewer, and anyone whose own
//! lists are hidden from the viewer (#1351, PV-1), and a block between viewer and owner only leaves the pair out (PV-2).

use domain::problem::Problem;
use identity::UserSummary;
use serde::Serialize;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Error;

/// A list's page.
pub const PAGE: i64 = 30;
/// Who may see someone's lists: everyone, the people they follow, or nobody else.
pub const VISIBILITIES: [&str; 3] = ["EVERYONE", "FOLLOWED", "ONLY_ME"];

/// Someone's counts, and whether I follow them; when their lists aren't mine to see, the counts are null too, so
/// popularity doesn't leak (Java's `FollowStats`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowStats {
    pub followers: Option<i64>,
    pub following: Option<i64>,
    pub followed_by_me: bool,
    pub lists_visible: bool,
}

/// A page of someone's followers or following, newest follow first (Java's `FollowList`). `total`: the list's size
/// for this viewer.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowList {
    pub items: Vec<Entry>,
    pub next_before: Option<String>,
    pub total: i64,
}

/// One person in a list: `follows_me` ("Follows you"), `followed_by_me` (the button).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub person: UserSummary,
    #[serde(with = "platform::instant")]
    pub since: OffsetDateTime,
    pub follows_me: bool,
    pub followed_by_me: bool,
}

fn user_not_found() -> Error {
    Error::refused(Problem::new(404, "USER_NOT_FOUND", "We couldn't find that person."))
}

/// As Java stores an instant: whole microseconds.
fn micros(t: OffsetDateTime) -> OffsetDateTime {
    t.replace_nanosecond(t.nanosecond() / 1000 * 1000).unwrap_or(t)
}

/// I follow `them`; idempotent.
///
/// # Errors
/// 400 `CANNOT_FOLLOW_YOURSELF`; 404 `USER_NOT_FOUND` for someone missing or across a block; the database's.
pub async fn follow(conn: &mut PgConnection, me: Uuid, them: Uuid, now: OffsetDateTime) -> Result<FollowStats, Error> {
    if me == them {
        return Err(Error::refused(Problem::new(400, "CANNOT_FOLLOW_YOURSELF", "You can't follow yourself.")));
    }
    let reachable = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM identity.users WHERE id = $2)
              AND NOT EXISTS (SELECT 1 FROM identity.blocks WHERE (blocker_id = $1 AND blocked_id = $2)
                                                               OR (blocker_id = $2 AND blocked_id = $1)) AS "ok!""#,
        me,
        them
    )
    .fetch_one(&mut *conn)
    .await?;
    if !reachable {
        return Err(user_not_found());
    }
    sqlx::query!(
        "INSERT INTO social.follows (follower_id, followee_id, created_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        me,
        them,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    Ok(stats(conn, me, them).await?)
}

/// I stop following `them`; idempotent.
///
/// # Errors
/// The database's.
pub async fn unfollow(conn: &mut PgConnection, me: Uuid, them: Uuid) -> Result<FollowStats, sqlx::Error> {
    sqlx::query!("DELETE FROM social.follows WHERE follower_id = $1 AND followee_id = $2", me, them)
        .execute(&mut *conn)
        .await?;
    stats(conn, me, them).await
}

/// `them`'s counts for `me`: the lists' totals (#1351, PV-1), null when their lists aren't mine to see.
///
/// # Errors
/// The database's.
pub async fn stats(conn: &mut PgConnection, me: Uuid, them: Uuid) -> Result<FollowStats, sqlx::Error> {
    let visible = can_see_lists(conn, me, them).await?;
    let hidden: Vec<Uuid> = identity::blocked_either_way(&mut *conn, me).await?.into_iter().collect();
    let r = sqlx::query!(
        r#"SELECT (SELECT count(*) FROM social.follows f WHERE f.followee_id = $2 AND NOT f.follower_id = ANY($3)
                     AND (f.follower_id = $1
                          OR coalesce((SELECT fp.list_visibility FROM social.follow_privacy fp WHERE fp.user_id = f.follower_id), 'EVERYONE') = 'EVERYONE'
                          OR (coalesce((SELECT fp.list_visibility FROM social.follow_privacy fp WHERE fp.user_id = f.follower_id), 'EVERYONE') = 'FOLLOWED'
                              AND EXISTS (SELECT 1 FROM social.follows fv WHERE fv.follower_id = f.follower_id AND fv.followee_id = $1))))
                  AS "followers!",
                  (SELECT count(*) FROM social.follows f WHERE f.follower_id = $2 AND NOT f.followee_id = ANY($3)
                     AND (f.followee_id = $1
                          OR coalesce((SELECT fp.list_visibility FROM social.follow_privacy fp WHERE fp.user_id = f.followee_id), 'EVERYONE') = 'EVERYONE'
                          OR (coalesce((SELECT fp.list_visibility FROM social.follow_privacy fp WHERE fp.user_id = f.followee_id), 'EVERYONE') = 'FOLLOWED'
                              AND EXISTS (SELECT 1 FROM social.follows fv WHERE fv.follower_id = f.followee_id AND fv.followee_id = $1))))
                  AS "following!",
                  EXISTS (SELECT 1 FROM social.follows WHERE follower_id = $1 AND followee_id = $2) AS "mine!""#,
        me,
        them,
        &hidden
    )
    .fetch_one(&mut *conn)
    .await?;
    Ok(FollowStats {
        followers: visible.then_some(r.followers),
        following: visible.then_some(r.following),
        followed_by_me: r.mine,
        lists_visible: visible,
    })
}

/// A cursor this list gave out (`instant|person`); anything else starts from the top.
fn parse(cursor: Option<&str>) -> Option<(OffsetDateTime, Uuid)> {
    let cursor = cursor.filter(|c| !c.trim().is_empty())?;
    let (at, person) = cursor.split_once('|')?;
    let at = OffsetDateTime::parse(at, &time::format_description::well_known::Rfc3339).ok()?;
    Some((at, Uuid::parse_str(person).ok()?))
}

/// Where a page ends, as Java writes an `Instant` (`2026-12-14T10:00:00.123456Z`) and the person.
fn cursor(since: OffsetDateTime, person: Uuid) -> String {
    format!("{}|{person}", platform::instant::format(since))
}

/// Someone's followers (`followers`) or who they follow, newest first, 30 at a time from `before`, filtered by name
/// or handle (`q`).
///
/// # Errors
/// 404 `USER_NOT_FOUND`, 403 `FOLLOW_LISTS_PRIVATE`; the database's.
pub async fn list(
    conn: &mut PgConnection,
    viewer: Uuid,
    owner: Uuid,
    followers: bool,
    before: Option<&str>,
    query: Option<&str>,
) -> Result<FollowList, Error> {
    let found = sqlx::query_scalar!(r#"SELECT EXISTS (SELECT 1 FROM identity.users WHERE id = $1) AS "found!""#, owner)
        .fetch_one(&mut *conn)
        .await?;
    if !found {
        return Err(user_not_found());
    }
    if !can_see_lists(conn, viewer, owner).await? {
        return Err(Error::refused(Problem::new(
            403,
            "FOLLOW_LISTS_PRIVATE",
            "This person keeps these lists private.",
        )));
    }
    let hidden: Vec<Uuid> = identity::blocked_either_way(&mut *conn, viewer).await?.into_iter().collect();
    let q = domain::text::java_strip(query.unwrap_or("")).to_lowercase();
    let pattern = format!("%{}%", q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
    let after = parse(before);
    // One query for both lists: `person` is the one in the list, `side` the owner's column.
    let rows = sqlx::query!(
        r#"WITH listed AS (
             SELECT CASE WHEN $2 THEN f.follower_id ELSE f.followee_id END AS person, f.created_at
             FROM social.follows f
             WHERE CASE WHEN $2 THEN f.followee_id ELSE f.follower_id END = $1
           ), shown AS (
             SELECT l.person, l.created_at FROM listed l
             WHERE NOT l.person = ANY($3)
               AND ($4 = '' OR EXISTS (SELECT 1 FROM identity.users u WHERE u.id = l.person
                                         AND (lower(u.handle) LIKE $5 ESCAPE '\' OR lower(u.display_name) LIKE $5 ESCAPE '\')))
               AND (l.person = $6
                    OR coalesce((SELECT fp.list_visibility FROM social.follow_privacy fp WHERE fp.user_id = l.person), 'EVERYONE') = 'EVERYONE'
                    OR (coalesce((SELECT fp.list_visibility FROM social.follow_privacy fp WHERE fp.user_id = l.person), 'EVERYONE') = 'FOLLOWED'
                        AND EXISTS (SELECT 1 FROM social.follows fv WHERE fv.follower_id = l.person AND fv.followee_id = $6)))
           )
           SELECT person AS "person!", created_at AS "created_at!", (SELECT count(*) FROM shown) AS "total!"
           FROM shown
           WHERE $7::timestamptz IS NULL OR (created_at, person) < ($7::timestamptz, $8::uuid)
           ORDER BY created_at DESC, person DESC
           LIMIT $9"#,
        owner,
        followers,
        &hidden,
        q,
        pattern,
        viewer,
        after.map(|a| a.0),
        after.map(|a| a.1),
        PAGE + 1
    )
    .fetch_all(&mut *conn)
    .await?;
    let total = match rows.first() {
        Some(r) => r.total,
        None => count(conn, viewer, owner, followers, &hidden, &q, &pattern).await?,
    };
    let more = i64::try_from(rows.len()).unwrap_or(i64::MAX) > PAGE;
    let page: Vec<_> = rows.into_iter().take(usize::try_from(PAGE).unwrap_or(30)).collect();
    let ids: Vec<Uuid> = page.iter().map(|r| r.person).collect();
    let people = identity::summaries(&mut *conn, &ids).await?;
    let follow_me: Vec<Uuid> = sqlx::query_scalar!(
        "SELECT follower_id FROM social.follows WHERE followee_id = $1 AND follower_id = ANY($2)",
        viewer,
        &ids
    )
    .fetch_all(&mut *conn)
    .await?;
    let i_follow: Vec<Uuid> = sqlx::query_scalar!(
        "SELECT followee_id FROM social.follows WHERE follower_id = $1 AND followee_id = ANY($2)",
        viewer,
        &ids
    )
    .fetch_all(&mut *conn)
    .await?;
    let next_before = if more { page.last().map(|r| cursor(r.created_at, r.person)) } else { None };
    let items = page
        .into_iter()
        .filter_map(|r| {
            people.get(&r.person).map(|p| Entry {
                person: p.clone(),
                since: r.created_at,
                follows_me: follow_me.contains(&r.person),
                followed_by_me: i_follow.contains(&r.person),
            })
        })
        .collect();
    Ok(FollowList { items, next_before, total })
}

/// A list's total when the page is empty (a cursor past its end).
async fn count(
    conn: &mut PgConnection,
    viewer: Uuid,
    owner: Uuid,
    followers: bool,
    hidden: &[Uuid],
    q: &str,
    pattern: &str,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM social.follows f
           WHERE CASE WHEN $2 THEN f.followee_id ELSE f.follower_id END = $1
             AND NOT (CASE WHEN $2 THEN f.follower_id ELSE f.followee_id END) = ANY($3)
             AND ($4 = '' OR EXISTS (SELECT 1 FROM identity.users u WHERE u.id = CASE WHEN $2 THEN f.follower_id ELSE f.followee_id END
                                       AND (lower(u.handle) LIKE $5 ESCAPE '\' OR lower(u.display_name) LIKE $5 ESCAPE '\')))
             AND ((CASE WHEN $2 THEN f.follower_id ELSE f.followee_id END) = $6
                  OR coalesce((SELECT fp.list_visibility FROM social.follow_privacy fp
                               WHERE fp.user_id = CASE WHEN $2 THEN f.follower_id ELSE f.followee_id END), 'EVERYONE') = 'EVERYONE'
                  OR (coalesce((SELECT fp.list_visibility FROM social.follow_privacy fp
                                WHERE fp.user_id = CASE WHEN $2 THEN f.follower_id ELSE f.followee_id END), 'EVERYONE') = 'FOLLOWED'
                      AND EXISTS (SELECT 1 FROM social.follows fv
                                  WHERE fv.follower_id = CASE WHEN $2 THEN f.follower_id ELSE f.followee_id END AND fv.followee_id = $6)))"#,
        owner,
        followers,
        hidden,
        q,
        pattern,
        viewer
    )
    .fetch_one(&mut *conn)
    .await
}

/// "Remove follower": they stop following me, without a block and without being told.
///
/// # Errors
/// The database's.
pub async fn remove_follower(conn: &mut PgConnection, me: Uuid, follower: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM social.follows WHERE follower_id = $1 AND followee_id = $2", follower, me)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Who can see `owner`'s lists and counts: `EVERYONE` until they choose.
///
/// # Errors
/// The database's.
pub async fn visibility(conn: &mut PgConnection, owner: Uuid) -> Result<String, sqlx::Error> {
    Ok(sqlx::query_scalar!("SELECT list_visibility FROM social.follow_privacy WHERE user_id = $1", owner)
        .fetch_optional(&mut *conn)
        .await?
        .unwrap_or_else(|| "EVERYONE".to_owned()))
}

/// # Errors
/// 400 `FOLLOW_VISIBILITY_INVALID`; the database's.
pub async fn choose_visibility(conn: &mut PgConnection, me: Uuid, wanted: Option<&str>) -> Result<String, Error> {
    let Some(v) = wanted.filter(|v| VISIBILITIES.contains(v)) else {
        return Err(Error::refused(Problem::new(
            400,
            "FOLLOW_VISIBILITY_INVALID",
            "Choose who can see who you follow: EVERYONE, FOLLOWED or ONLY_ME.",
        )));
    };
    sqlx::query!(
        "INSERT INTO social.follow_privacy (user_id, list_visibility) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET list_visibility = excluded.list_visibility",
        me,
        v
    )
    .execute(&mut *conn)
    .await?;
    Ok(v.to_owned())
}

/// Me always; others as the owner chose: everyone, the people the owner follows, or nobody. Admins are no exception.
async fn can_see_lists(conn: &mut PgConnection, viewer: Uuid, owner: Uuid) -> Result<bool, sqlx::Error> {
    if viewer == owner {
        return Ok(true);
    }
    Ok(match visibility(conn, owner).await?.as_str() {
        "FOLLOWED" => {
            sqlx::query_scalar!(
                r#"SELECT EXISTS (SELECT 1 FROM social.follows WHERE follower_id = $1 AND followee_id = $2) AS "f!""#,
                owner,
                viewer
            )
            .fetch_one(&mut *conn)
            .await?
        }
        "ONLY_ME" => false,
        _ => true,
    })
}

/// Blocking ends follows both ways, silently.
///
/// # Errors
/// The database's.
pub async fn separate(conn: &mut PgConnection, a: Uuid, b: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "DELETE FROM social.follows WHERE (follower_id = $1 AND followee_id = $2) OR (follower_id = $2 AND followee_id = $1)",
        a,
        b
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursors_go_round_and_bad_ones_start_over() {
        let person = Uuid::now_v7();
        let at = time::macros::datetime!(2026-12-14 10:00:00.123456 UTC);
        assert_eq!(parse(Some(&cursor(at, person))), Some((at, person)));
        assert_eq!(parse(Some("2026-12-14T10:00:00Z|nope")), None);
        assert_eq!(parse(Some("  ")), None);
        assert_eq!(parse(None), None);
    }
}
