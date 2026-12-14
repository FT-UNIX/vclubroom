//! People to people (ARCHITECTURE.md §1): presence and status, the typing indicator setting, link icons, and (#1320)
//! friends, follows, blocks, profile looks, activity sharing and the activity feed.

pub mod activity;
pub mod blocks;
pub mod feed;
pub mod follows;
pub mod friends;
pub mod http;
pub mod icon_fetch;
pub mod icon_images;
pub mod link_icons;
pub mod look;
pub mod presence;
pub mod sharing;
pub mod status;
pub mod typing;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use domain::problem::Problem;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, Me, Params, PathParam, bad_parameter};
use time::OffsetDateTime;
use uuid::Uuid;

/// What a query to the database or Redis can fail with.
#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Redis(redis::RedisError),
    /// Java's refusals, code and words (#1320); boxed, so every result stays small.
    Refused(Box<Problem>),
    Media(media::Error),
}

impl Error {
    /// A refusal, as Java words it.
    #[must_use]
    pub fn refused(problem: Problem) -> Self {
        Self::Refused(Box::new(problem))
    }
}

impl From<media::Error> for Error {
    fn from(e: media::Error) -> Self {
        Self::Media(e)
    }
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl From<redis::RedisError> for Error {
    fn from(e: redis::RedisError) -> Self {
        Self::Redis(e)
    }
}

impl From<Error> for ApiProblem {
    fn from(e: Error) -> Self {
        match e {
            Error::Db(e) | Error::Media(media::Error::Db(e)) => e.into(),
            Error::Redis(e) => e.into(),
            Error::Refused(problem) => (*problem).into(),
            Error::Media(media::Error::NotAttachable(detail)) => {
                Problem::new(422, "MEDIA_NOT_ATTACHABLE", detail).into()
            }
        }
    }
}

/// This area's routes. All of them for the app's own sessions: never a token (Java's `NOT_FOR_TOKENS`).
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .put("/api/me/presence", Access::SessionOnly, heartbeat)
        .get("/api/me/status", Access::SessionOnly, my_status)
        .put("/api/me/status", Access::SessionOnly, change_my_status)
        .get("/api/me/typing", Access::SessionOnly, typing_shown)
        .put("/api/me/typing", Access::SessionOnly, change_typing)
        .get("/api/presence", Access::SessionOnly, presence_of)
        .get("/api/presence/active", Access::SessionOnly, around_now)
        .get("/api/link-icons/{host}", Access::SessionOnly, link_icon)
        .merge(people_routes())
}

/// Friends, follows, blocks, looks, sharing and the feed (#1320): the app's own sessions only, as Java's `ApiScopes`.
fn people_routes() -> ApiRoutes<AppState> {
    let s = Access::SessionOnly;
    ApiRoutes::new()
        .get("/api/me/friend-requests", s, friend_requests)
        .post("/api/me/friend-requests", s, send_friend_request)
        .delete("/api/me/friend-requests/{requestId}", s, cancel_friend_request)
        .post("/api/me/friend-requests/{requestId}/accept", s, accept_friend_request)
        .post("/api/me/friend-requests/{requestId}/decline", s, decline_friend_request)
        .get("/api/me/friends", s, my_friends)
        .delete("/api/me/friends/{userId}", s, unfriend)
        .get("/api/users/{userId}/friendship", s, friendship)
        .get("/api/users/{userId}/follow", s, follow_stats)
        .put("/api/users/{userId}/follow", s, follow)
        .delete("/api/users/{userId}/follow", s, unfollow)
        .get("/api/users/{userId}/followers", s, followers)
        .get("/api/users/{userId}/following", s, following)
        .delete("/api/me/followers/{userId}", s, remove_follower)
        .get("/api/me/follow-privacy", s, follow_privacy)
        .put("/api/me/follow-privacy", s, choose_follow_privacy)
        .get("/api/me/activity-sharing", s, activity_sharing)
        .put("/api/me/activity-sharing", s, change_activity_sharing)
        .get("/api/me/feed", s, my_feed)
        .get("/api/users/{userId}/look", s, look_of)
        .put("/api/me/look", s, change_look)
        .get("/api/me/blocks", s, my_blocks)
        .put("/api/me/blocks/{userId}", s, block)
        .delete("/api/me/blocks/{userId}", s, unblock)
}

