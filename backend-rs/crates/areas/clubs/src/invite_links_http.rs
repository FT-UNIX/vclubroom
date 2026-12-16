//! Invite links' routes (#598 F4), as Java's `InviteLinkController` and `InvitePreviewController` answer them: the
//! club's own (Settings › Invite links), the link's page for someone signed in, and the logged-out page and the head
//! link-preview bots read (nginx sends them to `…/preview.html`).

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use platform::AppState;
use platform::http::{ApiProblem, ApiRoutes, Body, PathParam, Scope};
use serde::Deserialize;
use std::fmt::Write as _;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Actor;
use crate::invite_links::{self, Card, Created, Joined, LinkView, Preview, PublicInvite};

impl From<invite_links::Error> for ApiProblem {
    fn from(e: invite_links::Error) -> Self {
        match e {
            invite_links::Error::Db(e) => e.into(),
            invite_links::Error::Refused(r) => r.problem().into(),
        }
    }
}

/// The signed-in routes, in the clubs area for tokens (Java's `ApiScopes`: `/api/clubs/**`, `/api/invite-links/**`).
pub fn routes() -> ApiRoutes<AppState> {
    use Scope::{ClubsRead, ClubsWrite};
    ApiRoutes::new()
        .get("/api/clubs/{clubId}/invite-links", ClubsRead, list)
        .post("/api/clubs/{clubId}/invite-links", ClubsWrite, create)
        .delete("/api/clubs/{clubId}/invite-links/{linkId}", ClubsWrite, revoke)
        .get("/api/invite-links/{token}", ClubsRead, preview)
        .post("/api/invite-links/{token}/join", ClubsWrite, join)
}

/// #1128: the logged-out invite page and the link-preview head, for the public role.
pub fn public_routes() -> ApiRoutes<AppState> {
    ApiRoutes::new()
        .public_get("/api/public/invites/{token}", public_invite)
        .public_get("/api/public/invites/{token}/preview.html", preview_html)
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

/// Java's `CreateInviteLinkRequest`: `expiresInHours` (1, 24, 168 or 720; Java's `int`, so a missing one is 0 and
/// refused as such), `maxUses` (none for no limit, else 1 to 1000).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateLink {
    expires_in_hours: Option<i64>,
    max_uses: Option<i64>,
}

async fn list(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
) -> Result<Json<Vec<LinkView>>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(invite_links::list(&mut conn, actor, club, now()).await?))
}

/// The answer holds the link's path: the only time it is shown.
async fn create(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(club): PathParam<Uuid>,
    Body(body): Body<Option<CreateLink>>,
) -> Result<(StatusCode, Json<Created>), ApiProblem> {
    let body = body.unwrap_or_default();
    let mut tx = state.pool.begin().await?;
    let created =
        invite_links::create(&mut tx, actor, club, body.expires_in_hours.unwrap_or(0), body.max_uses, now()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn revoke(
    State(state): State<AppState>,
    actor: Actor,
    PathParam((club, link)): PathParam<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    invite_links::revoke(&mut tx, actor, club, link, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn preview(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(token): PathParam<String>,
) -> Result<Json<Preview>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(invite_links::preview(&mut conn, &state.public_files, actor, &token, now()).await?))
}

async fn join(
    State(state): State<AppState>,
    actor: Actor,
    PathParam(token): PathParam<String>,
) -> Result<Json<Joined>, ApiProblem> {
    let mut tx = state.pool.begin().await?;
    let joined = invite_links::join(&mut tx, actor, &token, now()).await?;
    tx.commit().await?;
    Ok(Json(joined))
}

async fn public_invite(
    State(state): State<AppState>,
    PathParam(token): PathParam<String>,
) -> Result<Json<PublicInvite>, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(invite_links::public_preview(&mut conn, &state.public_files, &token, now()).await?))
}

/// #1128 (DV2-4, DV2-9): the head Discord, `WhatsApp` and the like read for `/invite/{token}`. Everything is escaped;
/// people who land here are sent on to the invite page. Cached publicly for 5 minutes, never indexed.
async fn preview_html(
    State(state): State<AppState>,
    PathParam(token): PathParam<String>,
) -> Result<Response, ApiProblem> {
    let mut conn = state.pool.acquire().await?;
    let card = invite_links::card(&mut conn, &state.public_files, &token, now()).await?;
    let html = head(&card, &state.public_url, &token);
    let mut response = html.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html;charset=UTF-8"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("max-age=300, public"));
    headers.insert("x-robots-tag", HeaderValue::from_static("noindex"));
    Ok(response)
}

