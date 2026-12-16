//! The route inventory's checks (ARCHITECTURE.md §13): every route Java serves is accounted for in routes.toml, and
//! routes.toml, the Rust router and nginx agree on which backend serves what. No stack needed.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Inventory {
    route: Vec<Entry>,
    extra: Vec<Entry>,
    rust_only: Vec<Entry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    method: String,
    path: String,
    served: Served,
    #[serde(rename = "crate")]
    #[allow(dead_code, reason = "documentation for people; parsing checks it's there")]
    crate_name: String,
    role: Role,
    java: Option<String>,
    #[allow(dead_code, reason = "documentation for people")]
    note: Option<String>,
    approved: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Served {
    Java,
    Rust,
    Removed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    Api,
    Gateway,
    Worker,
    Media,
    Public,
}

fn repo(relative: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..").join(relative);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn inventory() -> Inventory {
    toml::from_str(&repo("backend-rs/routes.toml")).expect("routes.toml parses")
}

type Op = (String, String);

#[test]
fn every_java_operation_has_exactly_one_entry() {
    let inv = inventory();
    let snapshot: serde_json::Value = serde_json::from_str(contract::schema::JAVA_OPENAPI).unwrap();
    let mut java: BTreeSet<Op> = BTreeSet::new();
    for (path, item) in snapshot["paths"].as_object().unwrap() {
        for method in item.as_object().unwrap().keys() {
            java.insert((method.to_uppercase(), path.clone()));
        }
    }
    let mut seen: BTreeMap<Op, usize> = BTreeMap::new();
    for e in inv.route.iter().chain(&inv.extra).chain(&inv.rust_only) {
        *seen.entry((e.method.clone(), e.path.clone())).or_default() += 1;
    }
    let twice: Vec<_> = seen.iter().filter(|(_, n)| **n > 1).map(|(op, _)| op).collect();
    assert!(twice.is_empty(), "listed more than once in routes.toml: {twice:?}");

    let listed: BTreeSet<Op> = inv.route.iter().map(|e| (e.method.clone(), e.path.clone())).collect();
    let missing: Vec<_> = java.difference(&listed).collect();
    assert!(
        missing.is_empty(),
        "Java serves these, and routes.toml's `route` list doesn't have them. Add each as served = \"java\", with \
         its crate and role (ARCHITECTURE.md Appendix A):\n{missing:#?}"
    );
    let gone: Vec<_> = listed.difference(&java).collect();
    assert!(
        gone.is_empty(),
        "routes.toml's `route` list has these, and Java's document doesn't. If Java dropped them on purpose, remove \
         them here; if they moved to Rust, they stay (Java's document keeps them until S12):\n{gone:#?}"
    );
}

#[test]
fn removed_routes_name_the_owners_approval() {
    let inv = inventory();
    for e in inv.route.iter().chain(&inv.extra) {
        if e.served == Served::Removed {
            let approval = e.approved.as_deref().unwrap_or("");
            assert!(
                approval.contains(", 20"),
                "{} {} is removed without the owner's approval and its date (approved = \"<who>, <date>\")",
                e.method,
                e.path
            );
        } else {
            assert!(e.approved.is_none(), "{} {}: `approved` is only for removed routes", e.method, e.path);
        }
    }
    for e in &inv.rust_only {
        assert_eq!(e.served, Served::Rust, "{} {}: a rust_only route is served by Rust", e.method, e.path);
        assert!(e.java.is_none(), "{} {}: a rust_only route has no Java class", e.method, e.path);
    }
    for e in inv.route.iter().chain(&inv.extra) {
        assert!(e.java.is_some(), "{} {}: name the Java class that serves it", e.method, e.path);
    }
}

#[test]
fn rust_entries_are_exactly_the_routes_rust_registers() {
    let inv = inventory();
    let api = server::api();
    // Parameter names aren't part of the contract, and axum takes one name per segment for every method (Java's
    // PUT /moderators/{login} and DELETE /moderators/{userId} are one route there): compared with names blanked.
    let registered: BTreeSet<Op> = api.routes().iter().map(|r| (r.method.to_string(), unnamed(r.path))).collect();
    let marked: BTreeSet<Op> = inv
        .route
        .iter()
        .chain(&inv.extra)
        .chain(&inv.rust_only)
        .filter(|e| e.served == Served::Rust && e.role != Role::Gateway) // the gateway's own router (F5b): /ws
        .map(|e| (e.method.clone(), unnamed(&e.path)))
        .collect();
    let unmarked: Vec<_> = registered.difference(&marked).collect();
    assert!(unmarked.is_empty(), "registered in ApiRoutes but not served = \"rust\" in routes.toml: {unmarked:?}");
    let unregistered: Vec<_> = marked.difference(&registered).collect();
    assert!(
        unregistered.is_empty(),
        "served = \"rust\" in routes.toml but not registered in ApiRoutes: {unregistered:?}"
    );
}