type Answer<T> = Result<Json<T>, ApiProblem>;

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

/// #1630 (PF-1): missing, merged away or blocked by them: one 404 for all, so a block can't be probed.
async fn require_profile(conn: &mut sqlx::PgConnection, viewer: Uuid, person: Uuid) -> Result<(), ApiProblem> {
    if identity::profile_unavailable(&mut *conn, viewer, person).await? {
        return Err(Problem::new(404, "USER_NOT_FOUND", "This profile isn't available.").into());
    }
    Ok(())
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct FriendRequestBody {
    user_id: Option<Uuid>,
}

async fn friend_requests(State(state): State<AppState>, Me(me): Me) -> Answer<friends::FriendRequestsView> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(friends::requests(&mut conn, me.0).await?))
}

async fn send_friend_request(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<Option<FriendRequestBody>>,
) -> Answer<friends::FriendshipView> {
    let Some(them) = body.and_then(|b| b.user_id) else {
        return Err(ApiProblem::bad_request("USER_REQUIRED", "Choose someone to send a friend request to."));
    };
    let mut tx = state.pool.begin().await?;
    let view = friends::send(&mut tx, me.0, them, now()).await?;
    tx.commit().await?;
    Ok(Json(view))
}

async fn cancel_friend_request(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    friends::cancel(&mut tx, me.0, id, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn accept_friend_request(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    friends::accept(&mut tx, me.0, id, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn decline_friend_request(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    friends::decline(&mut tx, me.0, id, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn my_friends(State(state): State<AppState>, Me(me): Me) -> Answer<Vec<friends::FriendView>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(friends::friends(&mut conn, me.0).await?))
}

async fn unfriend(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(them): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    friends::unfriend(&mut conn, me.0, them).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn friendship(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(them): PathParam<Uuid>,
) -> Answer<friends::FriendshipView> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(friends::friendship(&mut conn, me.0, them).await?))
}

async fn follow_stats(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(them): PathParam<Uuid>,
) -> Answer<follows::FollowStats> {
    let mut conn = state.pool.acquire().await?;
    require_profile(&mut conn, me.0, them).await?;
    Ok(Json(follows::stats(&mut conn, me.0, them).await?))
}

async fn follow(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(them): PathParam<Uuid>,
) -> Answer<follows::FollowStats> {
    let mut tx = state.pool.begin().await?;
    let answer = follows::follow(&mut tx, me.0, them, now()).await?;
    tx.commit().await?;
    Ok(Json(answer))
}

async fn unfollow(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(them): PathParam<Uuid>,
) -> Answer<follows::FollowStats> {
    let mut tx = state.pool.begin().await?;
    let answer = follows::unfollow(&mut tx, me.0, them).await?;
    tx.commit().await?;
    Ok(Json(answer))
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(default)]
struct ListParams {
    before: Option<String>,
    q: Option<String>,
}

async fn follow_list(
    state: &AppState,
    me: Uuid,
    owner: Uuid,
    p: ListParams,
    followers: bool,
) -> Answer<follows::FollowList> {
    let mut conn = state.pool.acquire().await?;
    require_profile(&mut conn, me, owner).await?;
    Ok(Json(follows::list(&mut conn, me, owner, followers, p.before.as_deref(), p.q.as_deref()).await?))
}

async fn followers(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(owner): PathParam<Uuid>,
    Params(p): Params<ListParams>,
) -> Answer<follows::FollowList> {
    follow_list(&state, me.0, owner, p, true).await
}

async fn following(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(owner): PathParam<Uuid>,
    Params(p): Params<ListParams>,
) -> Answer<follows::FollowList> {
    follow_list(&state, me.0, owner, p, false).await
}

async fn remove_follower(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(follower): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    follows::remove_follower(&mut conn, me.0, follower).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(default)]
struct Visibility {
    visibility: Option<String>,
}

async fn follow_privacy(State(state): State<AppState>, Me(me): Me) -> Answer<Visibility> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(Visibility { visibility: Some(follows::visibility(&mut conn, me.0).await?) }))
}

async fn choose_follow_privacy(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<Option<Visibility>>,
) -> Answer<Visibility> {
    let mut conn = state.pool.acquire().await?;
    let wanted = body.and_then(|b| b.visibility);
    let chosen = follows::choose_visibility(&mut conn, me.0, wanted.as_deref()).await?;
    Ok(Json(Visibility { visibility: Some(chosen) }))
}

async fn activity_sharing(State(state): State<AppState>, Me(me): Me) -> Answer<sharing::ActivitySharing> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(sharing::get(&mut conn, me.0).await?))
}

