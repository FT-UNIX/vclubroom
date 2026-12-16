//! The service's routes through the whole edge, without a database (the pool points at a closed port) and without
//! Redis (the rate limiter is off; platform's tests cover it).

use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use platform::http::{Access, Edge, ProxySecret, Scope};
use platform::rate_limit::RateLimiter;
use server::roles::{Role, Roles};
use server::{AppState, router};
use tower::ServiceExt;

const SECRET: &str = "test-proxy-secret-0123456789";
const USER: &str = "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa";
const TOKEN: &str = "0b5b8c1e-3f2a-4d7e-9c1b-6a2d4e8f0c11";

fn app() -> axum::Router {
    let config = platform::db::DbConfig::from_vars(|k| match k {
        "DB_PASSWORD" => Some("unused".into()),
        "DB_HOST" => Some("127.0.0.1".into()),
        "DB_PORT" => Some("1".into()),
        "DB_ACQUIRE_TIMEOUT_MS" => Some("200".into()),
        _ => None,
    })
    .unwrap();
    router(state(platform::db::connect_lazy(&config)), &Roles::all(), None)
}

/// The state with this pool, no rate limits, and a Redis that isn't there.
fn state(pool: platform::db::PgPool) -> AppState {
    let nowhere = platform::kv::RedisConfig { host: "127.0.0.1".into(), port: 1 };
    AppState {
        pool,
        version: "v9.9.9".into(),
        edge: Edge { secret: ProxySecret::new(SECRET).unwrap(), limiter: RateLimiter::off() },
        redis: platform::kv::connect_lazy(&nowhere, Duration::from_millis(200)).unwrap(),
        release_notes: None,
        public_files: platform::storage::PublicFiles::new("https://club.invalid"),
        objects: Some(
            platform::objects::ObjectStore::new("http://127.0.0.1:1", "https://club.invalid", "us-east-1", "k", "s")
                .unwrap(),
        ),
        public_url: "https://club.invalid".into(),
        tickets_public_url: String::new(),
    }
}

struct Answer {
    status: StatusCode,
    headers: axum::http::HeaderMap,
    body: serde_json::Value,
}

async fn send(request: Request<Body>) -> Answer {
    let response = app().oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body = if bytes.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&bytes)
            .unwrap_or_else(|_| serde_json::Value::String(String::from_utf8_lossy(&bytes).into()))
    };
    Answer { status, headers, body }
}

async fn get(path: &str) -> Answer {
    send(Request::get(path).body(Body::empty()).unwrap()).await
}

/// A request as nginx passes it on after asking Java: the secret and these `X-Vc-*` headers.
fn via_nginx(method: &str, path: &str, verdict: &[(&str, &str)]) -> axum::http::request::Builder {
    let mut request = Request::builder().method(method).uri(path).header("x-vc-proxy-secret", SECRET);
    for (k, v) in verdict {
        request = request.header(*k, *v);
    }
    request
}

fn session(admin: bool) -> Vec<(&'static str, &'static str)> {
    vec![
        ("x-vc-auth", "session"),
        ("x-vc-user-id", USER),
        ("x-vc-admin", if admin { "true" } else { "false" }),
        ("x-vc-admin-held-back", "false"),
    ]
}

fn token(scopes: &'static str) -> Vec<(&'static str, &'static str)> {
    vec![
        ("x-vc-auth", "token"),
        ("x-vc-user-id", USER),
        ("x-vc-admin", "false"),
        ("x-vc-token-id", TOKEN),
        ("x-vc-scopes", scopes),
    ]
}

#[tokio::test]
async fn health_answers_without_the_database() {
    let a = get("/health").await;
    assert_eq!(a.status, StatusCode::OK);
    assert_eq!(a.body, serde_json::json!({ "status": "UP" }));
}

