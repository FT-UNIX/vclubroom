//! The API's documentation without Java (#1766, U-328 B): `/v3/api-docs` and `/v3/api-docs.yaml`, which
//! `/developers/api` reads and offers for download. The document is the saved description of the API
//! (`routes/java-openapi.json`, Java's paths, schemas and areas), published as Java's production profile did: without
//! the admin endpoints, and with the introduction and the rate limits. After Java is off, the contract scenarios'
//! schema checks and the route inventory keep the file true to what's served.

use std::sync::OnceLock;

use axum::http::header;
use axum::response::IntoResponse;
use platform::http::ApiRoutes;
use platform::rate_limit::{Limit, Limits};
use platform::state::AppState;
use serde_json::{Map, Value, json};

/// The saved description: Java's document, kept in step by its snapshot test while Java runs.
const SAVED: &str = include_str!("../../../../routes/java-openapi.json");

/// What isn't published: the admin endpoints (Java's `springdoc.paths-to-exclude` in production).
const UNPUBLISHED: &str = "/api/admin/";

/// Java's `OpenApiConfig` introduction, word for word.
const INTRODUCTION: &str =
    "The REST API of Clubroom, the 42 clubs platform. Endpoints under `/api/public` need no login.
The others use the session of someone logged in to the app: the `SESSION` cookie, and for any change the
`X-XSRF-TOKEN` header echoing the `XSRF-TOKEN` cookie (first `GET /api/auth/csrf`). Logged in to the app in this
browser, **Try it out** works as you. Errors are RFC 9457 problem details with a stable `code`.

Scripts and apps use a token instead (E20): `Authorization: Bearer vcr_pat_…`, created in Settings › Developer
tokens, with neither cookie nor CSRF. Each endpoint names the scope a token needs: its area, `:read` for GET,
`:write` for changes.

Apps that people sign in to are registered in Settings › Your apps, and use OAuth 2's authorization code with
PKCE (`S256`): send people to `/oauth2/authorize` with the scopes the app needs; they log in and consent; the
app exchanges the code at `/oauth2/token`. Their access tokens last an hour and are sent like personal ones.
Confidential apps also get a refresh token, valid 30 days and replaced at each use, and can revoke tokens at
`/oauth2/revoke`. The server describes itself at `/.well-known/oauth-authorization-server`.";

/// The document as published, with the limits this server applies.
///
/// # Panics
/// When `routes/java-openapi.json`, built in, isn't JSON (its unit tests read it first).
#[must_use]
pub fn document(limits: &Limits) -> Value {
    let mut doc: Value = serde_json::from_str(SAVED).expect("routes/java-openapi.json is JSON");
    if let Some(paths) = doc.get_mut("paths").and_then(Value::as_object_mut) {
        paths.retain(|path, _| !path.starts_with(UNPUBLISHED));
    }
    keep_reachable_schemas(&mut doc);
    doc["info"] = json!({
        "title": "Clubroom App API",
        "version": "v1",
        "description": format!("{INTRODUCTION}\n\n{}", rate_limits(limits)),
    });
    doc
}

/// Where a schema reference points.
const SCHEMA_REF: &str = "#/components/schemas/";

/// Keeps only the schemas the published paths use, directly or through other schemas: an admin endpoint's types
/// (`AdminUserView`, `OpsReport`…) leave with it, as from Java's production document.
fn keep_reachable_schemas(doc: &mut Value) {
    let mut wanted = std::collections::BTreeSet::new();
    let mut todo = Vec::new();
    refs(&doc["paths"], &mut todo);
    while let Some(name) = todo.pop() {
        if wanted.insert(name.clone()) {
            refs(&doc["components"]["schemas"][&name], &mut todo);
        }
    }
    if let Some(schemas) = doc.pointer_mut("/components/schemas").and_then(Value::as_object_mut) {
        schemas.retain(|name, _| wanted.contains(name));
    }
}

