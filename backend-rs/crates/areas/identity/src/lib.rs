//! Accounts (ARCHITECTURE.md §1): what every area needs from them (each person as lists show them, and who blocked
//! whom), and since #597 A people's own profile settings: finding people, profiles, pictures and Clubroom
//! names. Sign-in, sessions and the rest move here in #597's later slices.

pub mod account_deletion;
pub mod admin_users;
pub mod auth_http;
pub mod credentials;
pub mod http;
pub mod login;
pub mod me;
pub mod my_sessions;
pub mod names;
pub mod notices;
pub mod password_check;
pub mod people;
pub mod pictures;
pub mod revocation;
pub mod secrets;
pub mod security_http;
pub mod sessions;
pub mod sign_in_methods;
pub mod tokens;
pub mod two_factor;
pub mod whoami;

pub use http::routes;

pub mod picture_removal;
pub mod two_factor_off;

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use sqlx::PgExecutor;
use uuid::Uuid;

/// A person as lists show them (Java's `UserSummary`). `login` is their Clubroom name (the handle), not the login
/// they sign in with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserSummary {
    pub id: Uuid,
    pub login: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub label: Option<Label>,
    pub forty_two_login: Option<String>,
    /// #1226 (DB-10): a "Deleted account" placeholder. The app shows "This account was deleted." in its DMs and at its
    /// profile address.
    pub deleted: bool,
}

/// The badge next to a name (U-16).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Label {
    Staff,
    Alumni,
    Guest,
    Partner,
}

impl Label {
    fn parse(name: &str) -> Option<Self> {
        match name {
            "STAFF" => Some(Self::Staff),
            "ALUMNI" => Some(Self::Alumni),
            "GUEST" => Some(Self::Guest),
            "PARTNER" => Some(Self::Partner),
            _ => None,
        }
    }
}

/// What decides the label: an admin's override (`NONE`: no label), else STAFF or ALUMNI from 42 for linked accounts
/// (students: none), else the label picked when an admin created the local account.
pub(crate) struct LabelFacts<'a> {
    pub(crate) label_override: Option<&'a str>,
    pub(crate) linked_to_42: bool,
    pub(crate) ft_staff: bool,
    pub(crate) ft_alumni: bool,
    pub(crate) local_label: &'a str,
}

pub(crate) fn label(f: &LabelFacts<'_>) -> Option<Label> {
    if let Some(chosen) = f.label_override {
        return Label::parse(chosen);
    }
    if f.linked_to_42 {
        return if f.ft_staff {
            Some(Label::Staff)
        } else if f.ft_alumni {
            Some(Label::Alumni)
        } else {
            None
        };
    }
    Label::parse(f.local_label)
}

/// Whether someone's 42 login shows (U-15): an admin's SHOWN or HIDDEN, else the platform setting, else their own.
fn forty_two_login_shows(override_: Option<&str>, platform_shows: bool, own_choice: bool) -> bool {
    match override_ {
        Some(o) => o == "SHOWN",
        None => platform_shows || own_choice,
    }
}

/// These people, by id; unknown ids are left out.
pub async fn summaries(db: impl PgExecutor<'_>, ids: &[Uuid]) -> Result<HashMap<Uuid, UserSummary>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query!(
        r#"SELECT u.id, u.handle, u.display_name, u.avatar_url, u.ft_id IS NOT NULL AS "linked_to_42!",
                  u.ft_staff, u.ft_alumni, u.local_label, u.label_override,
                  u.ft_login, u.ft_login_override, u.show_ft_login, u.status = 'DELETED' AS "deleted!",
                  COALESCE((SELECT s.value FROM identity.platform_settings s WHERE s.key = 'ft_logins_on_profiles'),
                           'SHOWN') = 'SHOWN' AS "platform_shows!"
           FROM identity.users u
           WHERE u.id = ANY($1)"#,
        ids
    )
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let label = label(&LabelFacts {
                label_override: r.label_override.as_deref(),
                linked_to_42: r.linked_to_42,
                ft_staff: r.ft_staff,
                ft_alumni: r.ft_alumni,
                local_label: &r.local_label,
            });
            let shows = forty_two_login_shows(r.ft_login_override.as_deref(), r.platform_shows, r.show_ft_login);
            let summary = UserSummary {
                id: r.id,
                login: r.handle,
                display_name: r.display_name,
                avatar_url: r.avatar_url,
                label,
                forty_two_login: r.ft_login.filter(|_| shows),
                deleted: r.deleted,
            };
            (r.id, summary)
        })
        .collect())
}

