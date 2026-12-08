//! Badges on profiles (Java's `GoalBadges`, E36-S03), per club. "Show my badges on my profile" is on unless the
//! person turned it off; they always see their own.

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
    let badges = rows
        .into_iter()
        .filter_map(|r| {
            let club = clubs.get(&r.club_id)?;
            Some(Badge {
                kind: r.kind,
                club_id: club.id,
                club_slug: club.slug.clone(),
                club_name: club.name.clone(),
                earned_at: r.earned_at,
                goal_title: r.goal_title,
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
