//! Test support (the `testing` feature, for every crate's tests; never in the binary).
//!
//! [`database`] gives a test its own PostgreSQL database, migrated by the Java backend's Flyway files exactly as
//! production is (ARCHITECTURE.md §11), on the server `TEST_DATABASE_URL` names. Without it the test skips itself, as
//! the Redis tests do without `TEST_REDIS_URL`; CI sets both. Each test's database is dropped when the test's thread
//! ends, passed or failed, and the first test of a run sweeps away whatever an earlier run left behind (a killed one)
//! once it's an hour old: a local server kept 2128 of them (23 GB) before.
//!
//! `#[sqlx::test]` isn't used: it reads `DATABASE_URL`, which also switches the query macros to online mode, and it
//! needs sqlx's migrator, several times slower than one script for Flyway's ~100 files.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use sqlx::postgres::PgPoolOptions;
use sqlx::{AssertSqlSafe, Connection, PgConnection, PgPool, SqlSafeStr};

/// The Java backend's migrations: `<module>/V<version>__<name>.sql`, plain SQL, versions unique across modules.
pub const FLYWAY_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../backend/src/main/resources/db/migration");

/// One Flyway migration.
#[derive(Debug, Clone)]
pub struct FlywayFile {
    pub version: i64,
    pub name: String,
    pub sql: String,
}

/// Flyway's files, in version order.
pub static FLYWAY: LazyLock<Vec<FlywayFile>> =
    LazyLock::new(|| flyway_files(Path::new(FLYWAY_DIR)).expect("Flyway's migrations"));

/// Every `V<version>__<name>.sql` under `dir`, at any depth, in version order.
///
/// # Errors
/// A file that can't be read, or a name that isn't Flyway's versioned form.
pub fn flyway_files(dir: &Path) -> Result<Vec<FlywayFile>, String> {
    let mut paths = Vec::new();
    collect(dir, &mut paths)?;
    let mut files = Vec::new();
    for path in paths {
        let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        let Some(stem) = file_name.strip_prefix('V').and_then(|n| n.strip_suffix(".sql")) else { continue };
        let (version, name) =
            stem.split_once("__").ok_or_else(|| format!("{}: not V<version>__<name>.sql", path.display()))?;
        let version: i64 = version.parse().map_err(|_| format!("{}: the version isn't a number", path.display()))?;
        let sql = std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        files.push(FlywayFile { version, name: name.to_owned(), sql });
    }
    files.sort_by_key(|f| f.version);
    Ok(files)
}

/// All of them as one script, each in its own transaction as Flyway runs them: one round trip, which is several
/// times faster than a migration tool's statement-by-statement run.
#[must_use]
pub fn flyway_script() -> String {
    use std::fmt::Write as _;
    FLYWAY.iter().fold(String::new(), |mut script, f| {
        let _ = write!(script, "-- V{}__{}\nBEGIN;\n{}\nCOMMIT;\n", f.version, f.name, f.sql);
        script
    })
}

fn collect(dir: &Path, files: &mut Vec<PathBuf>) -> Result<(), String> {
    for entry in std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if path.is_dir() {
            collect(&path, files)?;
        } else {
            files.push(path);
        }
    }
    Ok(())
}

/// A fresh database migrated by Flyway's files, or `None` (skip the test) without `TEST_DATABASE_URL`. The first
/// call in a test binary migrates a template database; every test then gets a copy of it (`CREATE DATABASE … TEMPLATE`),
/// which takes milliseconds instead of a migration run.
///
/// # Panics
/// When the server can't be reached or a migration fails: a broken setup, never a skip.
pub async fn database() -> Option<PgPool> {
    let server = std::env::var("TEST_DATABASE_URL").ok().filter(|u| !u.is_empty())?;
    let template = TEMPLATE.get_or_init(|| migrated_template(&server)).await;
    let name = format!("vcr_test_{}", uuid::Uuid::now_v7().simple());
    execute(&server, &format!("CREATE DATABASE {name} TEMPLATE {template}")).await;
    MINE.with(|mine| mine.0.borrow_mut().push((server.clone(), name.clone())));
    Some(
        PgPoolOptions::new()
            .max_connections(5)
            .connect(&with_database(&server, &name))
            .await
            .expect("the test database"),
    )
}

static TEMPLATE: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();

thread_local! {
    /// The databases this thread's tests made, dropped when the thread ends: libtest runs each test on its own thread,
    /// and a thread's locals are dropped as it ends, after a panic too.
    static MINE: Mine = const { Mine(std::cell::RefCell::new(Vec::new())) };
}

/// (server, database) pairs to drop.
struct Mine(std::cell::RefCell<Vec<(String, String)>>);