async fn change_activity_sharing(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<Option<sharing::Change>>,
) -> Answer<sharing::ActivitySharing> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(sharing::change(&mut conn, me.0, body).await?))
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(default)]
struct FeedParams {
    before: Option<String>,
}

async fn my_feed(State(state): State<AppState>, Me(me): Me, Params(p): Params<FeedParams>) -> Answer<feed::FeedPage> {
    let before = match p.before.as_deref().filter(|b| !b.is_empty()) {
        None => None,
        Some(b) => Some(
            OffsetDateTime::parse(b, &time::format_description::well_known::Rfc3339)
                .map_err(|_| bad_parameter(format!("before: {b:?} is not an instant.")))?,
        ),
    };
    let mut conn = state.pool.acquire().await?;
    Ok(Json(feed::feed(&mut conn, me.0, before, now()).await?))
}

async fn look_of(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(user): PathParam<Uuid>,
) -> Answer<look::ProfileLook> {
    let mut conn = state.pool.acquire().await?;
    require_profile(&mut conn, me.0, user).await?;
    Ok(Json(look::of(&mut conn, &state.public_files, me.0, user).await?))
}

async fn change_look(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<Option<look::ProfileLook>>,
) -> Answer<look::ProfileLook> {
    let mut tx = state.pool.begin().await?;
    let saved = look::change(&mut tx, &state.public_files, me.0, body, now()).await?;
    tx.commit().await?;
    Ok(Json(saved))
}

async fn my_blocks(State(state): State<AppState>, Me(me): Me) -> Answer<Vec<blocks::BlockedPerson>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(blocks::list(&mut conn, me.0).await?))
}

