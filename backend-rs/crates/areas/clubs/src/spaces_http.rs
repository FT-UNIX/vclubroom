//! Spaces' and channels' routes (#596 slice A), as Java's `SpaceController` and `ChannelController` answer them:
//! bean validation first (400 `VALIDATION_FAILED`, Java's words), then the service's codes.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use domain::problem::{FieldError, Problem};
use domain::text::java_len;
use platform::AppState;
use platform::http::{ApiProblem, ApiRoutes, Body, Params, PathParam, Scope};
use serde::Deserialize;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Actor;
use crate::manage::{self, Change, Error, Kind, Level, NewSpace, Rule};

impl From<Error> for ApiProblem {
    fn from(e: Error) -> Self {
        match e {
            Error::Db(e) => e.into(),
            Error::Refused(r) => r.problem().into(),
        }
    }
}

/// These routes, in the clubs area for tokens (Java's `ApiScopes`: `/api/clubs/**`, `/api/spaces/**`,
/// `/api/channels/**`).
pub fn routes() -> ApiRoutes<AppState> {
    use Scope::{ClubsRead, ClubsWrite};
    ApiRoutes::new()
        .get("/api/clubs/{clubId}/spaces", ClubsRead, list)
        .post("/api/clubs/{clubId}/spaces", ClubsWrite, create)
        .get("/api/clubs/{clubId}/archived-channels/{spaceSlug}/{channelSlug}", ClubsRead, archived_notice)
        .get("/api/clubs/{clubId}/busy", ClubsRead, busy)
        .get("/api/spaces/{spaceId}", ClubsRead, space)
        .patch("/api/spaces/{spaceId}", ClubsWrite, update)
        .post("/api/spaces/{spaceId}/archive", ClubsWrite, archive)
        .post("/api/spaces/{spaceId}/channels", ClubsWrite, add_channel)
        .get("/api/channels/{channelId}", ClubsRead, channel)
        .patch("/api/channels/{channelId}", ClubsWrite, change_channel)
        .post("/api/channels/{channelId}/archive", ClubsWrite, archive_channel)
}

type Answer<T> = Result<Json<T>, ApiProblem>;

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

/// `?includeArchived=` (default false).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListParams {
    include_archived: Option<bool>,
}

async fn list(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Params(p): Params<ListParams>,
) -> Answer<Vec<manage::SpaceView>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(manage::list(&mut conn, actor, club, p.include_archived.unwrap_or(false)).await?))
}

async fn archived_notice(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((club, space, channel)): PathParam<(Uuid, String, String)>,
) -> Result<Response, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(match manage::archived_notice(&mut conn, actor, club, &space, &channel).await? {
        Some(notice) => Json(notice).into_response(),
        None => StatusCode::NOT_FOUND.into_response(), // Java's ResponseEntity.of(empty): 404, no body
    })
}

async fn busy(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
) -> Answer<Vec<manage::BusyChannel>> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(manage::busy(&mut conn, actor, club, now()).await?))
}

async fn space(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Answer<manage::SpaceView> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(manage::space(&mut conn, actor, id).await?))
}

async fn channel(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Answer<manage::ChannelView> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(manage::channel(&mut conn, actor, id).await?))
}

/// A rule as sent: `level` (`PUBLIC`, `CLUB_MEMBERS`, `GROUPS`) and, for `GROUPS`, `groupIds`.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleRequest {
    pub level: Option<Level>,
    pub group_ids: Option<Vec<Uuid>>,
}

impl RuleRequest {
    fn rule(&self) -> Option<Rule> {
        self.level.map(|level| Rule { level, groups: self.group_ids.clone().unwrap_or_default() })
    }
}

/// `POST /api/clubs/{id}/spaces`.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSpace {
    pub name: Option<String>,
    pub description: Option<String>,
    pub read_rule: Option<RuleRequest>,
    pub write_rule: Option<RuleRequest>,
}

/// `PATCH /api/spaces/{id}`: whatever is present changes; `position` is the space's place (0 = first).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSpace {
    pub name: Option<String>,
    pub description: Option<String>,
    pub position: Option<i32>,
    pub read_rule: Option<RuleRequest>,
    pub write_rule: Option<RuleRequest>,
}

/// `POST /api/spaces/{id}/channels`.
#[derive(Debug, Default, Deserialize)]
pub struct CreateChannel {
    #[serde(rename = "type")]
    pub kind: Option<Kind>,
    pub name: Option<String>,
}

/// `PATCH /api/channels/{id}`: whatever is present changes.
#[derive(Debug, Default, Deserialize)]
pub struct UpdateChannel {
    pub name: Option<String>,
    pub position: Option<i32>,
}

/// Java's bean validation (`@NotBlank`, `@Size`, `@NotNull`, `@Valid`), in Java's words.
#[derive(Default)]
struct Check(Vec<FieldError>);