/// The schema names a value refers to (`"$ref": "#/components/schemas/X"`), at any depth.
fn refs(value: &Value, into: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            for (key, inner) in map {
                match (key.as_str(), inner) {
                    ("$ref", Value::String(target)) => {
                        if let Some(name) = target.strip_prefix(SCHEMA_REF) {
                            into.push(name.to_owned());
                        }
                    }
                    _ => refs(inner, into),
                }
            }
        }
        Value::Array(items) => items.iter().for_each(|inner| refs(inner, into)),
        _ => {}
    }
}

/// Java's paragraph on the limits (E20-S03), from the ones applied here: `/api/public` is the Rust backend's per-address
/// limit, the one its public routes use.
fn rate_limits(l: &Limits) -> String {
    format!(
        "**Rate limits.** Each token may make {}; its changes (POST, PUT, PATCH, DELETE) {}; all the tokens of one \
         person together {}. Without logging in, `/api/public` allows {} per IP. Limited responses say where you \
         stand: `RateLimit-Limit`, `RateLimit-Remaining`, and `RateLimit-Reset` (seconds until full). Past a limit: \
         `429`, code `RATE_LIMITED`, and `Retry-After` in seconds. Signed-in browser sessions (the app) have their own \
         limits on changes: {} in general, chat messages {}, reports {}.",
        bucket(l.token),
        bucket(l.token_writes),
        bucket(l.user),
        bucket(l.public),
        bucket(l.session_writes),
        bucket(l.chat_messages),
        bucket(l.reports),
    )
}

fn bucket(l: Limit) -> String {
    format!("{} requests at once, refilled at {} an hour", l.burst, l.per_hour)
}

/// YAML for a JSON value, as springdoc's `.yaml` download: block mappings and sequences, every string (keys too)
/// double-quoted with JSON's escapes, which YAML reads the same, so no word ("on", "yes", "null") or leading "-" or
/// ":" can be taken for anything else.
#[must_use]
pub fn yaml(value: &Value) -> String {
    let mut out = String::new();
    match value {
        Value::Object(map) if !map.is_empty() => mapping(&mut out, map, 0),
        Value::Array(items) if !items.is_empty() => sequence(&mut out, items, 0),
        other => {
            out.push_str(&scalar(other));
            out.push('\n');
        }
    }
    out
}

fn mapping(out: &mut String, map: &Map<String, Value>, indent: usize) {
    for (key, value) in map {
        out.push_str(&" ".repeat(indent));
        out.push_str(&Value::String(key.clone()).to_string());
        out.push(':');
        nested(out, value, indent);
    }
}

fn sequence(out: &mut String, items: &[Value], indent: usize) {
    for value in items {
        out.push_str(&" ".repeat(indent));
        out.push('-');
        nested(out, value, indent);
    }
}

/// After "key:" or "-": a scalar or an empty collection on the line, else the collection below, two spaces in.
fn nested(out: &mut String, value: &Value, indent: usize) {
    match value {
        Value::Object(map) if !map.is_empty() => {
            out.push('\n');
            mapping(out, map, indent + 2);
        }
        Value::Array(items) if !items.is_empty() => {
            out.push('\n');
            sequence(out, items, indent + 2);
        }
        other => {
            out.push(' ');
            out.push_str(&scalar(other));
            out.push('\n');
        }
    }
}

/// A scalar, or an empty collection in flow style. JSON's text is valid YAML for each.
fn scalar(value: &Value) -> String {
    match value {
        Value::Object(_) => "{}".to_owned(),
        Value::Array(_) => "[]".to_owned(),
        other => other.to_string(),
    }
}

/// Both forms, made once: the document doesn't change while the process runs.
fn published() -> &'static (String, String) {
    static ONCE: OnceLock<(String, String)> = OnceLock::new();
    ONCE.get_or_init(|| {
        let limits = Limits::from_vars(|name| std::env::var(name).ok()).unwrap_or_default();
        let doc = document(&limits);
        (doc.to_string(), yaml(&doc))
    })
}

async fn json_route() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "application/json")], published().0.as_str())
}

async fn yaml_route() -> impl IntoResponse {
    // springdoc's type for it
    ([(header::CONTENT_TYPE, "application/vnd.oai.openapi")], published().1.as_str())
}

