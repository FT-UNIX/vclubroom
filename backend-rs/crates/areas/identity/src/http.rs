//! Identity's routes in Rust (#597 A), as Java's `UserController`, `MeController` (profile, welcome),
//! `BlockController`, `ProfilePictureController` and `ClubroomNameController` answer them. Java still decides who is
//! signed in (the edge's whoami), so these read the caller from the edge as every Rust route does. The safety settings
//! and Clubroom names are the app's only, never a token's (Java's `ApiScopes`); finding people is the profile area's.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use domain::problem::{FieldError, Problem};
use platform::AppState;
use platform::http::{Access, ApiProblem, ApiRoutes, Body, Me, Params, PathParam, Scope, bad_parameter};
use serde::Deserialize;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::UserSummary;
use crate::names::{self, MyName};
use crate::people::{self, BlockedPerson};
use crate::pictures::{self, MyPicture};

impl From<names::Error> for ApiProblem {
    fn from(e: names::Error) -> Self {
        match e {
            names::Error::Db(e) => e.into(),
            names::Error::Refused(r) => r.problem().into(),
        }
    }
}

impl From<people::Error> for ApiProblem {
    fn from(e: people::Error) -> Self {
        match e {
            people::Error::Db(e) => e.into(),
            people::Error::Refused(r) => r.problem().into(),
        }
    }
}

impl From<pictures::Error> for ApiProblem {
    fn from(e: pictures::Error) -> Self {
        match e {
            pictures::Error::Db(e) => e.into(),
            pictures::Error::Refused(r) => r.problem().into(),
        }
    }
}

/// These routes.
pub fn routes() -> ApiRoutes<AppState> {
    let app = Access::SessionOnly;
    ApiRoutes::new()
        .get("/api/users", Scope::ProfileRead, search)
        .get("/api/users/{userId}", Scope::ProfileRead, user)
        .put("/api/me/profile", Scope::ProfileWrite, change_profile)
        .post("/api/me/welcome-seen", app, welcome_seen)
        .get("/api/me/blocks", app, blocks)
        .put("/api/me/blocks/{userId}", app, block)
        .delete("/api/me/blocks/{userId}", app, unblock)
        .get("/api/me/picture", app, picture)
        .put("/api/me/picture", app, choose_picture)
        .post("/api/me/picture/upload", app, upload_picture)
        .delete("/api/me/picture/upload", app, delete_upload)
        .get("/api/me/clubroom-name", app, my_name)
        .put("/api/me/clubroom-name", app, change_name)
        .put("/api/me/clubroom-name/forty-two-login", app, show_forty_two_login)
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

#[derive(Debug, Default, Deserialize)]
struct SearchParams {
    query: Option<String>,
    limit: Option<String>,
}

async fn search(
    State(state): State<AppState>,
    Me(me): Me,
    Params(p): Params<SearchParams>,
) -> Result<Json<Vec<UserSummary>>, ApiProblem> {
    let me = me.0;
    let limit = match p.limit.as_deref().filter(|v| !v.is_empty()) {
        None => 10,
        Some(v) => v.trim().parse::<i32>().map_err(|_| bad_parameter("Invalid value for parameter 'limit'."))?,
    };
    let mut conn = state.pool.acquire().await?;
    Ok(Json(people::search(&mut conn, me, p.query.as_deref().unwrap_or_default(), i64::from(limit)).await?))
}

async fn user(
    State(state): State<AppState>,
    _me: Me,
    PathParam(id): PathParam<Uuid>,
) -> Result<Json<UserSummary>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(people::by_id(&mut conn, id).await?))
}

/// `ProfileRequest`: `bio`, `@Size(max = 600)` (the service's own limit, 500 stripped, comes after).
#[derive(Debug, Default, Deserialize)]
struct ProfileBody {
    bio: Option<String>,
}