/// Someone by their Clubroom name, else by the login they sign in with, any case (Java's `UserDirectory.findByLogin`).
///
/// # Errors
/// The database's.
pub async fn find_by_login(db: &mut sqlx::PgConnection, login: &str) -> Result<Option<UserSummary>, sqlx::Error> {
    let id = sqlx::query_scalar!(
        r#"SELECT id AS "id!" FROM (
             (SELECT id, 0 AS rank FROM identity.users WHERE lower(handle) = lower($1) LIMIT 1)
             UNION ALL
             (SELECT id, 1 AS rank FROM identity.users WHERE lower(login) = lower($1) LIMIT 1)
           ) found ORDER BY rank LIMIT 1"#,
        login
    )
    .fetch_optional(&mut *db)
    .await?;
    let Some(id) = id else { return Ok(None) };
    Ok(summaries(&mut *db, &[id]).await?.remove(&id))
}

/// #1338 (FA-2): turns someone's two-factor login off (their app and recovery codes), so they set it up again at their
/// next login. Whether it was on.
///
/// # Errors
/// The database's.
pub async fn reset_two_factor(db: &mut sqlx::PgConnection, user: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query!("DELETE FROM identity.two_factor_recovery_codes WHERE user_id = $1", user).execute(&mut *db).await?;
    let removed = sqlx::query!("DELETE FROM identity.two_factor WHERE user_id = $1", user)
        .execute(&mut *db)
        .await?
        .rows_affected();
    Ok(removed > 0)
}

/// #1630 (PF-1, NX-3; Java's `ProfileAccess`): whether `person`'s profile, or a part of it fetched by their id, isn't
/// `viewer`'s to see: missing, or merged into another account; both answer 404 `USER_NOT_FOUND` "This profile isn't
/// available.". Not a block (U-152 A): across one, both still see the other's profile; the viewer no longer matters.
///
/// # Errors
/// The database's.
pub async fn profile_unavailable(db: impl PgExecutor<'_>, _viewer: Uuid, person: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT NOT EXISTS (SELECT 1 FROM identity.users WHERE id = $1 AND merged_into IS NULL) AS "unavailable!""#,
        person
    )
    .fetch_one(db)
    .await
}

/// Everyone across a block from `me`, either way: those I blocked and those who blocked me. Nothing about them shows.
pub async fn blocked_either_way(db: impl PgExecutor<'_>, me: Uuid) -> Result<HashSet<Uuid>, sqlx::Error> {
    let rows = sqlx::query_scalar!(
        r#"SELECT blocked_id AS "id!" FROM identity.blocks WHERE blocker_id = $1
           UNION
           SELECT blocker_id FROM identity.blocks WHERE blocked_id = $1"#,
        me
    )
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().collect())
}

/// 42 Lisboa's campus id at 42: the home campus. Java reads `app.forty-two.home-campus-id`, which nothing sets, so
/// production runs on this same default (`FortyTwoProfile.LISBOA_CAMPUS_ID`).
pub const HOME_CAMPUS_ID: i64 = 38;

/// #1194 (U-191 A, FD-13b G-1): a guest from another campus, whose 42 primary campus as last seen isn't the home one
/// (staff and alumni included). The stored campus alone decides, so setting a password and unlinking 42 doesn't end
/// it; local accounts and prepared students never linked have none. The campus is stored at each 42 login (#1323):
/// someone who hasn't logged in with 42 since reads as no guest until they do. Unknown ids aren't guests.
///
/// # Errors
/// The database's.
pub async fn is_guest(db: impl PgExecutor<'_>, user: Uuid) -> Result<bool, sqlx::Error> {
    let guest = sqlx::query_scalar!(
        r#"SELECT ft_campus_id IS NOT NULL AND ft_campus_id <> $2 AS "guest!" FROM identity.users WHERE id = $1"#,
        user,
        HOME_CAMPUS_ID
    )
    .fetch_optional(db)
    .await?;
    Ok(guest.unwrap_or(false))
}

