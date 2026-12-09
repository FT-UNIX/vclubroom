//! No role calls another over HTTP (E61-S13, ARCHITECTURE.md §15): roles share PostgreSQL and Redis, and every role
//! links every crate, so a call into another area is a function call, never a request. This reads the area crates'
//! manifests and sources:
//! - no area depends on an HTTP or SMTP client (`platform::mail` is the way out for email) or on `server` (where
//!   roles are put together);
//! - no area reaches for another area's entry points, the ones `server` starts per role: its routes and its periodic
//!   tasks.

use std::fs;
use std::path::{Path, PathBuf};

fn areas() -> Vec<PathBuf> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../areas");
    let mut areas: Vec<PathBuf> =
        fs::read_dir(dir).expect("crates/areas").map(|e| e.expect("an entry").path()).filter(|p| p.is_dir()).collect();
    areas.sort();
    assert!(areas.len() >= 3, "the area crates: {areas:?}");
    areas
}

fn name(area: &Path) -> String {
    area.file_name().and_then(|n| n.to_str()).expect("a crate name").to_owned()
}

/// The `[dependencies]` table's crate names (not the dev-dependencies: tests may use anything).
fn dependencies(area: &Path) -> Vec<String> {
    let manifest = fs::read_to_string(area.join("Cargo.toml")).expect("Cargo.toml");
    let mut names = Vec::new();
    let mut inside = false;
    for line in manifest.lines().map(str::trim) {
        if line.starts_with('[') {
            inside = line == "[dependencies]";
        } else if inside && let Some((key, _)) = line.split_once('=') {
            names.push(key.trim().trim_end_matches(".workspace").to_owned());
        }
    }
    names
}

fn sources(dir: &Path, out: &mut Vec<(PathBuf, String)>) {
    for entry in fs::read_dir(dir).expect("a source directory") {
        let path = entry.expect("an entry").path();
        if path.is_dir() {
            sources(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push((path.clone(), fs::read_to_string(&path).expect("a source file")));
        }
    }
}

#[test]
fn no_area_has_an_http_client_or_depends_on_server() {
    for area in areas() {
        for dep in dependencies(&area) {
            assert!(
                !["reqwest", "hyper", "hyper-util", "ureq", "lettre", "server"].contains(&dep.as_str()),
                "{} depends on {dep}: roles never call each other over HTTP, and areas never depend on server",
                name(&area)
            );
        }
    }
}

#[test]
fn no_area_calls_another_areas_role_entry_points() {
    let areas = areas();
    for area in &areas {
        let mut files = Vec::new();
        sources(&area.join("src"), &mut files);
        for other in areas.iter().filter(|o| *o != area) {
            let other = name(other);
            for (path, text) in &files {
                for entry in ["::routes(", "::public_routes("] {
                    assert!(!text.contains(&format!("{other}{entry}")), "{}: calls {other}{entry}", path.display());
                }
                let periodic = text.lines().any(|l| l.contains(&format!("{other}::")) && l.contains("_periodically("));
                assert!(!periodic, "{}: runs one of {other}'s periodic tasks", path.display());
            }
        }
    }
}