async fn change_profile(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<Option<ProfileBody>>,
) -> Result<StatusCode, ApiProblem> {
    let me = me.0;
    let bio = body.and_then(|b| b.bio);
    if bio.as_deref().is_some_and(|b| domain::text::java_len(b) > 600) {
        let error = FieldError { field: "bio".to_owned(), message: "size must be between 0 and 600".to_owned() };
        return Err(Problem::validation_failed(vec![error]).into());
    }
    let mut tx = state.pool.begin().await?;
    people::change_bio(&mut tx, me, bio.as_deref(), now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn welcome_seen(State(state): State<AppState>, Me(me): Me) -> Result<StatusCode, ApiProblem> {
    let me = me.0;
    let mut conn = state.pool.acquire().await?;
    people::welcome_seen(&mut conn, me).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn blocks(State(state): State<AppState>, Me(me): Me) -> Result<Json<Vec<BlockedPerson>>, ApiProblem> {
    let me = me.0;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(people::blocks(&mut conn, me).await?))
}

async fn block(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(user): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let me = me.0;
    let mut tx = state.pool.begin().await?;
    people::block(&mut tx, me, user, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn unblock(
    State(state): State<AppState>,
    Me(me): Me,
    PathParam(user): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let me = me.0;
    let mut conn = state.pool.acquire().await?;
    people::unblock(&mut conn, me, user).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn picture(State(state): State<AppState>, Me(me): Me) -> Result<Json<MyPicture>, ApiProblem> {
    let me = me.0;
    let mut tx = state.pool.begin().await?;
    let mine = pictures::mine(&mut tx, me).await?;
    tx.commit().await?;
    Ok(Json(mine))
}

#[derive(Debug, Default, Deserialize)]
struct SourceBody {
    source: Option<String>,
}

async fn choose_picture(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<Option<SourceBody>>,
) -> Result<Json<MyPicture>, ApiProblem> {
    let me = me.0;
    let source = body.and_then(|b| b.source);
    let mut tx = state.pool.begin().await?;
    let chosen = pictures::choose(&mut tx, me, source.as_deref(), now()).await?;
    tx.commit().await?;
    Ok(Json(chosen))
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadBody {
    media_id: Option<Uuid>,
}

async fn upload_picture(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<Option<UploadBody>>,
) -> Result<Json<MyPicture>, ApiProblem> {
    let me = me.0;
    let media = body.and_then(|b| b.media_id);
    let mut tx = state.pool.begin().await?;
    let uploaded = pictures::upload(&mut tx, &state.public_files, me, media, now()).await?;
    tx.commit().await?;
    Ok(Json(uploaded))
}

async fn delete_upload(State(state): State<AppState>, Me(me): Me) -> Result<Json<MyPicture>, ApiProblem> {
    let me = me.0;
    let mut tx = state.pool.begin().await?;
    let left = pictures::delete_upload(&mut tx, me, now()).await?;
    tx.commit().await?;
    Ok(Json(left))
}

async fn my_name(State(state): State<AppState>, Me(me): Me) -> Result<Json<MyName>, ApiProblem> {
    let me = me.0;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(names::mine(&mut conn, me, now()).await?))
}

#[derive(Debug, Default, Deserialize)]
struct NameBody {
    handle: Option<String>,
}

async fn change_name(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<Option<NameBody>>,
) -> Result<Json<MyName>, ApiProblem> {
    let me = me.0;
    let handle = body.and_then(|b| b.handle);
    let mut tx = state.pool.begin().await?;
    let changed = names::change(&mut tx, me, handle.as_deref(), now()).await?;
    tx.commit().await?;
    Ok(Json(changed))
}

#[derive(Debug, Default, Deserialize)]
struct ShowBody {
    #[serde(default)]
    show: bool,
}

async fn show_forty_two_login(
    State(state): State<AppState>,
    Me(me): Me,
    Body(body): Body<Option<ShowBody>>,
) -> Result<Json<MyName>, ApiProblem> {
    let me = me.0;
    let show = body.is_some_and(|b| b.show);
    let mut tx = state.pool.begin().await?;
    let changed = names::choose_show(&mut tx, me, show, now()).await?;
    tx.commit().await?;
    Ok(Json(changed))
}