/// A local account for tests: its id. `handle`, with a unique suffix, is also its login.
///
/// # Panics
/// When the insert fails: a test can't go on without its people.
#[cfg(any(test, feature = "testing"))]
pub async fn test_person(db: impl PgExecutor<'_>, handle: &str, avatar_url: Option<&str>) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO identity.users (id, login, handle, display_name, email, auth_provider, password_hash,
                                     avatar_url, local_label, created_at, updated_at)
         VALUES ($1, $2, $2, 'Name ' || $2, $2 || '@x.invalid', 'LOCAL', '{noop}x', $3, 'PARTNER', now(), now())",
    )
    .bind(id)
    .bind(format!("{handle}-{}", &id.simple().to_string()[24..]))
    .bind(avatar_url)
    .execute(db)
    .await
    .expect("a test person");
    id
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(label_override: Option<&str>, linked: bool, staff: bool, alumni: bool, local: &str) -> Option<Label> {
        label(&LabelFacts {
            label_override,
            linked_to_42: linked,
            ft_staff: staff,
            ft_alumni: alumni,
            local_label: local,
        })
    }

    #[test]
    fn labels_as_java_derives_them() {
        assert_eq!(facts(None, true, true, true, "GUEST"), Some(Label::Staff));
        assert_eq!(facts(None, true, false, true, "GUEST"), Some(Label::Alumni));
        assert_eq!(facts(None, true, false, false, "GUEST"), None, "students have none");
        assert_eq!(facts(None, false, false, false, "PARTNER"), Some(Label::Partner));
        assert_eq!(facts(Some("NONE"), false, false, false, "GUEST"), None);
        assert_eq!(facts(Some("ALUMNI"), true, true, false, "GUEST"), Some(Label::Alumni));
    }

    #[test]
    fn forty_two_logins_show_by_the_admin_then_the_platform_then_the_person() {
        assert!(forty_two_login_shows(Some("SHOWN"), false, false));
        assert!(!forty_two_login_shows(Some("HIDDEN"), true, true));
        assert!(forty_two_login_shows(None, true, false));
        assert!(forty_two_login_shows(None, false, true));
        assert!(!forty_two_login_shows(None, false, false));
    }

    #[tokio::test]
    async fn summaries_and_blocks_from_the_database() {
        let Some(pool) = platform::testing::database().await else { return };
        let ana = test_person(&pool, "ana", None).await;
        let rui = test_person(&pool, "rui", Some("https://img.invalid/rui.png")).await;
        let eva = test_person(&pool, "eva", None).await;
        let found = summaries(&pool, &[ana, rui, Uuid::now_v7()]).await.unwrap();
        assert_eq!(found.len(), 2, "unknown ids are left out");
        assert_eq!(
            found[&rui],
            UserSummary {
                id: rui,
                login: found[&rui].login.clone(), // rui-…: checked below
                display_name: format!("Name {}", found[&rui].login),
                avatar_url: Some("https://img.invalid/rui.png".into()),
                label: Some(Label::Partner),
                forty_two_login: None,
                deleted: false,
            }
        );
        assert!(found[&rui].login.starts_with("rui-"));
        // #1226: a "Deleted account" placeholder says so (Java's deletion writes the name and clears the rest).
        let gone = test_person(&pool, "gone", None).await;
        sqlx::query("UPDATE identity.users SET status = 'DELETED', display_name = 'Deleted account', version = version + 1 WHERE id = $1")
            .bind(gone)
            .execute(&pool)
            .await
            .unwrap();
        let placeholder = &summaries(&pool, &[gone]).await.unwrap()[&gone];
        assert!(placeholder.deleted && placeholder.display_name == "Deleted account", "{placeholder:?}");
        sqlx::query(
            "INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now()), ($3, $1, now())",
        )
        .bind(ana)
        .bind(rui)
        .bind(eva)
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(blocked_either_way(&pool, ana).await.unwrap(), HashSet::from([rui, eva]));
        assert_eq!(blocked_either_way(&pool, rui).await.unwrap(), HashSet::from([ana]));

        // #1630 (PF-1): a missing person and one merged into another account answer the same; ana blocked rui, and
        // that hides neither profile (U-152 A)
        assert!(!profile_unavailable(&pool, rui, ana).await.unwrap());
        assert!(!profile_unavailable(&pool, ana, rui).await.unwrap());
        assert!(profile_unavailable(&pool, rui, Uuid::now_v7()).await.unwrap());
        let old = test_person(&pool, "old", None).await;
        sqlx::query("UPDATE identity.users SET merged_into = $1 WHERE id = $2")
            .bind(eva)
            .bind(old)
            .execute(&pool)
            .await
            .unwrap();
        assert!(profile_unavailable(&pool, rui, old).await.unwrap());
        assert!(!profile_unavailable(&pool, rui, eva).await.unwrap());
    }
}