impl Drop for Mine {
    fn drop(&mut self) {
        let mine = std::mem::take(self.0.get_mut());
        if mine.is_empty() {
            return;
        }
        // The test's runtime is gone by now: a small one of its own, on its own thread. FORCE: the test's pool may still
        // hold connections the server hasn't seen close.
        let dropped = std::thread::spawn(move || {
            let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return };
            runtime.block_on(async {
                for (server, name) in mine {
                    if let Ok(mut admin) = PgConnection::connect(&server).await {
                        let sql = format!("DROP DATABASE IF EXISTS {name} WITH (FORCE)");
                        let _ = sqlx::raw_sql(AssertSqlSafe(sql).into_sql_str()).execute(&mut admin).await;
                        admin.close().await.ok();
                    }
                }
            });
        });
        let _ = dropped.join();
    }
}

/// What earlier runs left behind (a run killed before its threads ended, or a test binary's template): test databases
/// an hour old and templates six hours old, with nobody connected. Best effort: a server that won't say how old they are (a
/// login without `pg_stat_file`'s rights) keeps them.
async fn sweep(server: &str) {
    let Ok(mut admin) = PgConnection::connect(server).await else { return };
    let old: Vec<String> = sqlx::query_scalar(
        "SELECT d.datname FROM pg_database d
         WHERE NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.datname = d.datname)
           AND ((d.datname LIKE 'vcr\\_test\\_%'
                 AND (pg_stat_file('base/' || d.oid || '/PG_VERSION')).modification < now() - interval '1 hour')
             OR (d.datname LIKE 'vcr\\_template\\_%'   -- a long run elsewhere may still copy its template
                 AND (pg_stat_file('base/' || d.oid || '/PG_VERSION')).modification < now() - interval '6 hours'))",
    )
    .fetch_all(&mut admin)
    .await
    .unwrap_or_default();
    for name in old {
        let sql = format!("DROP DATABASE IF EXISTS \"{name}\"");
        let _ = sqlx::raw_sql(AssertSqlSafe(sql).into_sql_str()).execute(&mut admin).await;
    }
    admin.close().await.ok();
}

async fn migrated_template(server: &str) -> String {
    sweep(server).await;
    let name = format!("vcr_template_{}", uuid::Uuid::now_v7().simple());
    execute(server, &format!("CREATE DATABASE {name}")).await;
    let mut conn = PgConnection::connect(&with_database(server, &name)).await.expect("the template database");
    sqlx::raw_sql(AssertSqlSafe(flyway_script()).into_sql_str())
        .execute(&mut conn)
        .await
        .expect("Flyway's migrations apply");
    conn.close().await.ok(); // a template can't have connections while it's copied
    name
}

async fn execute(server: &str, sql: &str) {
    let mut admin = PgConnection::connect(server).await.expect("TEST_DATABASE_URL answers");
    sqlx::raw_sql(AssertSqlSafe(sql.to_owned()).into_sql_str())
        .execute(&mut admin)
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
    admin.close().await.ok();
}

fn with_database(server: &str, name: &str) -> String {
    match server.rsplit_once('/') {
        Some((base, _)) => format!("{base}/{name}"),
        None => panic!("TEST_DATABASE_URL ends with a database name"),
    }
}

/// A connection to the Redis `TEST_REDIS_URL` names (CI's service container), or None: the test skips itself.
///
/// # Panics
/// When `TEST_REDIS_URL` is set to something that isn't a Redis that answers.
pub async fn redis() -> Option<crate::kv::ConnectionManager> {
    let url = std::env::var("TEST_REDIS_URL").ok().filter(|u| !u.is_empty())?;
    let client = redis::Client::open(url.as_str()).expect("TEST_REDIS_URL is a Redis URL");
    Some(crate::kv::ConnectionManager::new(client).await.expect("the test Redis answers"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_flyway_file_is_read_in_version_order() {
        assert!(FLYWAY.len() > 50, "{}", FLYWAY.len());
        assert!(FLYWAY.windows(2).all(|w| w[0].version < w[1].version), "versions are unique and sorted");
        assert!(FLYWAY.iter().any(|f| f.name == "outbox"));
    }

    /// A test's database goes when its thread ends, a failed test's too. Skipped without `TEST_DATABASE_URL`.
    #[test]
    fn a_tests_database_is_dropped_when_its_thread_ends() {
        let Ok(server) = std::env::var("TEST_DATABASE_URL") else { return };
        let made = |fail: bool| {
            std::thread::spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
                let name: String = runtime.block_on(async {
                    let pool = database().await.unwrap();
                    sqlx::query_scalar("SELECT current_database()").fetch_one(&pool).await.unwrap()
                });
                assert!(!fail, "{name}"); // a failing test: the panic carries the name
                name
            })
            .join()
            .map_err(|e| e.downcast_ref::<String>().cloned().unwrap_or_default())
        };
        let passed = made(false).unwrap();
        let failed = made(true).unwrap_err();
        let check = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let left: Vec<String> = check.block_on(async {
            let mut admin = PgConnection::connect(&server).await.unwrap();
            sqlx::query_scalar("SELECT datname FROM pg_database WHERE datname = ANY($1)")
                .bind(vec![passed.clone(), failed.clone()])
                .fetch_all(&mut admin)
                .await
                .unwrap()
        });
        assert!(passed.starts_with("vcr_test_") && failed.contains("vcr_test_"), "{passed} / {failed}");
        assert!(left.is_empty(), "left behind: {left:?}");
    }
}