/// The documentation's routes, public (the same for everyone; nginx caches them a moment). Outside `/api/`, as
/// springdoc's were.
pub fn routes() -> ApiRoutes<AppState> {
    ApiRoutes::new().public_file("/v3/api-docs", "/v3/api-docs", json_route).public_file(
        "/v3/api-docs.yaml",
        "/v3/api-docs.yaml",
        yaml_route,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_admin_endpoints_are_never_published() {
        let doc = document(&Limits::default());
        let paths = doc["paths"].as_object().expect("paths");
        assert!(paths.len() > 100, "the API is there: {}", paths.len());
        let admin: Vec<&String> = paths.keys().filter(|p| p.starts_with("/api/admin")).collect();
        assert!(admin.is_empty(), "{admin:?}");
        let saved: Value = serde_json::from_str(SAVED).unwrap();
        assert!(saved["paths"].as_object().unwrap().keys().any(|p| p.starts_with(UNPUBLISHED)), "the file has them");
    }

    /// An admin endpoint's types leave with it, and every reference left still resolves.
    #[test]
    fn only_the_published_paths_schemas_are_published() {
        let saved: Value = serde_json::from_str(SAVED).unwrap();
        let doc = document(&Limits::default());
        let schemas = doc["components"]["schemas"].as_object().expect("schemas");
        for admin in ["AdminUserView", "OpsReport", "AuditEntry", "MergePreview", "UpdateUserRequest"] {
            assert!(saved["components"]["schemas"].get(admin).is_some(), "the file has {admin}");
            assert!(!schemas.contains_key(admin), "{admin} is published");
        }
        assert!(schemas.len() > 200, "the API's own are there: {}", schemas.len());
        let mut used = Vec::new();
        refs(&doc, &mut used);
        let dangling: Vec<&String> = used.iter().filter(|name| !schemas.contains_key(name.as_str())).collect();
        assert!(dangling.is_empty(), "{dangling:?}");
        let unused: Vec<&String> = schemas.keys().filter(|name| !used.contains(name)).collect();
        assert!(unused.is_empty(), "nothing unreachable stays: {unused:?}");
    }

    #[test]
    fn it_says_what_it_is_and_the_limits_applied_here() {
        let limits = Limits { token: Limit { burst: 7, per_hour: 70 }, ..Limits::default() };
        let doc = document(&limits);
        assert_eq!(
            (doc["info"]["title"].as_str(), doc["info"]["version"].as_str()),
            (Some("Clubroom App API"), Some("v1"))
        );
        let words = doc["info"]["description"].as_str().unwrap();
        assert!(words.starts_with("The REST API of Clubroom, the 42 clubs platform."));
        assert!(words.contains("Each token may make 7 requests at once, refilled at 70 an hour;"), "{words}");
        assert!(
            words.contains("`/api/public` allows 600 requests at once, refilled at 36000 an hour per IP"),
            "{words}"
        );
    }

    /// The YAML reads back as the very same document, with a real parser, edge cases included.
    #[test]
    fn the_yaml_is_the_json() {
        let doc = document(&Limits::default());
        let back: Value = yaml_serde::from_str(&yaml(&doc)).expect("valid YAML");
        assert_eq!(back, doc);
        let tricky = json!({
            "on": "yes", "no": null, "true": false, "- dash": ": colon", "#": "# hash", "multi": "line 1\nline 2\n  indented",
            "quote": "say \"hi\" \\ back", "empty": {}, "none": [], "nested": [[1, 2.5, -3], {"a": [{}]}, "", "~", "1e3"],
            "unicode": "Clubroom › “quoted” ✓", "tab": "a\tb", "control": "\u{1}", "": "empty key",
        });
        let back: Value = yaml_serde::from_str(&yaml(&tricky)).expect("valid YAML");
        assert_eq!(back, tricky);
        for scalar in [json!("only"), json!(3), json!(null), json!([]), json!({})] {
            assert_eq!(yaml_serde::from_str::<Value>(&yaml(&scalar)).unwrap(), scalar);
        }
    }
}
