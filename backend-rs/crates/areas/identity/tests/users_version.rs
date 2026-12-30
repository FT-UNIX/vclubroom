//! #1888: every Rust write to a table Java versions (`identity.users` first) moves `version`, as Java's `@Version`
//! does. Java's `User` has no
//! `@DynamicUpdate`: a Java save of an account loaded before a Rust write passes its version check when the version
//! didn't move, and writes every column back as it loaded them, silently undoing the Rust write (an admin's reset,
//! restore or disable among them). Skipped without `TEST_DATABASE_URL` and `TEST_REDIS_URL`, except the guard.

use std::path::{Path, PathBuf};

use identity::admin_users::{self, Update};
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

async fn version(pool: &PgPool, user: Uuid) -> i64 {
    sqlx::query_scalar("SELECT version FROM identity.users WHERE id = $1").bind(user).fetch_one(pool).await.unwrap()
}

#[tokio::test]
async fn an_admin_s_reset_restore_and_disable_move_the_version() {
    let (Some(pool), Some(redis)) = (platform::testing::database().await, platform::testing::redis().await) else {
        return;
    };
    let me = identity::test_person(&pool, "ver", None).await;
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(me)
        .execute(&pool)
        .await
        .unwrap();
    let them = identity::test_person(&pool, "ver", None).await;
    let mut c = pool.acquire().await.unwrap();
    let now = OffsetDateTime::now_utc();

    let before = version(&pool, them).await;
    admin_users::reset_password(&mut c, &redis, me, them, Some("temporary-pass-1"), "Asked", now).await.unwrap();
    let reset = version(&pool, them).await;
    assert!(reset > before, "an admin's reset: {before} → {reset}");

    admin_users::restore(&mut c, &redis, them, Some("TEMPORARY_PASSWORD"), Some("T-1"), None, now).await.unwrap();
    let restored = version(&pool, them).await;
    assert!(restored > reset, "restore access: {reset} → {restored}");

    let disable = Update { status: Some("DISABLED"), reason: Some("x"), ..Update::default() };
    admin_users::update(&mut c, &redis, me, them, &disable, now).await.unwrap();
    let disabled = version(&pool, them).await;
    assert!(disabled > restored, "disable: {restored} → {disabled}");

    let enable = Update { status: Some("ACTIVE"), reason: Some("x"), ..Update::default() };
    admin_users::update(&mut c, &redis, me, them, &enable, now).await.unwrap();
    let enabled = version(&pool, them).await;
    assert!(enabled > disabled, "enable: {disabled} → {enabled}");
}

/// The tables whose Java entity is `@Version` (checked against Java's sources below while they exist).
const VERSIONED: [&str; 12] = [
    "calendar.events",
    "club.clubs",
    "club.revival_requests",
    "forum.posts",
    "groups.groups",
    "identity.users",
    "media.media_objects",
    "membership.club_roles",
    "membership.join_requests",
    "membership.memberships",
    "membership.ownership_invitations",
    "space.spaces",
];

fn files(dir: &Path, ext: &str, skip: &[&str], out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if path.is_dir() {
            if !skip.contains(&name) {
                files(&path, ext, skip, out);
            }
        } else if name.ends_with(ext) {
            out.push(path);
        }
    }
}

/// Whether a SET clause moves the version: `version = version + 1`, or through the statement's alias
/// (`version = ev.version + 1`).
fn bumps(set: &str) -> bool {
    set.match_indices("version = ").any(|(at, found)| {
        let rest = &set[at + found.len()..];
        let token = rest.split_whitespace().next().unwrap_or("");
        let column = token.rsplit_once('.').map_or(token, |(_, c)| c);
        column == "version" && rest[token.len()..].trim_start().starts_with("+ 1")
    })
}

/// Java's `@Version` entities' tables, from `@Table(name = …, schema = …)`.
fn java_versioned(java: &Path) -> Vec<String> {
    let mut sources = Vec::new();
    files(java, ".java", &[], &mut sources);
    let mut tables = Vec::new();
    for file in sources {
        let text = std::fs::read_to_string(&file).unwrap();
        if !text.lines().any(|l| l.trim() == "@Version") {
            continue;
        }
        let table = text.split_once("@Table(").map_or("", |(_, t)| t.split_once(')').map_or(t, |(a, _)| a));
        let value = |key: &str| {
            table.split_once(key).and_then(|(_, r)| r.split('"').nth(1)).map(str::to_owned).unwrap_or_default()
        };
        tables.push(format!("{}.{}", value("schema"), value("name")));
    }
    tables.sort();
    tables
}

/// The guard: a write in any crate's code to a table Java versions, whose SET clause doesn't move the version,
/// fails here before Java can undo it. And a new `@Version` entity in Java fails until its table is in the list.
#[test]
fn every_write_to_a_versioned_table_moves_the_version() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let java = crates.join("../../backend/src/main/java");
    if java.is_dir() {
        assert_eq!(java_versioned(&java), VERSIONED, "Java's @Version tables changed: update VERSIONED");
    }
    let mut sources = Vec::new();
    // the tests plant rows as they please; target is a build's
    files(&crates, ".rs", &["tests", "target"], &mut sources);
    let (mut writes, mut missing) = (0, Vec::new());
    for file in sources {
        let text = std::fs::read_to_string(&file).unwrap().to_ascii_lowercase();
        for table in VERSIONED {
            let needle = format!("update {table}");
            for (start, _) in text.match_indices(&needle) {
                let after = text[start + needle.len()..].chars().next().unwrap_or(' ');
                if after.is_ascii_alphanumeric() || after == '_' {
                    continue; // another table whose name starts the same
                }
                let set = &text[start..text[start..].find("where").map_or(text.len(), |w| start + w)];
                writes += 1;
                if !bumps(set) {
                    let line = text[..start].lines().count();
                    missing.push(format!("{}:{line}", file.strip_prefix(&crates).unwrap_or(&file).display()));
                }
            }
        }
    }
    // the scan itself is checked: 55 writes when this was written
    assert!(writes >= 50, "only {writes} writes to versioned tables found: is the scan broken?");
    assert!(missing.is_empty(), "writes to versioned tables that don't move version (#1888): {missing:?}");
}

#[test]
fn the_guard_reads_a_bump_in_either_form() {
    assert!(bumps("update identity.users set a = $2, version = version + 1 "));
    assert!(bumps("update calendar.events ev set a = $2, version = ev.version + 1\n from x "));
    assert!(!bumps("update identity.users set a = $2 "));
    assert!(!bumps("update identity.users set version = $3 "));
}