impl Check {
    fn fail(&mut self, field: &str, message: impl Into<String>) {
        self.0.push(FieldError { field: field.to_owned(), message: message.into() });
    }

    fn not_blank(&mut self, field: &str, value: Option<&str>) {
        if value.is_none_or(|v| v.trim().is_empty()) {
            self.fail(field, "must not be blank");
        }
    }

    fn not_null<T>(&mut self, field: &str, value: Option<&T>) {
        if value.is_none() {
            self.fail(field, "must not be null");
        }
    }

    fn size(&mut self, field: &str, value: Option<&str>, min: usize, max: usize) {
        if value.is_some_and(|v| !(min..=max).contains(&java_len(v))) {
            self.fail(field, format!("size must be between {min} and {max}"));
        }
    }

    fn rule(&mut self, field: &str, rule: Option<&RuleRequest>, required: bool) {
        match rule {
            None if required => self.fail(field, "must not be null"),
            Some(r) if r.level.is_none() => self.fail(&format!("{field}.level"), "must not be null"),
            _ => {}
        }
    }

    fn done(self) -> Result<(), ApiProblem> {
        if self.0.is_empty() { Ok(()) } else { Err(Problem::validation_failed(self.0).into()) }
    }
}

#[derive(Debug, serde::Serialize)]
struct CreatedBody {
    id: Uuid,
    slug: String,
}

fn created(c: manage::Created) -> Response {
    (StatusCode::CREATED, Json(CreatedBody { id: c.id, slug: c.slug })).into_response()
}

async fn create(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Body(body): Body<Option<CreateSpace>>,
) -> Result<Response, ApiProblem> {
    let body = body.unwrap_or_default();
    let mut check = Check::default();
    check.not_blank("name", body.name.as_deref());
    check.size("name", body.name.as_deref(), 0, 60);
    check.size("description", body.description.as_deref(), 0, 500);
    check.rule("readRule", body.read_rule.as_ref(), true);
    check.rule("writeRule", body.write_rule.as_ref(), true);
    check.done()?;
    let (Some(name), Some(read), Some(write)) = (
        body.name,
        body.read_rule.as_ref().and_then(RuleRequest::rule),
        body.write_rule.as_ref().and_then(RuleRequest::rule),
    ) else {
        return Err(Problem::validation_failed(Vec::new()).into()); // can't happen: validated above
    };
    let new = NewSpace { name, description: body.description, read, write };
    let mut tx = state.pool.begin().await?;
    let made = manage::create(&mut tx, actor, club, &new, now()).await?;
    tx.commit().await?;
    Ok(created(made))
}

async fn update(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
    Body(body): Body<Option<UpdateSpace>>,
) -> Result<StatusCode, ApiProblem> {
    let body = body.unwrap_or_default();
    let mut check = Check::default();
    check.size("name", body.name.as_deref(), 1, 60);
    check.size("description", body.description.as_deref(), 0, 500);
    check.rule("readRule", body.read_rule.as_ref(), false);
    check.rule("writeRule", body.write_rule.as_ref(), false);
    check.done()?;
    let change = Change {
        name: body.name,
        description: body.description,
        position: body.position,
        read: body.read_rule.as_ref().and_then(RuleRequest::rule),
        write: body.write_rule.as_ref().and_then(RuleRequest::rule),
    };
    let mut tx = state.pool.begin().await?;
    manage::update(&mut tx, actor, id, &change).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn archive(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    manage::archive(&mut tx, actor, id, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn add_channel(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(space): PathParam<Uuid>,
    Body(body): Body<Option<CreateChannel>>,
) -> Result<Response, ApiProblem> {
    let body = body.unwrap_or_default();
    let mut check = Check::default();
    check.not_null("type", body.kind.as_ref());
    check.not_blank("name", body.name.as_deref());
    check.size("name", body.name.as_deref(), 0, 60);
    check.done()?;
    let (Some(kind), Some(name)) = (body.kind, body.name) else {
        return Err(Problem::validation_failed(Vec::new()).into()); // can't happen: validated above
    };
    let mut tx = state.pool.begin().await?;
    let made = manage::add_channel(&mut tx, actor, space, kind, &name, now()).await?;
    tx.commit().await?;
    Ok(created(made))
}

async fn change_channel(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
    Body(body): Body<Option<UpdateChannel>>,
) -> Result<StatusCode, ApiProblem> {
    let body = body.unwrap_or_default();
    let mut check = Check::default();
    check.size("name", body.name.as_deref(), 1, 60);
    check.done()?;
    let mut tx = state.pool.begin().await?;
    manage::change_channel(&mut tx, actor, id, body.name.as_deref(), body.position).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn archive_channel(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(id): PathParam<Uuid>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    manage::archive_channel(&mut tx, actor, id, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
