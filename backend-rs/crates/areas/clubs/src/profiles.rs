//! Profile pages (#597 A, left out of #596 B; Java's `ProfileService` and `ProfileController`, E24-S01): the person,
//! and their clubs as far as the viewer may know them already. A club's member list is for its members, so only clubs
//! the viewer is in too are shown, plus the clubs the person owns (owners show on every club page). Here because it
//! reads clubs and memberships, and this crate may read identity, not the other way round.

use std::cmp::Ordering;
use std::collections::HashSet;

use axum::Json;
use axum::extract::State;
use identity::people::{self, Profile};
use platform::AppState;
use platform::http::{ApiProblem, ApiRoutes, Me, PathParam, Scope};
use platform::storage::PublicFiles;
use serde::Serialize;
use sqlx::PgConnection;
use uuid::Uuid;

/// One of the person's clubs: shared (the viewer is in it too) and/or owned by the person (Java's `ProfileClub`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileClub {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub owner: bool,
    pub shared: bool,
    pub avatar_url: Option<String>,
    /// #1206 (R6D-3): only ever on your own profile; to anyone else an archived club isn't listed.
    pub archived: bool,
}

/// Java's `ProfileService.Profile`.
#[derive(Debug, Clone, Serialize)]
pub struct ProfilePage {
    pub person: Profile,
    pub clubs: Vec<ProfileClub>,
    /// #1630 (U-152 A): whether Follow, Friend and Message may show: false across a block, either way. The name says
    /// nothing about a block, and nothing else on the page changes with one.
    #[serde(rename = "canConnect")]
    pub can_connect: bool,
}

/// Java's `String.CASE_INSENSITIVE_ORDER`; #1233 moves both backends to `domain::text::name_order`.
fn by_name(a: &str, b: &str) -> Ordering {
    let fold = |u: u16| {
        char::from_u32(u32::from(u)).map_or(u32::from(u), |c| {
            let upper = c.to_uppercase().next().filter(|_| c.to_uppercase().count() == 1).unwrap_or(c);
            let lower = upper.to_lowercase().next().filter(|_| upper.to_lowercase().count() == 1).unwrap_or(upper);
            u32::from(lower)
        })
    };
    a.encode_utf16().map(fold).cmp(b.encode_utf16().map(fold))
}

/// The page at /u/{login}. None: missing, or merged away without a successor. Across a block it shows, with
/// `canConnect` false.
///
/// # Errors
/// The database's.
pub async fn by_login(
    conn: &mut PgConnection,
    files: &PublicFiles,
    viewer: Uuid,
    login: &str,
) -> Result<Option<ProfilePage>, sqlx::Error> {
    let Some(person) = people::profile_by_login(conn, login).await? else { return Ok(None) };
    let can_connect = !identity::blocked_either_way(&mut *conn, viewer).await?.contains(&person.id);
    if !person.active {
        // a disabled account shows nothing more
        return Ok(Some(ProfilePage { person, clubs: Vec::new(), can_connect }));
    }
    let theirs = sqlx::query!(
        r#"SELECT c.id, c.slug, c.name, c.avatar_media_id, c.status = 'ARCHIVED' AS "archived!",
                  EXISTS (SELECT 1 FROM membership.membership_roles mr
                          JOIN membership.club_roles r ON r.id = mr.role_id AND r.system_role = 'OWNER'
                          WHERE mr.membership_id = m.id) AS "owner!"
           FROM membership.memberships m JOIN club.clubs c ON c.id = m.club_id
           WHERE m.user_id = $1 AND m.status = 'ACTIVE'
             AND (c.status = 'ACTIVE' OR ($2 AND c.status = 'ARCHIVED'))"#,
        person.id,
        viewer == person.id
    )
    .fetch_all(&mut *conn)
    .await?;
    let mine: HashSet<Uuid> = crate::club_ids_of(&mut *conn, viewer).await?;
    let media: Vec<Uuid> = theirs.iter().filter_map(|c| c.avatar_media_id).collect();
    let urls = media::public_urls(&mut *conn, files, &media).await?;
    let mut clubs: Vec<ProfileClub> = theirs
        .into_iter()
        .map(|c| ProfileClub {
            shared: mine.contains(&c.id),
            avatar_url: c.avatar_media_id.and_then(|m| urls.get(&m).cloned()),
            id: c.id,
            slug: c.slug,
            name: c.name,
            owner: c.owner,
            archived: c.archived,
        })
        .filter(|c| c.shared || c.owner)
        .collect();
    // #1206 (R6D-3): your archived clubs last, as on Home
    clubs.sort_by(|a, b| a.archived.cmp(&b.archived).then_with(|| by_name(&a.name, &b.name)));
    Ok(Some(ProfilePage { person, clubs, can_connect }))
}

/// This route: the profile area for tokens (Java's `ApiScopes`: /api/users/**).
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().get("/api/users/by-login/{login}/profile", Scope::ProfileRead, profile)
}

async fn profile(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(login): PathParam<String>,
) -> Result<Json<ProfilePage>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    by_login(&mut conn, &state.public_files, me.0, &login).await?.map(Json).ok_or_else(|| people::unavailable().into())
}