async fn block(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(them): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    blocks::block(&mut tx, me.0, them, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn unblock(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(them): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    blocks::unblock(&mut conn, me.0, them).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn heartbeat(
    State(state): State<AppState>,
    Me(me): Me,
    Body(beat): Body<Option<http::Heartbeat>>,
) -> Result<StatusCode, ApiProblem> {
    let active = beat.and_then(|b| b.active).unwrap_or(false);
    presence::heartbeat(&mut state.redis.clone(), me.0, active, OffsetDateTime::now_utc()).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn my_status(State(state): State<AppState>, Me(me): Me) -> Result<Json<http::MyStatus>, ApiProblem> {
    let status = status::mine(&state.pool, me.0, OffsetDateTime::now_utc()).await?;
    Ok(Json((&status).into()))
}

async fn change_my_status(
    State(state): State<AppState>,
    Me(me): Me,
    Body(wanted): Body<Option<http::StatusIn>>,
) -> Result<Json<http::MyStatus>, ApiProblem> {
    let now = OffsetDateTime::now_utc();
    let current = status::mine(&state.pool, me.0, now).await?;
    let chosen = status::decide(&wanted.unwrap_or_default().into(), Some(&current), now).map_err(|refusal| {
        let (code, detail) = refusal.code_and_detail();
        ApiProblem::bad_request(code, detail)
    })?;
    status::store(&state.pool, me.0, &chosen).await?;
    let status = status::mine(&state.pool, me.0, now).await?;
    Ok(Json((&status).into()))
}

async fn typing_shown(State(state): State<AppState>, Me(me): Me) -> Result<Json<http::Typing>, ApiProblem> {
    Ok(Json(http::Typing { show: typing::shown(&state.pool, me.0).await? }))
}

async fn change_typing(
    State(state): State<AppState>,
    Me(me): Me,
    Body(typing): Body<Option<http::TypingIn>>,
) -> Result<Json<http::Typing>, ApiProblem> {
    let show = typing.and_then(|t| t.show).unwrap_or(false);
    Ok(Json(http::Typing { show: typing::choose(&state.pool, me.0, show).await? }))
}

/// `?userIds=a,b` or `?userIds=a&userIds=b`, as Spring reads a list.
fn user_ids(params: &[(String, String)]) -> Result<Vec<Uuid>, ApiProblem> {
    let values: Vec<&str> = params.iter().filter(|(k, _)| k == "userIds").map(|(_, v)| v.as_str()).collect();
    if values.is_empty() {
        return Err(bad_parameter("Give userIds: the people to look up."));
    }
    values
        .iter()
        .flat_map(|v| v.split(','))
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(|v| Uuid::parse_str(v).map_err(|_| bad_parameter(format!("userIds: {v:?} is not an id."))))
        .collect()
}

async fn presence_of(
    State(state): State<AppState>,
    Me(me): Me,
    Params(params): Params<Vec<(String, String)>>,
) -> Result<Json<Vec<http::PresenceView>>, ApiProblem> {
    let ids = user_ids(&params)?;
    let seen = presence::of(&state.pool, &mut state.redis.clone(), me.0, &ids, OffsetDateTime::now_utc()).await?;
    Ok(Json(seen.into_iter().map(Into::into).collect()))
}

async fn around_now(State(state): State<AppState>, Me(me): Me) -> Result<Json<Vec<http::ActivePerson>>, ApiProblem> {
    let around = presence::around_now(&state.pool, &mut state.redis.clone(), me.0, OffsetDateTime::now_utc()).await?;
    Ok(Json(around.into_iter().map(Into::into).collect()))
}

/// The icon as a PNG, cached by the browser for a day. None yet: a 404 cached for an hour once the host was tried,
/// and not at all before (a link saved a second ago mustn't keep the generic icon for an hour). Private either way:
/// only the visitor's browser keeps it (ARCHITECTURE.md §7).
async fn link_icon(
    State(state): State<AppState>,
    Path(host): Path<String>,
    Params(size): Params<http::IconSize>,
) -> Result<Response, ApiProblem> {
    let found = link_icons::icon(&state.pool, &host, size.size.unwrap_or(32)).await?;
    if let Some(png) = found.png {
        let headers =
            [(header::CONTENT_TYPE, HeaderValue::from_static("image/png")), (header::CACHE_CONTROL, cache(86_400))];
        return Ok((headers, png).into_response());
    }
    let cache_control = if found.checked { cache(3_600) } else { HeaderValue::from_static("no-store") };
    let mut response = ApiProblem::from(Problem::new(404, "NOT_FOUND", "No icon for this site.")).into_response();
    response.headers_mut().insert(header::CACHE_CONTROL, cache_control);
    Ok(response)
}

fn cache(seconds: u32) -> HeaderValue {
    HeaderValue::try_from(format!("max-age={seconds}, private")).unwrap_or(HeaderValue::from_static("no-store"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
    }

    #[test]
    fn user_ids_as_spring_reads_a_list() {
        let (a, b) = (Uuid::now_v7(), Uuid::now_v7());
        assert_eq!(user_ids(&params(&[("userIds", &format!("{a}, {b}"))])).unwrap(), [a, b]);
        assert_eq!(user_ids(&params(&[("userIds", &a.to_string()), ("userIds", &b.to_string())])).unwrap(), [a, b]);
        assert_eq!(user_ids(&params(&[("userIds", "")])).unwrap(), [] as [Uuid; 0]);
        assert_eq!(user_ids(&params(&[])).unwrap_err().0.code, "INVALID_PARAMETER");
        assert_eq!(user_ids(&params(&[("userIds", "7")])).unwrap_err().0.code, "INVALID_PARAMETER");
    }
}