/// The 1200×630 share card (DV2-10; the frontend ships the file), for the generic card and clubs without a picture.
const SHARE_CARD: &str = "/share-card.png";

/// Java's `InvitePreviewController` page, byte for byte.
fn head(card: &Card, public_url: &str, token: &str) -> String {
    let page = format!("{public_url}{}", invite_links::path(&path_segment(token)));
    let picture = match card.picture_url.as_deref() {
        None => format!("{public_url}{SHARE_CARD}"),
        Some(url) if url.starts_with('/') => format!("{public_url}{url}"),
        Some(url) => url.to_owned(),
    };
    let size = if card.picture_url.is_none() {
        "<meta property=\"og:image:width\" content=\"1200\">\n<meta property=\"og:image:height\" content=\"630\">\n"
    } else {
        ""
    };
    let (title, description, picture, page) = (esc(&card.title), esc(&card.description), esc(&picture), esc(&page));
    format!(
        "<!DOCTYPE html>\n\
         <html lang=\"en\"><head><meta charset=\"utf-8\">\n\
         <title>{title}</title>\n\
         <meta name=\"robots\" content=\"noindex\">\n\
         <meta property=\"og:type\" content=\"website\">\n\
         <meta property=\"og:site_name\" content=\"Clubroom\">\n\
         <meta property=\"og:title\" content=\"{title}\">\n\
         <meta property=\"og:description\" content=\"{description}\">\n\
         <meta property=\"og:image\" content=\"{picture}\">\n\
         {size}<meta property=\"og:image:alt\" content=\"Clubroom\">\n\
         <meta property=\"og:url\" content=\"{page}\">\n\
         <meta name=\"twitter:card\" content=\"summary_large_image\">\n\
         <meta name=\"twitter:title\" content=\"{title}\">\n\
         <meta name=\"twitter:description\" content=\"{description}\">\n\
         <meta name=\"twitter:image\" content=\"{picture}\">\n\
         <meta http-equiv=\"refresh\" content=\"0; url={page}\">\n\
         </head><body><a href=\"{page}\">{title}</a></body></html>\n"
    )
}

/// Spring's `HtmlUtils.htmlEscape(s, "UTF-8")`: the five characters HTML gives meaning to; the rest as it is.
fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// Spring's `UriUtils.encodePathSegment(s, UTF_8)`: RFC 3986 `pchar` stays, anything else is `%XX` (upper case) per
/// UTF-8 byte.
fn path_segment(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        let kept = b.is_ascii_alphanumeric() || b"-._~!$&'()*+,;=:@".contains(&b);
        if kept {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_head_is_javas_and_escapes_everything() {
        let card = Card {
            title: "Rock & <Roll> on Clubroom".into(),
            description: "\"Loud\" isn't quiet.".into(),
            picture_url: Some("/media/a.png".into()),
        };
        let page = head(&card, "https://clubroom.test", "a b/c");
        assert!(page.starts_with("<!DOCTYPE html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">\n"));
        assert!(page.contains("<title>Rock &amp; &lt;Roll&gt; on Clubroom</title>\n"));
        assert!(page.contains("content=\"&quot;Loud&quot; isn&#39;t quiet.\""));
        assert!(page.contains("<meta property=\"og:image\" content=\"https://clubroom.test/media/a.png\">\n<meta property=\"og:image:alt\""));
        assert!(page.contains("url=https://clubroom.test/invite/a%20b%2Fc\">"));
        assert!(page.ends_with("</head><body><a href=\"https://clubroom.test/invite/a%20b%2Fc\">Rock &amp; &lt;Roll&gt; on Clubroom</a></body></html>\n"));

        let generic = head(&Card::generic(), "https://clubroom.test", "t");
        assert!(generic.contains(
            "<meta property=\"og:image\" content=\"https://clubroom.test/share-card.png\">\n\
             <meta property=\"og:image:width\" content=\"1200\">\n<meta property=\"og:image:height\" content=\"630\">\n\
             <meta property=\"og:image:alt\" content=\"Clubroom\">\n"
        ));
        let elsewhere = Card { picture_url: Some("https://cdn.test/x.png".into()), ..Card::generic() };
        assert!(head(&elsewhere, "https://clubroom.test", "t").contains("content=\"https://cdn.test/x.png\""));
    }

    #[test]
    fn a_path_segment_is_encoded_as_spring_does() {
        assert_eq!(path_segment("aZ09-._~!$&'()*+,;=:@"), "aZ09-._~!$&'()*+,;=:@");
        assert_eq!(path_segment("a/b?c#d é"), "a%2Fb%3Fc%23d%20%C3%A9");
    }
}