/// A path with its parameters' names left out: `/api/goals/{}`.
fn unnamed(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    let mut inside = false;
    for ch in path.chars() {
        match ch {
            '{' => {
                inside = true;
                out.push('{');
            }
            '}' => {
                inside = false;
                out.push('}');
            }
            _ if inside => {}
            _ => out.push(ch),
        }
    }
    out
}

/// Where an nginx location sends a request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Target {
    /// Java, or anything that isn't the Rust backend.
    Elsewhere,
    /// The Rust backend's `public` role, without asking who is calling (`backend-rs-public.conf`).
    RustPublic,
    /// The Rust backend's `api` role, after the sign-in bridge (`backend-rs-auth.conf`).
    RustApi,
    /// The Rust gateway (#598 F5b): `snippets/ws.conf`, which the entrypoint writes from `ws/rust.conf` unless
    /// `BACKEND_RS_WS=java` (the rollback).
    RustGateway,
}

/// nginx's locations in default.conf, and where each goes: exact (`=`), prefix (`^~` stops the regex search), and
/// regex (`~`, in the file's order).
struct Locations {
    exact: BTreeMap<String, Target>,
    prefix: Vec<(String, bool, Target)>,
    regex: Vec<(regex::Regex, Target)>,
}

impl Locations {
    fn parse(conf: &str) -> Self {
        let mut exact = BTreeMap::new();
        let mut prefix = Vec::new();
        let mut regex = Vec::new();
        let mut rest_of_file = conf;
        while let Some(at) = rest_of_file.find("location ") {
            let line_start = rest_of_file[..at].rfind('\n').map_or(0, |i| i + 1);
            let starts_line = rest_of_file[line_start..at].trim().is_empty();
            let rest = &rest_of_file[at + "location ".len()..];
            rest_of_file = rest;
            if !starts_line {
                continue;
            }
            let Some((head, after)) = rest.split_once('{') else { continue };
            // The block, to its matching brace: a location may span lines.
            let mut depth = 1;
            let end = after
                .char_indices()
                .find(|(_, c)| {
                    match c {
                        '{' => depth += 1,
                        '}' => depth -= 1,
                        _ => {}
                    }
                    depth == 0
                })
                .map_or(after.len(), |(i, _)| i);
            let body = &after[..end];
            let line = format!("location {head}{{{}", body.lines().next().unwrap_or(""));
            let target = if body.trim_start().starts_with("internal;") {
                Target::Elsewhere // a subrequest of nginx's own (#597 C1: /_vc/whoami may ask Rust), never a route
            } else if body.contains("backend-rs-public.conf") {
                Target::RustPublic
            } else if body.contains("snippets/ws.conf") {
                Target::RustGateway
            } else if body.contains("backend-rs-auth.conf")
                || body.contains("backend-rs-login.conf")
                || body.contains("backend-rs-login-open.conf")
            {
                // #597 C2: backend-rs-login.conf is Rust's with BACKEND_RS_WHOAMI=rust-login (production's aim)
                Target::RustApi
            } else {
                assert!(!body.contains("backend_rs"), "a location reaches the Rust backend without a snippet: {line}");
                Target::Elsewhere
            };
            let words: Vec<&str> = head.split_whitespace().collect();
            match words.as_slice() {
                ["=", path] => {
                    exact.insert((*path).to_owned(), target);
                }
                ["^~", path] => prefix.push(((*path).to_owned(), true, target)),
                [path] if path.starts_with('/') => prefix.push(((*path).to_owned(), false, target)),
                ["~", pattern] => {
                    let pattern = regex::Regex::new(pattern).unwrap_or_else(|e| panic!("{line}: {e}"));
                    regex.push((pattern, target));
                }
                [modifier, ..] if modifier.starts_with('~') => {
                    assert_eq!(
                        target,
                        Target::Elsewhere,
                        "only case-sensitive regex locations (`~`) go to Rust: {line}"
                    );
                }
                _ => {}
            }
        }
        Self { exact, prefix, regex }
    }

    /// Where a request for this path goes, as nginx decides: an exact location; else the longest prefix if it's
    /// `^~`; else the first regex that matches; else that longest prefix.
    fn target(&self, path: &str) -> Target {
        if let Some(target) = self.exact.get(path) {
            return *target;
        }
        let longest =
            self.prefix.iter().filter(|(p, _, _)| path.starts_with(p.as_str())).max_by_key(|(p, _, _)| p.len());
        if let Some((_, true, target)) = longest {
            return *target;
        }
        self.regex
            .iter()
            .find(|(r, _)| r.is_match(path))
            .map(|(_, t)| *t)
            .or(longest.map(|(_, _, t)| *t))
            .unwrap_or(Target::Elsewhere)
    }