#[tokio::test]
async fn readiness_reports_a_missing_database() {
    let a = get("/health/ready").await;
    assert_eq!(a.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(a.body, serde_json::json!({ "status": "DOWN" }));
}

#[tokio::test]
async fn the_public_probe_needs_nobody() {
    let a = get("/api/v2-probe").await;
    assert_eq!(a.status, StatusCode::OK);
    assert_eq!(a.body, serde_json::json!({ "service": "backend-rs", "version": "v9.9.9" }));
}

#[tokio::test]
async fn a_session_reaches_the_caller_probe() {
    let a = send(via_nginx("GET", "/api/v2-probe/caller", &session(true)).body(Body::empty()).unwrap()).await;
    assert_eq!(a.status, StatusCode::OK);
    assert_eq!(a.body, serde_json::json!({ "kind": "session", "userId": USER, "admin": true }));
    assert_eq!(a.headers["cache-control"], "no-store", "#1188: a personal answer stays out of caches");
}

#[tokio::test]
async fn a_token_needs_the_routes_scope() {
    let ok =
        send(via_nginx("GET", "/api/v2-probe/caller", &token("profile:read clubs:write")).body(Body::empty()).unwrap())
            .await;
    assert_eq!(ok.status, StatusCode::OK);
    assert_eq!(
        ok.body,
        serde_json::json!({ "kind": "token", "userId": USER, "admin": false, "scopes": ["profile:read", "clubs:write"] })
    );
    let refused =
        send(via_nginx("GET", "/api/v2-probe/caller", &token("clubs:read")).body(Body::empty()).unwrap()).await;
    assert_eq!(refused.status, StatusCode::FORBIDDEN);
    assert_eq!(refused.body["code"], "INSUFFICIENT_SCOPE");
    assert_eq!(refused.body["scope"], "profile:read");
    assert_eq!(refused.headers["www-authenticate"], "Bearer error=\"insufficient_scope\", scope=\"profile:read\"");
}

#[tokio::test]
async fn signed_out_pending_and_bad_tokens_get_the_apis_errors() {
    let anonymous =
        send(via_nginx("GET", "/api/v2-probe/caller", &[("x-vc-auth", "anonymous")]).body(Body::empty()).unwrap())
            .await;
    assert_eq!((anonymous.status, anonymous.body["code"].as_str()), (StatusCode::UNAUTHORIZED, Some("SESSION_ENDED")));
    assert_eq!(anonymous.headers["content-type"], "application/problem+json");

    let pending = [("x-vc-auth", "second-factor-pending"), ("x-vc-user-id", USER)];
    let pending = send(via_nginx("GET", "/api/v2-probe/caller", &pending).body(Body::empty()).unwrap()).await;
    assert_eq!(
        (pending.status, pending.body["code"].as_str()),
        (StatusCode::UNAUTHORIZED, Some("TWO_FACTOR_REQUIRED"))
    );

    let bad =
        send(via_nginx("GET", "/api/v2-probe/caller", &[("x-vc-auth", "invalid-token")]).body(Body::empty()).unwrap())
            .await;
    assert_eq!((bad.status, bad.body["code"].as_str()), (StatusCode::UNAUTHORIZED, Some("TOKEN_INVALID")));
    assert_eq!(bad.headers["www-authenticate"], "Bearer error=\"invalid_token\"");
}

#[tokio::test]
async fn without_the_secret_nobody_can_claim_to_be_someone() {
    let forged = Request::get("/api/v2-probe/caller").header("x-vc-proxy-secret", "guess-guess-guess-guess");
    let forged = session(true).into_iter().fold(forged, |r, (k, v)| r.header(k, v));
    let a = send(forged.body(Body::empty()).unwrap()).await;
    assert_eq!((a.status, a.body["code"].as_str()), (StatusCode::UNAUTHORIZED, Some("SESSION_ENDED")));

    let none = session(true).into_iter().fold(Request::get("/api/v2-probe/caller"), |r, (k, v)| r.header(k, v));
    let a = send(none.body(Body::empty()).unwrap()).await;
    assert_eq!(a.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_broken_bridge_is_a_500_not_a_guess() {
    let a = send(via_nginx("GET", "/api/v2-probe/caller", &[("x-vc-auth", "root")]).body(Body::empty()).unwrap()).await;
    assert_eq!((a.status, a.body["code"].as_str()), (StatusCode::INTERNAL_SERVER_ERROR, Some("INTERNAL_ERROR")));
    // A public route doesn't look at the caller, so it still answers.
    let a = send(via_nginx("GET", "/api/v2-probe", &[("x-vc-auth", "root")]).body(Body::empty()).unwrap()).await;
    assert_eq!(a.status, StatusCode::OK);
}

#[tokio::test]
async fn changes_need_the_csrf_token_unless_a_bearer_token_is_the_credential() {
    // The probe takes no POST, so a passing request ends in 405: what matters is that CSRF let it through.
    let without = send(via_nginx("POST", "/api/v2-probe/caller", &session(false)).body(Body::empty()).unwrap()).await;
    assert_eq!((without.status, without.body["code"].as_str()), (StatusCode::FORBIDDEN, Some("CSRF_FAILED")));

    let with = via_nginx("POST", "/api/v2-probe/caller", &session(false))
        .header("cookie", "SESSION=s; XSRF-TOKEN=t-1")
        .header("x-xsrf-token", "t-1");
    assert_eq!(send(with.body(Body::empty()).unwrap()).await.status, StatusCode::METHOD_NOT_ALLOWED);

    let bearer =
        via_nginx("POST", "/api/v2-probe/caller", &token("profile:read")).header("authorization", "bearer vcr_pat_x");
    assert_eq!(send(bearer.body(Body::empty()).unwrap()).await.status, StatusCode::METHOD_NOT_ALLOWED);
}

#[tokio::test]
async fn token_requests_get_cors_and_session_requests_dont() {
    let preflight = Request::builder()
        .method("OPTIONS")
        .uri("/api/v2-probe/caller")
        .header("origin", "https://app.example")
        .header("access-control-request-method", "GET")
        .header("access-control-request-headers", "authorization")
        .body(Body::empty())
        .unwrap();
    let a = send(preflight).await;
    assert_eq!(a.status, StatusCode::OK);
    assert_eq!(a.headers["access-control-allow-origin"], "https://app.example");
    assert_eq!(a.headers["access-control-allow-headers"], "authorization");
    assert_eq!(a.headers["access-control-max-age"], "3600");
    assert!(a.headers.get("access-control-allow-credentials").is_none());

    let bad = Request::builder()
        .method("OPTIONS")
        .uri("/api/v2-probe/caller")
        .header("origin", "https://app.example")
        .header("access-control-request-method", "GET")
        .header("access-control-request-headers", "authorization, x-xsrf-token")
        .body(Body::empty())
        .unwrap();
    assert_eq!(send(bad).await.status, StatusCode::FORBIDDEN);

    let actual = via_nginx("GET", "/api/v2-probe/caller", &token("profile:read"))
        .header("authorization", "Bearer vcr_pat_x")
        .header("origin", "https://app.example");
    let a = send(actual.body(Body::empty()).unwrap()).await;
    assert_eq!(a.headers["access-control-allow-origin"], "https://app.example");
    assert!(a.headers["access-control-expose-headers"].to_str().unwrap().contains("RateLimit-Remaining"));

    let browser = via_nginx("GET", "/api/v2-probe/caller", &session(false)).header("origin", "https://evil.example");
    assert!(send(browser.body(Body::empty()).unwrap()).await.headers.get("access-control-allow-origin").is_none());
}

#[tokio::test]
async fn a_calendar_feed_is_found_by_its_file_name() {
    // No database here: an .ics file gets as far as looking its secret up (a 500), anything else is a 404 no cache keeps.
    let feed = send(via_nginx("GET", "/ical/feeds/abc.ics", &[]).body(Body::empty()).unwrap()).await;
    assert_eq!(feed.status, StatusCode::INTERNAL_SERVER_ERROR);
    let other = send(via_nginx("GET", "/ical/feeds/abc.txt", &[]).body(Body::empty()).unwrap()).await;
    assert_eq!((other.status, other.body["code"].as_str()), (StatusCode::NOT_FOUND, Some("NOT_FOUND")));
    assert_eq!(other.headers["cache-control"], "no-store");
}

#[tokio::test]
async fn unknown_paths_and_methods_are_problems() {
    let a = get("/api/nope").await;
    assert_eq!(a.status, StatusCode::NOT_FOUND);
    assert_eq!(a.headers["content-type"], "application/problem+json");
    assert_eq!(
        a.body,
        serde_json::json!({
            "type": "about:blank", "title": "Not Found", "status": 404,
            "detail": "This isn't available.", "instance": "/api/nope", "code": "NOT_FOUND"
        })
    );
    let m = send(Request::delete("/health").body(Body::empty()).unwrap()).await;
    assert_eq!((m.status, m.body["code"].as_str()), (StatusCode::METHOD_NOT_ALLOWED, Some("METHOD_NOT_ALLOWED")));
}

/// #597 C3: Java's extra per-address bucket (`RateLimitFilter`'s "/api/public/password-reset" prefix) on exactly the two
/// reset routes.
#[test]
fn the_reset_routes_take_java_s_extra_bucket() {
    let routes = server::api();
    let limited: Vec<_> = routes
        .routes()
        .iter()
        .filter(|r| r.rule.extra == Some(platform::http::ExtraLimit::PasswordResets))
        .map(|r| (r.method.as_str(), r.path))
        .collect();
    assert_eq!(limited, [("POST", "/api/public/password-reset"), ("POST", "/api/public/password-reset/confirm")]);
}

#[tokio::test]
#[allow(clippy::too_many_lines)] // one row per route: the list grows with each port
async fn every_api_route_declares_its_access() {
    let routes = server::api();
    let listed: Vec<_> = routes.routes().iter().map(|r| (r.method.as_str(), r.path, r.rule.access)).collect();
    let session = Access::SessionOnly;
    let (read, write) = (Access::Scope(Scope::ClubsRead), Access::Scope(Scope::ClubsWrite));
    let profile = Access::Scope(Scope::ProfileRead);
    let (events_read, events_write) = (Access::Scope(Scope::EventsRead), Access::Scope(Scope::EventsWrite));
    let media_write = Access::Scope(Scope::MediaWrite);
    let (forum_read, forum_write) = (Access::Scope(Scope::ForumRead), Access::Scope(Scope::ForumWrite));
    let (chat_read, chat_write) = (Access::Scope(Scope::ChatRead), Access::Scope(Scope::ChatWrite));
    assert_eq!(
        listed,
        [
            // the public role's, first: server::api() starts from server::public() (E61-S13)
            ("GET", "/api/v2-probe", Access::Public),
            ("GET", "/api/public/changelog", Access::Public), // ops (E61-S05)
            ("GET", "/api/public/status", Access::Public),    // ops (E61-S14)
            ("GET", "/api/public/login-status", Access::Public), // ops (#1363, FD-3)
            ("GET", "/v3/api-docs", Access::Public),          // ops (#1766): the published API description
            ("GET", "/v3/api-docs.yaml", Access::Public),     // ops (#1766)
            ("GET", "/api/public/community-rules", Access::Public), // moderation (E61-S06)
            ("GET", "/ical/feeds/{token}.ics", Access::Public), // calendar (E61-S07): its secret is the path
            ("GET", "/api/public/categories", Access::Public), // discovery (E61-S07)
            ("GET", "/api/public/landing", Access::Public),
            ("GET", "/api/public/clubs", Access::Public),
            ("GET", "/api/public/clubs/{slug}", Access::Public),
            ("GET", "/api/public/push/key", Access::Public),
            ("GET", "/api/public/invites/{token}", Access::Public), // clubs (#598 F4): the logged-out invite page
            ("GET", "/api/public/invites/{token}/preview.html", Access::Public), // and its link-preview head
            ("GET", "/api/v2-probe/caller", profile),
            ("POST", "/api/v2-probe/events", Access::Admin),
            // social (E61-S05): the app's own sessions only, as Java's NOT_FOR_TOKENS
            ("PUT", "/api/me/presence", session),
            ("GET", "/api/me/status", session),
            ("PUT", "/api/me/status", session),
            ("GET", "/api/me/typing", session),
            ("PUT", "/api/me/typing", session),
            ("GET", "/api/presence", session),
            ("GET", "/api/presence/active", session),
            ("GET", "/api/link-icons/{host}", session),
            // #1320: friends, follows, blocks, looks, sharing and the feed, from the app only (Java's ApiScopes)
            ("GET", "/api/me/friend-requests", session),
            ("POST", "/api/me/friend-requests", session),
            ("DELETE", "/api/me/friend-requests/{requestId}", session),
            ("POST", "/api/me/friend-requests/{requestId}/accept", session),
            ("POST", "/api/me/friend-requests/{requestId}/decline", session),
            ("GET", "/api/me/friends", session),
            ("DELETE", "/api/me/friends/{userId}", session),
            ("GET", "/api/users/{userId}/friendship", session),
            ("GET", "/api/users/{userId}/follow", session),
            ("PUT", "/api/users/{userId}/follow", session),
            ("DELETE", "/api/users/{userId}/follow", session),
            ("GET", "/api/users/{userId}/followers", session),
            ("GET", "/api/users/{userId}/following", session),
            ("DELETE", "/api/me/followers/{userId}", session),
            ("GET", "/api/me/follow-privacy", session),
            ("PUT", "/api/me/follow-privacy", session),
            ("GET", "/api/me/activity-sharing", session),
            ("PUT", "/api/me/activity-sharing", session),
            ("GET", "/api/me/feed", session),
            ("GET", "/api/users/{userId}/look", session),
            ("PUT", "/api/me/look", session),
            ("GET", "/api/me/blocks", session),
            ("PUT", "/api/me/blocks/{userId}", session),
            ("DELETE", "/api/me/blocks/{userId}", session),
            // goals (E61-S06): the clubs area for tokens; someone's badges in the profile area (Java's first match)
            ("GET", "/api/clubs/{clubId}/goals", read),
            ("POST", "/api/clubs/{clubId}/goals", write),
            ("GET", "/api/goals/{goalId}", read),
            ("PATCH", "/api/goals/{goalId}", write),
            ("DELETE", "/api/goals/{goalId}", write),
            ("GET", "/api/goals/{goalId}/leaderboard", read),
            ("PUT", "/api/goals/{goalId}/leaderboard/hidden", write),
            ("DELETE", "/api/goals/{goalId}/leaderboard/hidden", write),
            ("PUT", "/api/goals/{goalId}/announce-finishes", write), // #1097
            ("DELETE", "/api/goals/{goalId}/announce-finishes", write),
            ("POST", "/api/goals/{goalId}/finish/share", write),
            ("PUT", "/api/goals/{goalId}/checkin", write),
            ("DELETE", "/api/goals/{goalId}/checkin", write),
            ("PUT", "/api/goals/{goalId}/join", write),
            ("DELETE", "/api/goals/{goalId}/join", write),
            ("PUT", "/api/goal-items/{itemId}/done", write),
            ("DELETE", "/api/goal-items/{itemId}/done", write),
            ("GET", "/api/clubs/{clubId}/goal-deadlines", read),
            ("GET", "/api/clubs/{clubId}/my-goal-progress", read),
            ("GET", "/api/me/goal-deadlines", read),
            ("GET", "/api/me/goals/today", read),
            ("GET", "/api/users/{userId}/badges", profile),
            ("PUT", "/api/me/badges/settings", write),
            // emoji (E61-S06): a club's set for tokens, the Community's for the app's own sessions only
            ("GET", "/api/clubs/{clubId}/emoji", read),
            ("POST", "/api/clubs/{clubId}/emoji", write),
            ("GET", "/api/community/emoji", session),
            ("POST", "/api/community/emoji", session),
            ("DELETE", "/api/emoji/{emojiId}", write),
            // moderation (E61-S06): the console's for admins, whether I moderate for the app's own sessions
            ("PUT", "/api/admin/community-rules", Access::Admin),
            ("GET", "/api/admin/community-rules/versions", Access::Admin),
            ("GET", "/api/admin/community-rules/versions/{version}", Access::Admin),
            ("GET", "/api/community/moderation", session),
            ("POST", "/api/community/posts/{postId}/remove", session), // E61-S09c, #1185
            ("POST", "/api/community/posts/{postId}/restore", session), // #1080 (MO-14)
            ("GET", "/api/admin/community/moderators", Access::Admin),
            ("PUT", "/api/admin/community/moderators/{login}", Access::Admin),
            ("DELETE", "/api/admin/community/moderators/{login}", Access::Admin), // Java's {userId}
            ("POST", "/api/reports", write), // reports (#598 F3), with the reports' limit
            ("GET", "/api/clubs/{clubId}/reports", read),
            ("GET", "/api/community/reports", session),
            ("GET", "/api/admin/reports", Access::Admin),
            ("GET", "/api/admin/reports/club-content", Access::Admin),
            ("POST", "/api/reports/{reportId}/dismiss", write),
            ("POST", "/api/admin/reports/{reportId}/remove-picture", Access::Admin),
            ("POST", "/api/reports/{reportId}/send-to-admins", write),
            ("POST", "/api/reports/{reportId}/handled", write),
            ("GET", "/api/admin/platform/health", Access::Admin), // ops (E61-S14)
            ("GET", "/api/admin/ops", Access::Admin),             // #598 F1: ops, audit, Needs you
            ("GET", "/api/admin/audit", Access::Admin),
            ("GET", "/api/admin/audit/actors", Access::Admin),
            ("GET", "/api/admin/audit/actions", Access::Admin),
            ("GET", "/api/admin/needs-you", Access::Admin),
            // calendar (E61-S07): the events area for tokens
            ("GET", "/api/calendar", events_read),
            ("GET", "/api/clubs/{clubId}/events", events_read),
            ("GET", "/api/calendar/next", events_read), // #1180: next events however far ahead
            ("GET", "/api/clubs/{clubId}/events/next", events_read),
            ("POST", "/api/clubs/{clubId}/events", events_write),
            ("GET", "/api/events/{eventId}", events_read),
            ("PATCH", "/api/events/{eventId}", events_write),
            ("POST", "/api/events/{eventId}/cancel", events_write),
            ("GET", "/api/events/{eventId}/attendees", events_read),
            ("PUT", "/api/events/{eventId}/rsvp", events_write),
            ("DELETE", "/api/events/{eventId}/rsvp", events_write),
            ("GET", "/api/clubs/{clubId}/my-upcoming-rsvps", events_read),
            ("GET", "/api/me/calendar-feed", session), // DE-2 (#1246 R9V-6): a lasting secret, never for apps
            ("POST", "/api/me/calendar-feed", session),
            ("DELETE", "/api/me/calendar-feed", session),
            ("GET", "/api/clubs/{clubId}/timeline", read), // history (E61-S07)
            // media (E61-S07): the media area for tokens
            ("POST", "/api/media/uploads", media_write),
            ("POST", "/api/media/{mediaId}/complete", media_write),
            // E61-S08: the inbox and notification preferences, the notifications area for tokens
            ("GET", "/api/notifications", Access::Scope(Scope::NotificationsRead)),
            ("GET", "/api/notifications/unread-count", Access::Scope(Scope::NotificationsRead)),
            ("POST", "/api/notifications/{notificationId}/read", Access::Scope(Scope::NotificationsWrite)),
            ("POST", "/api/notifications/read-all", Access::Scope(Scope::NotificationsWrite)),
            ("GET", "/api/me/notification-preferences", Access::Scope(Scope::NotificationsRead)),
            ("PUT", "/api/me/notification-preferences", Access::Scope(Scope::NotificationsWrite)),
            ("PUT", "/api/me/notification-preferences/groups/{group}", Access::Scope(Scope::NotificationsWrite)),
            ("GET", "/api/me/notification-settings", Access::Scope(Scope::NotificationsRead)),
            ("PUT", "/api/me/notification-settings", Access::Scope(Scope::NotificationsWrite)),
            ("GET", "/api/me/push-subscriptions", Access::SessionOnly),
            ("POST", "/api/me/push-subscriptions", Access::SessionOnly),
            ("DELETE", "/api/me/push-subscriptions/{subscriptionId}", Access::SessionOnly),
            ("POST", "/api/me/push-subscriptions/{subscriptionId}/test", Access::SessionOnly),
            // the forum (E61-S09)
            ("GET", "/api/channels/{channelId}/posts", forum_read),
            ("POST", "/api/channels/{channelId}/posts", forum_write),
            ("GET", "/api/channels/{channelId}/posts/pinned", forum_read),
            ("PUT", "/api/channels/{channelId}/posts/read", forum_write),
            ("GET", "/api/clubs/{clubId}/feed", forum_read),
            ("GET", "/api/clubs/{clubId}/forum-unread", forum_read),
            ("GET", "/api/posts/{postId}", forum_read),
            ("PATCH", "/api/posts/{postId}", forum_write),
            ("DELETE", "/api/posts/{postId}", forum_write),
            ("POST", "/api/posts/{postId}/pin", forum_write),
            ("DELETE", "/api/posts/{postId}/pin", forum_write),
            ("GET", "/api/posts/{postId}/comments", forum_read),
            ("POST", "/api/posts/{postId}/comments", forum_write),
            ("PATCH", "/api/comments/{commentId}", forum_write),
            ("DELETE", "/api/comments/{commentId}", forum_write),
            ("GET", "/api/reactions", forum_read),
            ("PUT", "/api/posts/{postId}/reactions/{code}", forum_write),
            ("DELETE", "/api/posts/{postId}/reactions/{code}", forum_write),
            ("PUT", "/api/comments/{commentId}/reactions/{code}", forum_write),
            ("DELETE", "/api/comments/{commentId}/reactions/{code}", forum_write),
            // the Community (E61-S09c): the app's sessions only
            ("GET", "/api/community/topics", session),
            ("GET", "/api/community/posts", session),
            ("POST", "/api/community/posts", session),
            ("GET", "/api/community/posts/{postId}", session),
            ("DELETE", "/api/community/posts/{postId}", session),
            ("PUT", "/api/community/posts/{postId}/reactions/{emoji}", session),
            ("DELETE", "/api/community/posts/{postId}/reactions/{emoji}", session),
            ("PUT", "/api/community/posts/{postId}/repost", session),
            ("DELETE", "/api/community/posts/{postId}/repost", session),
            ("PUT", "/api/me/pinned-community-post", session),
            ("GET", "/api/users/{userId}/pinned-community-post", session),
            ("GET", "/api/admin/community/team-pin", Access::Admin), // the team pin (#1669)
            ("PUT", "/api/admin/community/posts/{postId}/team-pin", Access::Admin),
            ("DELETE", "/api/admin/community/posts/{postId}/team-pin", Access::Admin),
            ("GET", "/api/conversations", session), // messages (E61-S09a): session only, as Java
            ("POST", "/api/conversations", session),
            ("GET", "/api/conversations/invites", session),
            ("POST", "/api/conversations/invites/{inviteId}/join", session),
            ("POST", "/api/conversations/invites/{inviteId}/decline", session),
            ("GET", "/api/conversations/{conversationId}", session),
            ("PATCH", "/api/conversations/{conversationId}", session),
            ("PUT", "/api/conversations/{conversationId}/picture", session),
            ("PUT", "/api/conversations/{conversationId}/description", session),
            ("POST", "/api/conversations/{conversationId}/participants", session),
            ("DELETE", "/api/conversations/{conversationId}/participants/{userId}", session),
            ("GET", "/api/conversations/{conversationId}/messages", session),
            ("POST", "/api/conversations/{conversationId}/messages", session),
            ("POST", "/api/conversations/{conversationId}/typing", session),
            ("PUT", "/api/conversations/{conversationId}/read", session),
            ("PATCH", "/api/conversation-messages/{messageId}", session),
            ("DELETE", "/api/conversation-messages/{messageId}", session),
            ("PUT", "/api/conversation-messages/{messageId}/reactions/{emoji}", session),
            ("DELETE", "/api/conversation-messages/{messageId}/reactions/{emoji}", session),
            ("GET", "/api/me/messaging", session),
            ("PUT", "/api/me/messaging", session),
            ("GET", "/api/users/{userId}/can-message", session),
            ("GET", "/api/channels/{channelId}/messages", chat_read), // club chat (E61-S09b)
            ("POST", "/api/channels/{channelId}/messages", chat_write),
            ("PUT", "/api/channels/{channelId}/messages/read", chat_write),
            ("POST", "/api/channels/{channelId}/typing", session),
            ("GET", "/api/clubs/{clubId}/chat-unread", chat_read),
            ("PATCH", "/api/messages/{messageId}", chat_write),
            ("DELETE", "/api/messages/{messageId}", chat_write),
            ("PUT", "/api/messages/{messageId}/reactions/{emoji}", chat_write),
            ("DELETE", "/api/messages/{messageId}/reactions/{emoji}", chat_write),
            // #597 A: finding people, profiles, pictures, Clubroom names, the 42-logins setting (admins)
            ("GET", "/api/users", profile),
            ("GET", "/api/users/{userId}", profile),
            ("PUT", "/api/me/profile", Access::Scope(Scope::ProfileWrite)),
            ("POST", "/api/me/welcome-seen", session),
            ("GET", "/api/me/picture", session),
            ("PUT", "/api/me/picture", session),
            ("POST", "/api/me/picture/upload", session),
            ("DELETE", "/api/me/picture/upload", session),
            ("GET", "/api/me/clubroom-name", session),
            ("PUT", "/api/me/clubroom-name", session),
            ("PUT", "/api/me/clubroom-name/forty-two-login", session),
            ("GET", "/api/users/by-login/{login}/profile", profile),
            ("GET", "/api/admin/settings/forty-two-logins", Access::Admin),
            ("PUT", "/api/admin/settings/forty-two-logins", Access::Admin),
            // #597 B1: tokens, the second factor, sign-in methods (the app's only)
            ("GET", "/api/me/tokens", Access::SessionOnly),
            ("POST", "/api/me/tokens", Access::SessionOnly),
            ("DELETE", "/api/me/tokens/{tokenId}", Access::SessionOnly),
            ("GET", "/api/me/two-factor", Access::SessionOnly),
            ("POST", "/api/me/two-factor", Access::SessionOnly),
            ("POST", "/api/me/two-factor/confirm", Access::SessionOnly),
            ("POST", "/api/me/two-factor/recovery-codes", Access::SessionOnly),
            ("DELETE", "/api/me/two-factor", Access::SessionOnly),
            ("GET", "/api/me/sign-in-methods", Access::SessionOnly),
            ("PUT", "/api/me/sign-in-methods/password", Access::SessionOnly),
            ("DELETE", "/api/me/sign-in-methods/password", Access::SessionOnly),
            // #1807: Settings › Security's sessions
            ("GET", "/api/me/sessions", Access::SessionOnly),
            ("DELETE", "/api/me/sessions/{id}", Access::SessionOnly),
            ("POST", "/api/me/sessions/log-out-others", Access::SessionOnly),
            // #597 C2: sign-in's own routes (behind BACKEND_RS_WHOAMI=rust-login)
            ("GET", "/api/me", Access::ScopeWhileChangingPassword(Scope::ProfileRead)),
            ("POST", "/api/me/update-card/dismiss", Access::SessionOnly), // #1236 RD-5, with C2's review
            ("POST", "/api/auth/login", Access::Public),
            ("GET", "/api/auth/two-factor", Access::Public),
            ("POST", "/api/auth/two-factor", Access::Public),
            ("GET", "/api/auth/csrf", Access::Public),
            ("POST", "/api/auth/logout", Access::Public),
            ("POST", "/api/me/confirm-identity", Access::SessionOnly),
            ("PUT", "/api/me/password", Access::SessionWhileChangingPassword),
            ("PUT", "/api/me/sign-in-methods/temporary-password", Access::SessionWhileChangingPassword),
            // #597 C3: the emailed links (with rust-login)
            ("POST", "/api/public/password-reset", Access::Public),
            ("POST", "/api/public/password-reset/confirm", Access::Public),
            ("GET", "/api/public/sign-in-link", Access::Public),
            ("GET", "/api/public/sign-in-link/preview", Access::Public),
            ("POST", "/api/public/sign-in-link", Access::Public),
            // #1806 (C4): confirming an email address, and the first admin's account step
            ("POST", "/api/me/email/confirmation", session),
            ("GET", "/api/public/email-confirmation", Access::Public),
            ("POST", "/api/public/email-confirmation", Access::Public),
            ("PUT", "/api/me/admin-setup", session),
            // #596 slice A: spaces and channels, the clubs area for tokens
            ("GET", "/api/clubs/{clubId}/spaces", read),
            ("POST", "/api/clubs/{clubId}/spaces", write),
            ("GET", "/api/clubs/{clubId}/archived-channels/{spaceSlug}/{channelSlug}", read),
            ("GET", "/api/clubs/{clubId}/busy", read),
            ("GET", "/api/spaces/{spaceId}", read),
            ("PATCH", "/api/spaces/{spaceId}", write),
            ("POST", "/api/spaces/{spaceId}/archive", write),
            ("POST", "/api/spaces/{spaceId}/channels", write),
            ("GET", "/api/channels/{channelId}", read),
            ("PATCH", "/api/channels/{channelId}", write),
            ("POST", "/api/channels/{channelId}/archive", write),
            // #596 slice C: roles and groups (the clubs area for tokens), campus groups (admins)
            ("GET", "/api/permissions", read),
            ("GET", "/api/clubs/{clubId}/roles", read),
            ("POST", "/api/clubs/{clubId}/roles", write),
            ("PATCH", "/api/clubs/{clubId}/roles/{roleId}", write),
            ("DELETE", "/api/clubs/{clubId}/roles/{roleId}", write),
            ("PUT", "/api/clubs/{clubId}/members/{userId}/roles", write),
            ("GET", "/api/clubs/{clubId}/groups", read),
            ("POST", "/api/clubs/{clubId}/groups", write),
            ("PATCH", "/api/clubs/{clubId}/groups/{groupId}", write),
            ("DELETE", "/api/clubs/{clubId}/groups/{groupId}", write),
            ("GET", "/api/clubs/{clubId}/groups/{groupId}/members", read),
            ("PUT", "/api/clubs/{clubId}/groups/{groupId}/members/{userId}", write),
            ("DELETE", "/api/clubs/{clubId}/groups/{groupId}/members/{userId}", write),
            ("GET", "/api/campus-groups", read),
            // #596 slice D: ownership (the clubs area for tokens), owner rescue (admins)
            ("POST", "/api/clubs/{clubId}/ownership-invitations", write),
            ("GET", "/api/clubs/{clubId}/ownership-invitations", read),
            ("GET", "/api/me/ownership-invitations", read),
            ("POST", "/api/ownership-invitations/{invitationId}/accept", write),
            ("POST", "/api/ownership-invitations/{invitationId}/decline", write),
            ("DELETE", "/api/ownership-invitations/{invitationId}", write),
            ("POST", "/api/clubs/{clubId}/owners/me/step-down", write),
            // #598 F4: invite links
            ("GET", "/api/clubs/{clubId}/invite-links", read),
            ("POST", "/api/clubs/{clubId}/invite-links", write),
            ("DELETE", "/api/clubs/{clubId}/invite-links/{linkId}", write),
            ("GET", "/api/invite-links/{token}", read),
            ("POST", "/api/invite-links/{token}/join", write),
            // #596 slice C: its administrators' routes
            ("POST", "/api/admin/campus-groups", Access::Admin),
            ("PATCH", "/api/admin/campus-groups/{groupId}", Access::Admin),
            ("DELETE", "/api/admin/campus-groups/{groupId}", Access::Admin),
            ("GET", "/api/admin/campus-groups/{groupId}/members", Access::Admin),
            ("PUT", "/api/admin/campus-groups/{groupId}/members/{userId}", Access::Admin),
            ("DELETE", "/api/admin/campus-groups/{groupId}/members/{userId}", Access::Admin),
            // #596 slice D: its administrators' routes
            ("POST", "/api/admin/clubs/{clubId}/owners", Access::Admin),
            ("DELETE", "/api/admin/clubs/{clubId}/owners/{userId}", Access::Admin),
            // support (#598 F2): Java's /api/support/** scopes, and "Can't log in" with no session
            ("POST", "/api/support/tickets", Access::Scope(Scope::SupportWrite)),
            ("GET", "/api/support/tickets", Access::Scope(Scope::SupportRead)),
            ("GET", "/api/support/tickets/{number}", Access::Scope(Scope::SupportRead)),
            ("POST", "/api/support/tickets/{number}/messages", Access::Scope(Scope::SupportWrite)),
            ("POST", "/api/public/support/cant-log-in", Access::Public),
            // #597 B1a: people, for administrators
            ("GET", "/api/admin/users", Access::Admin),
            ("POST", "/api/admin/users", Access::Admin),
            ("PATCH", "/api/admin/users/{userId}", Access::Admin),
            ("POST", "/api/admin/users/{userId}/restore-access", Access::Admin),
            ("POST", "/api/admin/users/{userId}/password", Access::Admin),
            ("DELETE", "/api/admin/users/{userId}/tokens", Access::Admin),
            ("DELETE", "/api/admin/users/{userId}/two-factor", Access::Admin),
        ]
    );
}

fn probe_event(admin: bool, body: &str) -> Request<Body> {
    via_nginx("POST", "/api/v2-probe/events", &session(admin))
        .header("cookie", "SESSION=s; XSRF-TOKEN=t-1")
        .header("x-xsrf-token", "t-1")
        .header("content-type", "application/json")
        .body(Body::from(body.to_owned()))
        .unwrap()
}

#[tokio::test]
async fn the_outbox_probe_is_for_administrators_and_checks_its_nonce() {
    let member = send(probe_event(false, r#"{"nonce":"n"}"#)).await;
    assert_eq!((member.status, member.body["code"].as_str()), (StatusCode::FORBIDDEN, Some("FORBIDDEN")));
    let empty = send(probe_event(true, r#"{"nonce":""}"#)).await;
    assert_eq!((empty.status, empty.body["code"].as_str()), (StatusCode::BAD_REQUEST, Some("PROBE_NONCE_INVALID")));
    // No database here: the row can't be written, and the answer says so without details.
    let down = send(probe_event(true, r#"{"nonce":"n"}"#)).await;
    assert_eq!((down.status, down.body["code"].as_str()), (StatusCode::INTERNAL_SERVER_ERROR, Some("INTERNAL_ERROR")));
}

/// With a database (`TEST_DATABASE_URL`): the probe writes `probe.ping` for Java in the outbox.
#[tokio::test]
async fn the_outbox_probe_writes_a_ping_for_java() {
    let Some(pool) = platform::testing::database().await else { return };
    let app = router(state(pool.clone()), &Roles::all(), None);
    let response = app.oneshot(probe_event(true, r#"{"nonce":"n-42"}"#)).await.unwrap();
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    let mut rows =
        platform::outbox::claim(&pool, platform::outbox::Target::Java, 10, Duration::from_secs(60)).await.unwrap();
    assert_eq!(rows.len(), 1);
    let row = rows.remove(0);
    assert_eq!((row.kind.as_str(), row.payload["nonce"].as_str()), ("probe.ping", Some("n-42")));
}

#[tokio::test]
async fn the_healthcheck_command_follows_readiness() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app()).await });
    let probe = |path: &'static str| {
        tokio::task::spawn_blocking(move || server::healthcheck::probe(addr, path, Duration::from_secs(2)))
    };
    assert!(probe("/health").await.unwrap(), "200 → healthy");
    assert!(!probe("/health/ready").await.unwrap(), "503 → unhealthy");
    let closed = std::net::SocketAddr::from(([127, 0, 0, 1], 1));
    assert!(!server::healthcheck::probe(closed, "/health", Duration::from_millis(200)));
}

/// A process with only these roles, without a database.
async fn as_role(args: &[&str], method: &str, path: &str) -> StatusCode {
    let config = platform::db::DbConfig::from_vars(|k| match k {
        "DB_PASSWORD" => Some("x".into()),
        "DB_PORT" => Some("1".into()),
        "DB_ACQUIRE_TIMEOUT_MS" => Some("100".into()),
        _ => None,
    })
    .unwrap();
    let roles = Roles::parse(args.iter().map(|a| (*a).to_owned())).unwrap();
    let app = router(state(platform::db::connect_lazy(&config)), &roles, None);
    let request = via_nginx(method, path, &session(false)).body(Body::empty()).unwrap();
    app.oneshot(request).await.unwrap().status()
}

#[tokio::test]
async fn each_role_serves_only_its_own_routes_and_every_role_its_health() {
    use StatusCode as S;
    for role in Role::ALL {
        assert_eq!(as_role(&["--role", role.as_str()], "GET", "/health").await, S::OK, "{role} has a health check");
    }
    assert_eq!(as_role(&["--role", "public"], "GET", "/api/v2-probe").await, S::OK);
    assert_eq!(as_role(&["--role", "public"], "GET", "/api/v2-probe/caller").await, S::NOT_FOUND, "no session routes");
    assert_eq!(as_role(&["--role", "api"], "GET", "/api/v2-probe").await, S::OK, "api is public's fallback");
    assert_eq!(as_role(&["--role", "api"], "GET", "/api/v2-probe/caller").await, S::OK);
    assert_eq!(as_role(&["--role", "worker"], "GET", "/api/v2-probe").await, S::NOT_FOUND);
    assert_eq!(as_role(&["--role", "gateway", "--role", "media"], "GET", "/api/v2-probe").await, S::NOT_FOUND);
}

/// No session is alive (the gateway's sessions, for a process that won't open a socket here).
struct NoSessions;

impl gateway::server::Sessions for NoSessions {
    fn knows(&self, _: &str) -> bool {
        false
    }

    fn alive<'a>(
        &'a self,
        handles: &'a [String],
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Vec<bool>, String>> + Send + 'a>> {
        Box::pin(async move { Ok(vec![false; handles.len()]) })
    }
}

#[tokio::test]
async fn ws_is_served_only_where_the_gateway_runs() {
    let config = platform::db::DbConfig::from_vars(|k| match k {
        "DB_PASSWORD" => Some("x".into()),
        "DB_PORT" => Some("1".into()),
        "DB_ACQUIRE_TIMEOUT_MS" => Some("100".into()),
        _ => None,
    })
    .unwrap();
    let pool = platform::db::connect_lazy(&config);
    let settings = gateway::server::Config {
        public_url: "https://club.invalid".to_owned(),
        recheck: Duration::ZERO,
        instance: "test".to_owned(),
        session_check: Duration::ZERO,
    };
    let live = gateway::server::Gateway::new(pool.clone(), settings, std::sync::Arc::new(NoSessions));
    let roles = Roles::parse(["--role", "gateway"].map(str::to_owned)).unwrap();
    let ws = |live: Option<&gateway::server::Gateway>| {
        let app = router(state(pool.clone()), &roles, live);
        let request = via_nginx("GET", "/ws", &session(false)).body(Body::empty()).unwrap();
        async move { app.oneshot(request).await.unwrap().status() }
    };
    // a plain GET isn't an upgrade: axum's WebSocket extractor answers it, so /ws is there
    let served = ws(Some(&live)).await;
    assert!(served.is_client_error() && served != StatusCode::NOT_FOUND, "{served}");
    assert_eq!(ws(None).await, StatusCode::NOT_FOUND, "no gateway, no /ws");
}

#[test]
fn public_routes_need_no_session_and_api_serves_them_too() {
    let public: Vec<_> = server::public().routes().to_vec();
    assert!(public.iter().all(|r| r.rule.access == Access::Public), "{public:?}");
    let api = server::api();
    assert!(public.iter().all(|r| api.routes().contains(r)), "api is public's fallback");
}
