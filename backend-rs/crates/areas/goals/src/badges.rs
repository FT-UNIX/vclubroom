//! Badges on profiles (Java's `GoalBadges`, E36-S03), per club. "Show my badges on my profile" is on unless the
//! person turned it off; they always see their own.
//!
//! A badge names its club and goal only to a viewer who may know the club (#1092, PS-1), exactly the rule of a
//! profile's club list (Java's `ProfileService`): an active club the viewer is in too, or one the person owns. Others
//! see "A club badge": no club, no goal title. When hidden clubs come (hidden-clubs.md), both rules change together.
//! A goal's title is for its club's members (goals are members-only), so a club named only because the person owns it
//! shows its badges without the goal (#1246 R9V-5).

use sqlx::PgConnection;
use uuid::Uuid;

use crate::http::{Badge, Badges};

pub async fn of(conn: &mut PgConnection, viewer: Uuid, person: Uuid) -> Result<Badges, sqlx::Error> {
    let me = viewer == person;
    let shown = sqlx::query_scalar!("SELECT shown FROM goals.badge_settings WHERE user_id = $1", person)
        .fetch_optional(&mut *conn)
        .await?
        .unwrap_or(true);
    if !shown && !me {
        return Ok(Badges { shown: None, badges: Vec::new() });
    }
    let rows = sqlx::query!(
        r#"SELECT b.club_id, b.kind, b.earned_at, g.title AS "goal_title?", g.cadence
           FROM goals.badges b LEFT JOIN goals.goals g ON g.id = b.goal_id
           WHERE b.user_id = $1 ORDER BY b.earned_at"#,
        person
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut club_ids: Vec<Uuid> = rows.iter().map(|r| r.club_id).collect();
    club_ids.sort_unstable();
    club_ids.dedup();
    let clubs = clubs::find_many(&mut *conn, &club_ids).await?;
    // Clubs named to this viewer, and whether they're in them (who may read its goals).
    let known: std::collections::HashMap<Uuid, bool> = if me {
        club_ids.iter().map(|id| (*id, true)).collect()
    } else {
        sqlx::query!(
            r#"SELECT c.id AS "id!", EXISTS (SELECT 1 FROM membership.memberships m
                            WHERE m.club_id = c.id AND m.user_id = $2 AND m.status = 'ACTIVE') AS "member!"
               FROM club.clubs c WHERE c.id = ANY($1) AND c.status = 'ACTIVE' AND (
                 EXISTS (SELECT 1 FROM membership.memberships m
                            WHERE m.club_id = c.id AND m.user_id = $2 AND m.status = 'ACTIVE')
                 OR EXISTS (SELECT 1 FROM membership.memberships m
                            JOIN membership.membership_roles mr ON mr.membership_id = m.id
                            JOIN membership.club_roles r ON r.id = mr.role_id
                            WHERE m.club_id = c.id AND m.user_id = $3 AND m.status = 'ACTIVE' AND r.system_role = 'OWNER'))"#,
            &club_ids,
            viewer,
            person
        )
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|r| (r.id, r.member))
        .collect()
    };
    let badges = rows
        .into_iter()
        .filter_map(|r| {
            let club = clubs.get(&r.club_id)?;
            let member = known.get(&club.id).copied();
            let named = member.is_some();
            Some(Badge {
                kind: r.kind,
                club_id: named.then_some(club.id),
                club_slug: named.then(|| club.slug.clone()),
                club_name: named.then(|| club.name.clone()),
                earned_at: r.earned_at,
                goal_title: if member == Some(true) { r.goal_title } else { None },
                cadence: r.cadence,
            })
        })
        .collect();
    Ok(Badges { shown: me.then_some(shown), badges })
}

pub async fn show(conn: &mut PgConnection, me: Uuid, shown: bool) -> Result<Badges, sqlx::Error> {
    sqlx::query!(
        "INSERT INTO goals.badge_settings (user_id, shown) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET shown = excluded.shown",
        me,
        shown
    )
    .execute(&mut *conn)
    .await?;
    of(conn, me, me).await
}
