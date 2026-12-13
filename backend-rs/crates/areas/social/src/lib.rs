//! People to people (ARCHITECTURE.md §1): presence and status, the typing indicator setting, and link icons so far.
//! Friends, follows, profile looks and the activity feed move here later.

pub mod http;
pub mod icon_fetch;
pub mod icon_images;
pub mod link_icons;
pub mod presence;
pub mod show_status;
pub mod status;
pub mod typing;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use domain::problem::Problem;
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, Me, Params, bad_parameter};
use time::OffsetDateTime;
use uuid::Uuid;

/// What a query to the database or Redis can fail with.
#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Redis(redis::RedisError),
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
            Error::Db(e) => e.into(),
            Error::Redis(e) => e.into(),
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
        .get("/api/me/show-status", Access::SessionOnly, status_shown)
        .put("/api/me/show-status", Access::SessionOnly, change_status_shown)
        .get("/api/presence", Access::SessionOnly, presence_of)
        .get("/api/presence/active", Access::SessionOnly, around_now)
        .get("/api/link-icons/{host}", Access::SessionOnly, link_icon)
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
    let chosen = status::decide(&wanted.unwrap_or_default().into(), now).map_err(|refusal| {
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

async fn status_shown(State(state): State<AppState>, Me(me): Me) -> Result<Json<http::Shown>, ApiProblem> {
    Ok(Json(http::Shown { show: show_status::shown(&state.pool, me.0).await? }))
}

/// "Show my status" (#1110): `{show}`; a missing or null `show` turns it off, as `/api/me/typing` does.
async fn change_status_shown(
    State(state): State<AppState>,
    Me(me): Me,
    Body(wanted): Body<Option<http::TypingIn>>,
) -> Result<Json<http::Shown>, ApiProblem> {
    let show = wanted.and_then(|t| t.show).unwrap_or(false);
    Ok(Json(http::Shown { show: show_status::choose(&state.pool, me.0, show).await? }))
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