    fn to_rust(&self, path: &str) -> bool {
        self.target(path) != Target::Elsewhere
    }
}

#[test]
fn locations_are_chosen_in_nginx_s_order() {
    let conf = "location /api/ { proxy_pass http://backend; }\n\
        location ^~ /api/stop/ { proxy_pass http://backend; }\n\
        location = /api/exact { include /etc/nginx/snippets/backend-rs-auth.conf; }\n\
        location ~ ^/api/(stop/)?[^/]+/goals$ { include /etc/nginx/snippets/backend-rs-auth.conf; }\n";
    let nginx = Locations::parse(conf);
    assert_eq!(nginx.target("/api/exact"), Target::RustApi);
    assert_eq!(nginx.target("/api/c1/goals"), Target::RustApi, "a regex beats a plain prefix");
    assert_eq!(nginx.target("/api/c1/goals/x"), Target::Elsewhere);
    assert_eq!(nginx.target("/api/stop/c1/goals"), Target::Elsewhere, "^~ stops the regex search");
}

/// A concrete path for a template: each `{name}` becomes a sample segment.
fn sample(template: &str) -> String {
    let mut out = String::new();
    let mut in_param = false;
    for c in template.chars() {
        match c {
            '{' => {
                in_param = true;
                out.push_str("sample1");
            }
            '}' => in_param = false,
            _ if in_param => {}
            _ => out.push(c),
        }
    }
    out
}

#[test]
fn nginx_sends_rust_routes_to_rust_and_no_others() {
    let inv = inventory();
    let nginx = Locations::parse(&repo("frontend/nginx/default.conf"));
    let mut wrong = Vec::new();
    for e in inv.route.iter().chain(&inv.extra).chain(&inv.rust_only) {
        let to_rust = nginx.to_rust(&sample(&e.path));
        match e.served {
            Served::Rust if !to_rust => {
                wrong.push(format!("{} {}: served by Rust, but nginx sends it elsewhere", e.method, e.path));
            }
            Served::Java if to_rust => {
                wrong.push(format!("{} {}: served by Java, but nginx sends it to Rust", e.method, e.path));
            }
            _ => {}
        }
    }
    assert!(wrong.is_empty(), "frontend/nginx/default.conf and routes.toml disagree:\n{}", wrong.join("\n"));
}

/// Each ported route lands in its process (ARCHITECTURE.md §15): routes.toml's role, the router of that role, and
/// nginx's snippet agree. `public` routes are registered in `server::public()` and reach it without the sign-in
/// bridge; `api` routes only in `server::api()`, after the bridge.
#[test]
fn ported_routes_land_in_their_role() {
    let inv = inventory();
    let nginx = Locations::parse(&repo("frontend/nginx/default.conf"));
    let public: BTreeSet<Op> =
        server::public().routes().iter().map(|r| (r.method.to_string(), r.path.to_owned())).collect();
    let mut wrong = Vec::new();
    for e in inv.route.iter().chain(&inv.extra).chain(&inv.rust_only).filter(|e| e.served == Served::Rust) {
        let in_public = public.contains(&(e.method.clone(), e.path.clone()));
        let target = nginx.target(&sample(&e.path));
        let fine = match e.role {
            Role::Public => in_public && target == Target::RustPublic,
            Role::Api => !in_public && target == Target::RustApi,
            Role::Gateway => !in_public && target == Target::RustGateway,
            Role::Worker | Role::Media => false,
        };
        if !fine {
            wrong.push(format!(
                "{} {}: role {:?}, in server::public(): {in_public}, nginx: {target:?}",
                e.method, e.path, e.role
            ));
        }
    }
    assert!(wrong.is_empty(), "routes.toml's role, the routers and nginx disagree:\n{}", wrong.join("\n"));
    // RustGateway's premise: ws.conf is the gateway's by default, and only the rollback's switch makes it Java's.
    assert!(repo("frontend/nginx/ws/rust.conf").contains("proxy_pass http://backend_rs_gateway;"));
    assert!(repo("frontend/nginx/entrypoint/15-backend-rs.envsh").contains("ws=${BACKEND_RS_WS:-rust}"));
}

#[test]
fn counts_for_the_job_summary() {
    let inv = inventory();
    let count = |s: Served| inv.route.iter().chain(&inv.extra).filter(|e| e.served == s).count();
    let line = format!(
        "| Routes | {} on Java, {} ported to Rust, {} removed, {} new in Rust |",
        count(Served::Java),
        count(Served::Rust),
        count(Served::Removed),
        inv.rust_only.len()
    );
    println!("{line}");
    if let Ok(summary) = std::env::var("GITHUB_STEP_SUMMARY") {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().append(true).open(summary) {
            let _ = writeln!(f, "\n| Route inventory | |\n|---|---|\n{line}");
        }
    }
}
