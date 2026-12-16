//! People, for administrators (#597 B1a; Java's `AdminUserController`, `LocalAccountService`, `AccessRestoreService`,
//! `TwoFactorService.resetByAdmin`, `ClubroomNameService.overrideFortyTwoLogin`). The admin area's routes call these
//! and write the audit lines they return, in the same transaction.
//!
//! Disabling and enabling an account fan out to Java's modules while they're Java's: an outbox row
//! (`identity.account_disabled` / `identity.account_enabled`, for Java) is raised there as `AccountDisabled` /
//! `AccountEnabled`, so membership, chat and community do as they do now, and Java hands the disable on to Rust's posts
//! and calendar as before.

use domain::problem::Problem;
use platform::kv::ConnectionManager;
use platform::outbox::{self, Target};
use ring::rand::{SecureRandom, SystemRandom};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::credentials::{self, Cause};
use crate::names::{self, micros};
use crate::notices::{self, Notice};
use crate::revocation;
use crate::secrets;
use crate::sign_in_methods;

/// Java's kinds for its identity bridge (Rust → Java).
pub const ACCOUNT_DISABLED: &str = "identity.account_disabled";
pub const ACCOUNT_ENABLED: &str = "identity.account_enabled";

/// `LocalAccountService.LOGIN`: 3 to 30 of `[a-z0-9._-]`, starting with a letter or digit.
fn login_well_formed(login: &str) -> bool {
    let b = login.as_bytes();
    (3..=30).contains(&b.len())
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'.' | b'_' | b'-'))
}

/// `FORTY_TWO_LOGIN`: 1 to 32 of `[a-z0-9-]`, starting with a letter or digit.
fn forty_two_login_well_formed(login: &str) -> bool {
    let b = login.as_bytes();
    (1..=32).contains(&b.len())
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    UserNotFound,
    AccountMerged,
    /// Restore access says it with its own words.
    AccountMergedRestore,
    InvalidLogin,
    LoginTaken(String),
    WeakPassword,
    PasswordTooLong,
    InvalidFortyTwoLogin,
    FortyTwoLinkedElsewhere(String),
    FortyTwoAlreadyExpected(String),
    FortyTwoAlreadyLinked,
    FortyTwoNotLinked,
    InvalidLocalLabel,
    InvalidLabel,
    InvalidVisibility,
    CannotChangeSelf,
    CannotResetOwnPassword,
    GrantAndDisable,
    /// Their name (display name, else @handle).
    AccountDisabled(String),
    /// Their display name.
    LastAdmin(String),
    RemovePostsInvalid,
    AdminAccountRestore,
    /// Their display name.
    AdminAccountPassword(String),
    /// Their display name.
    AdminAccountTwoFactor(String),
    NotLocalAccount,
    NoEmail,
    RestoreMethod,
    CannotResetOwnTwoFactor,
    TwoFactorNotOn,
    /// #1226's placeholder of a deleted account (B1a's review, privacy): never changed, restored or given a password.
    AccountDeleted,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        match self {
            Self::WeakPassword => return sign_in_methods::Refusal::WeakPassword.problem(),
            Self::PasswordTooLong => return sign_in_methods::Refusal::PasswordTooLong.problem(),
            _ => {}
        }
        let (status, code, detail): (u16, &str, String) = match self {
            Self::UserNotFound => (404, "USER_NOT_FOUND", "User not found".into()),
            Self::AccountMerged => {
                (422, "ACCOUNT_MERGED", "This account was merged into another one and can't be changed.".into())
            }
            Self::AccountMergedRestore => {
                (422, "ACCOUNT_MERGED", "This account was merged into another one: restore that one instead.".into())
            }
            Self::InvalidLogin => (
                400,
                "INVALID_LOGIN",
                "Use 3 to 30 lowercase letters, digits, dots, dashes or underscores, starting with a letter or digit."
                    .into(),
            ),
            Self::LoginTaken(login) => (409, "LOGIN_TAKEN", format!("Someone already uses the login {login}.")),
            Self::WeakPassword | Self::PasswordTooLong => unreachable!("answered above"),
            Self::InvalidFortyTwoLogin => (
                400,
                "INVALID_FORTY_TWO_LOGIN",
                "Use the person's 42 login: lowercase letters, digits and dashes.".into(),
            ),
            Self::FortyTwoLinkedElsewhere(login) => (
                409,
                "FORTY_TWO_LINKED_ELSEWHERE",
                format!("Another account is already linked to the 42 login {login}."),
            ),
            Self::FortyTwoAlreadyExpected(login) => {
                (409, "FORTY_TWO_ALREADY_EXPECTED", format!("Another account is already prepared for {login}."))
            }
            Self::FortyTwoAlreadyLinked => {
                (422, "FORTY_TWO_ALREADY_LINKED", "This account is already linked to 42.".into())
            }
            Self::FortyTwoNotLinked => (422, "FORTY_TWO_NOT_LINKED", "This account isn't linked to 42.".into()),
            Self::InvalidLocalLabel => (400, "INVALID_LABEL", "A local account is a Guest or a Partner.".into()),
            Self::InvalidLabel => (400, "INVALID_LABEL", "Use Staff, Alumni, Guest, Partner or no label.".into()),
            Self::InvalidVisibility => (400, "INVALID_VISIBILITY", "Use SHOWN, HIDDEN or nothing.".into()),
            Self::CannotChangeSelf => {
                (422, "CANNOT_CHANGE_SELF", "Ask another admin to change your own role or status.".into())
            }
            Self::CannotResetOwnPassword => {
                (422, "CANNOT_CHANGE_SELF", "Change your own password in Settings › Account and security.".into())
            }
            Self::GrantAndDisable => {
                (400, "INVALID_REQUEST", "Make someone an admin or disable their account, not both at once.".into())
            }
            Self::AccountDisabled(name) => (
                422,
                "ACCOUNT_DISABLED",
                format!("{name}'s account is disabled. Enable it first, then make them an admin."),
            ),
            Self::LastAdmin(name) => {
                (422, "LAST_ADMIN", format!("{name} is Clubroom's only admin. Make someone else an admin first."))
            }
            Self::RemovePostsInvalid => {
                (400, "REMOVE_POSTS_INVALID", "Choose the last 24 hours, the last 7 days, or everything.".into())
            }
            Self::AdminAccountRestore => {
                (403, "ADMIN_ACCOUNT", "Restore access isn't available for admin accounts: ask the owner.".into())
            }
            Self::AdminAccountPassword(name) => (
                403,
                "ADMIN_ACCOUNT",
                format!("{name} is an admin, so their password can only be reset by Clubroom's owner."),
            ),
            Self::AdminAccountTwoFactor(name) => (
                403,
                "ADMIN_ACCOUNT",
                format!("{name} is an admin, so their two-factor login can only be reset by Clubroom's owner."),
            ),
            Self::AccountDeleted => (422, "ACCOUNT_DELETED", "This account was deleted.".into()),
            Self::NotLocalAccount => {
                (422, "NOT_LOCAL_ACCOUNT", "This account logs in with 42 and has no password here.".into())
            }
            Self::NoEmail => (422, "NO_EMAIL", "This account has no email: set a temporary password instead.".into()),
            Self::RestoreMethod => (400, "RESTORE_METHOD", "Send a sign-in link or set a temporary password.".into()),
            Self::CannotResetOwnTwoFactor => {
                (403, "CANNOT_RESET_OWN_TWO_FACTOR", "Only Clubroom's owner can reset your two-factor login.".into())
            }
            Self::TwoFactorNotOn => (409, "TWO_FACTOR_NOT_ON", "Two-factor sign-in isn't on.".into()),
        };
        Problem::new(status, code, detail)
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Redis(String),
    Refused(Refusal),
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl From<Refusal> for Error {
    fn from(r: Refusal) -> Self {
        Self::Refused(r)
    }
}

/// One line for the audit log, which the admin area writes (target `USER`, the person).
#[derive(Debug, Clone, PartialEq)]
pub struct AuditLine {
    pub action: &'static str,
    pub target: Uuid,
    pub label: Option<String>,
    pub details: Value,
}

/// Every session of `user` in both stores, and push told, for an admin's disable, role change, restore, password
/// reset or two-factor reset. Through the break-glass read (#1827): one stray entry in Java's session index never
/// stops an admin from shutting out a compromised account; it's logged, and Java ends that session while it runs.
async fn end_all(redis: &ConnectionManager, conn: &mut PgConnection, user: Uuid) -> Result<(), Error> {
    let (_, unreadable) = revocation::revoke_all_break_glass(redis, conn, user).await.map_err(Error::Redis)?;
    if unreadable > 0 {
        tracing::warn!(%user, unreadable, "entries in Java's session index couldn't be read; Java ends those sessions");
    }
    Ok(())
}

/// Java's `AdminUserView`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AdminUserView {
    pub id: Uuid,
    pub login: String,
    pub display_name: String,
    pub email: Option<String>,
    pub provider: String,
    pub role: String,
    pub status: String,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    #[serde(with = "platform::instant::option")]
    pub last_login_at: Option<OffsetDateTime>,
    pub two_factor_enabled: bool,
    pub forty_two_login: Option<String>,
    pub expected_forty_two_login: Option<String>,
    pub label: Option<crate::Label>,
    pub label_override: Option<String>,
    pub handle: String,
    pub forty_two_login_visibility: Option<String>,
    pub merged_into_handle: Option<String>,
    pub only_admin: bool,
    pub disabled_as_admin: bool,
}

/// Java's `PageResponse`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<AdminUserView>,
    pub page: i64,
    pub size: i64,
    pub total_elements: i64,
}

#[allow(clippy::struct_excessive_bools)] // the view's facts, column for column
struct Row {
    id: Uuid,
    login: String,
    display_name: String,
    email: Option<String>,
    provider: String,
    role: String,
    status: String,
    created_at: OffsetDateTime,
    last_login_at: Option<OffsetDateTime>,
    two_factor: bool,
    ft_login: Option<String>,
    expected_ft_login: Option<String>,
    label_override: Option<String>,
    linked: bool,
    ft_staff: bool,
    ft_alumni: bool,
    local_label: String,
    handle: String,
    ft_login_override: Option<String>,
    merged_into_handle: Option<String>,
    only_admin: bool,
    disabled_as_admin: bool,
}

fn view(r: Row) -> AdminUserView {
    let label = crate::label(&crate::LabelFacts {
        label_override: r.label_override.as_deref(),
        linked_to_42: r.linked,
        ft_staff: r.ft_staff,
        ft_alumni: r.ft_alumni,
        local_label: &r.local_label,
    });
    AdminUserView {
        id: r.id,
        login: r.login,
        display_name: r.display_name,
        email: r.email,
        provider: r.provider,
        role: r.role,
        status: r.status,
        created_at: r.created_at,
        last_login_at: r.last_login_at,
        two_factor_enabled: r.two_factor,
        forty_two_login: r.ft_login,
        expected_forty_two_login: r.expected_ft_login,
        label,
        label_override: r.label_override,
        handle: r.handle,
        forty_two_login_visibility: r.ft_login_override,
        merged_into_handle: r.merged_into_handle,
        only_admin: r.only_admin,
        disabled_as_admin: r.disabled_as_admin,
    }
}

/// The rows of these people (or everyone matching a search), as the view needs them.
async fn rows(
    conn: &mut PgConnection,
    one: Option<Uuid>,
    query: &str,
    limit: i64,
    offset: i64,
) -> Result<Vec<Row>, sqlx::Error> {
    sqlx::query_as!(
        Row,
        r#"SELECT u.id, u.login, u.display_name, u.email, u.auth_provider AS provider, u.platform_role AS role, u.status, u.created_at,
                  u.last_login_at,
                  EXISTS (SELECT 1 FROM identity.two_factor t WHERE t.user_id = u.id AND t.confirmed_at IS NOT NULL)
                    AS "two_factor!",
                  u.ft_login, u.expected_ft_login, u.label_override, u.ft_id IS NOT NULL AS "linked!", u.ft_staff,
                  u.ft_alumni, coalesce(u.local_label, 'GUEST') AS "local_label!", u.handle, u.ft_login_override,
                  (SELECT m.handle FROM identity.users m WHERE m.id = u.merged_into) AS merged_into_handle,
                  (u.platform_role = 'ADMIN' AND u.status = 'ACTIVE'
                   AND (SELECT count(*) FROM identity.users a WHERE a.platform_role = 'ADMIN' AND a.status = 'ACTIVE') = 1)
                    AS "only_admin!",
                  (u.status = 'DISABLED' AND u.disabled_as_admin) AS "disabled_as_admin!"
             FROM identity.users u
            WHERE ($1::uuid IS NULL OR u.id = $1)
              AND ($2 = '' OR lower(u.login) LIKE $2 || '%' OR lower(u.handle) LIKE $2 || '%'
                   OR lower(u.display_name) LIKE '%' || $2 || '%' OR lower(coalesce(u.email, '')) LIKE '%' || $2 || '%')
            ORDER BY u.login
            LIMIT $3 OFFSET $4"#,
        one,
        query,
        limit,
        offset
    )
    .fetch_all(&mut *conn)
    .await
}

/// One person's view.
///
/// # Errors
/// `USER_NOT_FOUND`; the database's.
pub async fn one(conn: &mut PgConnection, user: Uuid) -> Result<AdminUserView, Error> {
    let row = rows(conn, Some(user), "", 1, 0).await?.pop().ok_or(Refusal::UserNotFound)?;
    Ok(view(row))
}

/// Everyone, whatever their status, by login; a search by login or Clubroom name (from the start), display name or
/// email (anywhere). `%` and `_` in the search are wildcards, as in Java.
///
/// # Errors
/// The database's.
pub async fn list(conn: &mut PgConnection, query: &str, page: i64, size: i64) -> Result<Page, sqlx::Error> {
    let page = page.max(0);
    let size = size.clamp(1, 100);
    let q = domain::text::java_strip(query).to_lowercase();
    let items: Vec<AdminUserView> = rows(conn, None, &q, size, page * size).await?.into_iter().map(view).collect();
    let total = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM identity.users u
            WHERE $1 = '' OR lower(u.login) LIKE $1 || '%' OR lower(u.handle) LIKE $1 || '%'
               OR lower(u.display_name) LIKE '%' || $1 || '%' OR lower(coalesce(u.email, '')) LIKE '%' || $1 || '%'"#,
        q
    )
    .fetch_one(&mut *conn)
    .await?;
    Ok(Page { items, page, size, total_elements: total })
}

/// What an admin fills in for a new local account (the route has checked the fields' sizes).
#[derive(Debug, Clone, Default)]
pub struct NewAccount<'a> {
    pub username: &'a str,
    pub display_name: &'a str,
    pub email: Option<&'a str>,
    pub temporary_password: &'a str,
    pub admin: bool,
    pub expected_forty_two_login: Option<&'a str>,
    /// `STAFF`, `ALUMNI`, `GUEST` or `PARTNER`; only a guest or a partner here.
    pub label: Option<&'a str>,
    /// Required (the route checked it) when `admin`.
    pub reason: Option<&'a str>,
}

/// A local account with a temporary password (changed at the first login), and its audit line; making an admin tells
/// the other admins.
///
/// # Errors
/// As Java's `LocalAccountService.create`, in its order; the database's.
pub async fn create(
    conn: &mut PgConnection,
    actor: Uuid,
    new: &NewAccount<'_>,
    now: OffsetDateTime,
) -> Result<(AdminUserView, AuditLine), Error> {
    let now = micros(now);
    let login = domain::text::java_strip(new.username).to_lowercase();
    if !login_well_formed(&login) {
        return Err(Refusal::InvalidLogin.into());
    }
    let taken = names::RESERVED.contains(&login.as_str())
        || sqlx::query_scalar!(
            r#"SELECT EXISTS (SELECT 1 FROM identity.users WHERE lower(login) = $1 OR lower(handle) = $1) AS "taken!""#,
            login
        )
        .fetch_one(&mut *conn)
        .await?;
    if taken {
        return Err(Refusal::LoginTaken(login).into());
    }
    let email = new.email.map(domain::text::java_strip).filter(|e| !e.is_empty()).map(str::to_owned);
    let hash = new_password(Some(new.temporary_password))?;
    let expected = match new.expected_forty_two_login.map(domain::text::java_strip).filter(|l| !l.is_empty()) {
        Some(raw) => Some(checked_forty_two_login(conn, None, raw).await?),
        None => None,
    };
    let local_label = match new.label {
        None => "GUEST",
        Some(l @ ("GUEST" | "PARTNER")) => l,
        Some(_) => return Err(Refusal::InvalidLocalLabel.into()),
    };
    let id = Uuid::new_v4();
    let role = if new.admin { "ADMIN" } else { "USER" };
    sqlx::query!(
        "INSERT INTO identity.users (id, auth_provider, login, handle, display_name, email, platform_role, status, password_hash,
                                     password_must_change, expected_ft_login, local_label, created_at, updated_at)
         VALUES ($1, 'LOCAL', $2, $2, $3, $4, $5, 'ACTIVE', $6, true, $7, $8, $9, $9)",
        id,
        login,
        domain::text::java_strip(new.display_name),
        email,
        role,
        hash,
        expected,
        local_label,
        now
    )
    .execute(&mut *conn)
    .await?;
    let mut details = json!({ "role": role });
    if new.admin {
        details["reason"] = json!(new.reason.unwrap_or_default());
        admin_rights_changed(conn, actor, id, "GRANTED", new.reason.unwrap_or_default(), now).await?;
    }
    let line = AuditLine { action: "USER_CREATED", target: id, label: Some(login), details };
    Ok((one(conn, id).await?, line))
}

fn new_password(raw: Option<&str>) -> Result<String, Refusal> {
    sign_in_methods::new_password_hash(raw).map_err(|r| match r {
        sign_in_methods::Refusal::WeakPassword => Refusal::WeakPassword,
        _ => Refusal::PasswordTooLong,
    })
}

/// Java's 42-login checks for a prepared account: well formed, nobody linked to it, nobody else prepared for it.
async fn checked_forty_two_login(conn: &mut PgConnection, me: Option<Uuid>, raw: &str) -> Result<String, Error> {
    let login = raw.to_lowercase();
    if !forty_two_login_well_formed(&login) {
        return Err(Refusal::InvalidFortyTwoLogin.into());
    }
    let linked = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM identity.users WHERE lower(ft_login) = $1) AS "linked!""#,
        login
    )
    .fetch_one(&mut *conn)
    .await?;
    if linked {
        return Err(Refusal::FortyTwoLinkedElsewhere(login).into());
    }
    let expected = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM identity.users
                           WHERE lower(expected_ft_login) = $1 AND ft_id IS NULL AND ($2::uuid IS NULL OR id <> $2))
             AS "expected!""#,
        login,
        me
    )
    .fetch_one(&mut *conn)
    .await?;
    if expected {
        return Err(Refusal::FortyTwoAlreadyExpected(login).into());
    }
    Ok(login)
}

/// What PATCH asks; left out stays as it is.
#[derive(Debug, Clone, Default)]
pub struct Update<'a> {
    pub role: Option<&'a str>,
    pub status: Option<&'a str>,
    pub expected_forty_two_login: Option<&'a str>,
    pub reason: Option<&'a str>,
    pub label_override: Option<&'a str>,
    pub forty_two_login_visibility: Option<&'a str>,
    pub remove_posts: Option<&'a str>,
}

struct Account {
    role: String,
    status: String,
    display_name: String,
    handle: String,
    login: String,
    linked: bool,
}

async fn load(conn: &mut PgConnection, user: Uuid) -> Result<Account, Error> {
    let a = sqlx::query!(
        r#"SELECT platform_role AS role, status, display_name, handle, login, merged_into IS NOT NULL AS "merged!",
                  ft_id IS NOT NULL AS "linked!"
             FROM identity.users WHERE id = $1 FOR UPDATE"#,
        user
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Refusal::UserNotFound)?;
    if a.merged {
        return Err(Refusal::AccountMerged.into());
    }
    // #1226 (B1a's review, privacy): a deleted account's placeholder is never changed, restored or given a password,
    // or an admin could open it and read the deleted person's messages
    if a.status == "DELETED" {
        return Err(Refusal::AccountDeleted.into());
    }
    Ok(Account {
        role: a.role,
        status: a.status,
        display_name: a.display_name,
        handle: a.handle,
        login: a.login,
        linked: a.linked,
    })
}

impl Account {
    fn admin(&self) -> bool {
        self.role == "ADMIN"
    }

    /// The people rule: the display name, else @handle.
    fn name(&self) -> String {
        if self.display_name.trim().is_empty() { format!("@{}", self.handle) } else { self.display_name.clone() }
    }
}

/// Java's `AuditReasons.require`: the stripped reason, at most 500 characters.
///
/// # Errors
/// `REASON_REQUIRED`, `REASON_TOO_LONG`.
pub fn required_reason(raw: Option<&str>) -> Result<String, platform::http::ApiProblem> {
    let reason = raw.map(domain::text::java_strip).unwrap_or_default();
    if reason.is_empty() {
        return Err(Problem::new(400, "REASON_REQUIRED", "Add a reason. It goes in the audit log.").into());
    }
    if domain::text::java_len(reason) > 500 {
        return Err(Problem::new(400, "REASON_TOO_LONG", "Use 500 characters or fewer for the reason.").into());
    }
    Ok(reason.to_owned())
}

/// Java's `AuditReasons.optional` (#1525): a reason recorded when one is given; blank is none, and one over 500
/// characters is refused (`REASON_TOO_LONG`).
///
/// # Errors
/// `REASON_TOO_LONG`.
pub fn optional_reason(raw: Option<&str>) -> Result<Option<String>, platform::http::ApiProblem> {
    if raw.map(domain::text::java_strip).is_none_or(str::is_empty) {
        return Ok(None);
    }
    required_reason(raw).map(Some)
}

/// PATCH: role and status (with a reason), the label, the 42 login's visibility and the expected 42 login, in Java's
/// order, all or nothing; the audit lines in Java's order. Changing role or status ends every session of theirs.
///
/// # Errors
/// As Java's `AdminUserController.update`, in its order; `REASON_REQUIRED`/`REASON_TOO_LONG` as a [`Problem`]; the
/// database's, Redis's.
#[allow(clippy::too_many_lines)] // Java's controller and three services, step by step
pub async fn update(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    actor: Uuid,
    user: Uuid,
    u: &Update<'_>,
    now: OffsetDateTime,
) -> Result<(AdminUserView, Vec<AuditLine>), UpdateError> {
    let now = micros(now);
    if user == actor {
        return Err(Refusal::CannotChangeSelf.into());
    }
    let before = load(conn, user).await?;
    let grants = u.role == Some("ADMIN") && !before.admin();
    let disables = u.status == Some("DISABLED") && before.status != "DISABLED";
    if grants && disables {
        return Err(Refusal::GrantAndDisable.into());
    }
    let role_changes = u.role.is_some_and(|r| r != before.role);
    let status_changes = u.status.is_some_and(|s| s != before.status);
    let reason = if role_changes || status_changes {
        Some(required_reason(u.reason).map_err(UpdateError::Reason)?)
    } else {
        None
    };
    let mut lines = Vec::new();

    // LocalAccountService.update
    let after_status = u.status.unwrap_or(&before.status);
    if u.role == Some("ADMIN") && !before.admin() && after_status != "ACTIVE" {
        return Err(Refusal::AccountDisabled(before.name()).into());
    }
    let demotes = u.role.is_some_and(|r| r != "ADMIN") && before.admin();
    if demotes || (disables && before.admin()) {
        let admins: Vec<Uuid> = sqlx::query_scalar!(
            "SELECT id FROM identity.users WHERE platform_role = 'ADMIN' AND status = 'ACTIVE' ORDER BY id FOR UPDATE"
        )
        .fetch_all(&mut *conn)
        .await?;
        if !admins.iter().any(|a| *a != user) {
            return Err(Refusal::LastAdmin(before.display_name.clone()).into());
        }
    }
    let mut changed = false;
    if let Some(role) = u.role.filter(|r| *r != before.role) {
        // #1720, as Java's changeRole: a setup step is an admin's own, so it goes with the role
        sqlx::query!(
            "UPDATE identity.users SET platform_role = $2, admin_setup = CASE WHEN $2::varchar = 'ADMIN' THEN admin_setup END,
                    updated_at = $3, version = version + 1 WHERE id = $1",
            user,
            role,
            now
        )
        .execute(&mut *conn)
        .await?;
        changed = true;
    }
    if let Some(status) = u.status.filter(|s| *s != before.status) {
        if status == "DISABLED" {
            let since = remove_posts_since(u.remove_posts, now)?;
            sqlx::query!(
                "UPDATE identity.users SET disabled_as_admin = (platform_role = 'ADMIN'), status = 'DISABLED',
                        platform_role = 'USER', admin_setup = NULL, updated_at = $2, version = version + 1 WHERE id = $1",
                user,
                now
            )
            .execute(&mut *conn)
            .await?;
            let at = platform::instant::format(now);
            let event = json!({ "userId": user, "by": actor, "at": at, "removePostsSince": since.map(platform::instant::format) });
            outbox::append(conn, Target::Java, ACCOUNT_DISABLED, &event).await?;
        } else {
            sqlx::query!(
                "UPDATE identity.users SET disabled_as_admin = false, status = 'ACTIVE', updated_at = $2, version = version + 1 WHERE id = $1",
                user,
                now
            )
            .execute(&mut *conn)
            .await?;
            let event = json!({ "userId": user, "by": actor, "at": platform::instant::format(now) });
            outbox::append(conn, Target::Java, ACCOUNT_ENABLED, &event).await?;
        }
        changed = true;
    }
    if changed {
        end_all(redis, conn, user).await?;
    }
    let reason = reason.unwrap_or_default();
    let login = before.login.clone();
    if role_changes {
        let granted = u.role == Some("ADMIN");
        let action = if granted { "ADMIN_GRANTED" } else { "ADMIN_REMOVED" };
        lines.push(AuditLine {
            action,
            target: user,
            label: Some(login.clone()),
            details: json!({ "reason": reason }),
        });
        if !(status_changes && u.status == Some("DISABLED")) {
            let change = if granted { "GRANTED" } else { "REMOVED" };
            admin_rights_changed(conn, actor, user, change, &reason, now).await?;
        }
    }
    if status_changes {
        let disabling = u.status == Some("DISABLED");
        let mut details = json!({ "reason": reason });
        if disabling && let Some(raw) = u.remove_posts {
            details["removePosts"] = json!(raw);
        }
        let action = if disabling { "ACCOUNT_DISABLED" } else { "ACCOUNT_ENABLED" };
        lines.push(AuditLine { action, target: user, label: Some(login.clone()), details });
        if disabling && before.admin() {
            if !role_changes {
                let details = json!({ "reason": reason, "withDisable": "true" });
                lines.push(AuditLine { action: "ADMIN_REMOVED", target: user, label: Some(login.clone()), details });
            }
            admin_rights_changed(conn, actor, user, "DISABLED", &reason, now).await?;
        }
    }
    if let Some(raw) = u.label_override {
        let value = override_label(conn, user, raw, now).await?;
        let details = json!({ "override": value.as_deref().unwrap_or("automatic") });
        lines.push(AuditLine { action: "USER_LABEL_CHANGED", target: user, label: Some(login.clone()), details });
    }
    if let Some(raw) = u.forty_two_login_visibility {
        let value = names::override_forty_two_login(conn, user, raw, now).await.map_err(|e| match e {
            names::Error::Db(e) => Error::Db(e),
            names::Error::Refused(names::Refusal::UserNotFound) => Refusal::UserNotFound.into(),
            names::Error::Refused(names::Refusal::NotLinked) => Refusal::FortyTwoNotLinked.into(),
            names::Error::Refused(_) => Refusal::InvalidVisibility.into(),
        })?;
        let details = json!({ "visibility": value.as_deref().unwrap_or("platform") });
        lines.push(AuditLine {
            action: "USER_42_LOGIN_VISIBILITY_CHANGED",
            target: user,
            label: Some(login.clone()),
            details,
        });
    }
    if let Some(raw) = u.expected_forty_two_login {
        let expected = expect_forty_two_login(conn, user, raw, now).await?;
        // Java's String.valueOf: "null" when cleared (#1651)
        let action = if expected.is_some() { "USER_42_EXPECTED" } else { "USER_42_EXPECTATION_CLEARED" };
        let details = json!({ "fortyTwoLogin": expected.as_deref().unwrap_or("null") });
        lines.push(AuditLine { action, target: user, label: Some(login.clone()), details });
    }
    Ok((one(conn, user).await?, lines))
}

/// PATCH's refusals: an [`Error`], or a missing or too long reason.
#[derive(Debug)]
pub enum UpdateError {
    Error(Error),
    Reason(platform::http::ApiProblem),
}

impl<E: Into<Error>> From<E> for UpdateError {
    fn from(e: E) -> Self {
        Self::Error(e.into())
    }
}

/// Java's `since(removePosts)`: DAY, WEEK, ALL, or nothing.
fn remove_posts_since(raw: Option<&str>, now: OffsetDateTime) -> Result<Option<OffsetDateTime>, Refusal> {
    match raw.map(str::trim).filter(|r| !r.is_empty()) {
        None => Ok(None),
        Some("DAY") => Ok(Some(now - Duration::hours(24))),
        Some("WEEK") => Ok(Some(now - Duration::days(7))),
        Some("ALL") => Ok(Some(OffsetDateTime::UNIX_EPOCH)),
        Some(_) => Err(Refusal::RemovePostsInvalid),
    }
}

/// Java's `overrideLabel`: blank is automatic again, else one of the five; the value set.
async fn override_label(
    conn: &mut PgConnection,
    user: Uuid,
    raw: &str,
    now: OffsetDateTime,
) -> Result<Option<String>, Error> {
    let value = Some(domain::text::java_strip(raw).to_uppercase()).filter(|v| !v.is_empty());
    if value.as_deref().is_some_and(|v| !matches!(v, "STAFF" | "ALUMNI" | "GUEST" | "PARTNER" | "NONE")) {
        return Err(Refusal::InvalidLabel.into());
    }
    load(conn, user).await?;
    sqlx::query!(
        "UPDATE identity.users SET label_override = $2, updated_at = $3, version = version + 1 WHERE id = $1",
        user,
        value,
        now
    )
    .execute(&mut *conn)
    .await?;
    Ok(value)
}

/// Java's `expectFortyTwoLogin`: blank clears it; a linked account can't be prepared.
async fn expect_forty_two_login(
    conn: &mut PgConnection,
    user: Uuid,
    raw: &str,
    now: OffsetDateTime,
) -> Result<Option<String>, Error> {
    let a = load(conn, user).await?;
    let expected = match Some(domain::text::java_strip(raw)).filter(|l| !l.is_empty()) {
        Some(l) => Some(checked_forty_two_login(conn, Some(user), l).await?),
        None => None,
    };
    if expected.is_some() && a.linked {
        return Err(Refusal::FortyTwoAlreadyLinked.into());
    }
    sqlx::query!(
        "UPDATE identity.users SET expected_ft_login = $2, updated_at = $3, version = version + 1 WHERE id = $1",
        user,
        expected,
        now
    )
    .execute(&mut *conn)
    .await?;
    Ok(expected)
}

/// `AdminRightsChanged`'s notice, to every other active admin (not the one who did it, nor the person).
async fn admin_rights_changed(
    conn: &mut PgConnection,
    actor: Uuid,
    user: Uuid,
    change: &str,
    reason: &str,
    at: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let name = |row: Option<(String, String)>, fallback: &str| {
        row.map_or_else(
            || fallback.to_owned(),
            |(display, handle)| if display.trim().is_empty() { format!("@{handle}") } else { display },
        )
    };
    let who = |id: Uuid| {
        sqlx::query_as::<_, (String, String)>("SELECT display_name, handle FROM identity.users WHERE id = $1").bind(id)
    };
    let by = name(who(actor).fetch_optional(&mut *conn).await?, "An admin");
    let person = name(who(user).fetch_optional(&mut *conn).await?, "Deleted account");
    let title = match change {
        "GRANTED" => format!("{by} made {person} an admin"),
        "REMOVED" => format!("{by} removed {person}'s admin rights"),
        _ => format!("{by} disabled {person}'s account"),
    };
    let admins: Vec<Uuid> = sqlx::query_scalar!(
        "SELECT id FROM identity.users WHERE platform_role = 'ADMIN' AND status = 'ACTIVE' AND id <> $1 AND id <> $2",
        actor,
        user
    )
    .fetch_all(&mut *conn)
    .await?;
    let notice = Notice {
        kind: "ADMIN_RIGHTS_CHANGED",
        title,
        body: format!("Reason: \u{201c}{reason}\u{201d}"),
        link: format!("/admin/audit?person={user}"),
        data: json!({ "userId": user, "change": change }),
        dedup_key: format!("ADMIN_RIGHTS_CHANGED:{change}:{user}:{}", notices::millis(at)),
    };
    notices::send(conn, notice, &admins).await
}

/// Java's `AccessRestoreService.Restored`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
    pub method: String,
    pub sent_to: Option<String>,
    pub temporary_password: Option<String>,
}

/// The 55 characters of a generated temporary password (no 0, O, 1, I, l, o, i).
const TEMPORARY_ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

fn random_from(alphabet: &[u8], len: usize) -> String {
    let rng = SystemRandom::new();
    let limit = u8::try_from(256 / alphabet.len() * alphabet.len()).unwrap_or(u8::MAX);
    let mut out = String::with_capacity(len);
    while out.len() < len {
        let mut b = [0u8; 1];
        rng.fill(&mut b).expect("the system's random numbers");
        if b[0] < limit {
            out.push(char::from(alphabet[usize::from(b[0]) % alphabet.len()]));
        }
    }
    out
}

/// E37-S06: someone locked out gets back in, by a one-time login link to their email or a temporary password shown to
/// the admin; every session, token, app and calendar link of theirs ends. Never for an admin. The audit line too.
///
/// # Errors
/// As Java's `AccessRestoreService.restore`; the database's, Redis's.
///
/// # Panics
/// When the system has no random numbers to give.
pub async fn restore(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    user: Uuid,
    method: Option<&str>,
    ticket: Option<&str>,
    reason: Option<&str>,
    now: OffsetDateTime,
) -> Result<(Restored, AuditLine), Error> {
    let now = micros(now);
    let a = sqlx::query!(
        r#"SELECT platform_role AS role, status, email, password_hash, merged_into IS NOT NULL AS "merged!" FROM identity.users WHERE id = $1 FOR UPDATE"#,
        user
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Refusal::UserNotFound)?;
    if a.merged {
        return Err(Refusal::AccountMergedRestore.into());
    }
    if a.status == "DELETED" {
        return Err(Refusal::AccountDeleted.into()); // #1226: never a deleted account's placeholder
    }
    if a.role == "ADMIN" {
        return Err(Refusal::AdminAccountRestore.into());
    }
    let restored = match method {
        Some("SIGN_IN_LINK") => {
            let email = a.email.clone().filter(|e| !e.trim().is_empty()).ok_or(Refusal::NoEmail)?;
            end_everything(conn, redis, user, now).await?;
            let mut bytes = [0u8; 32];
            SystemRandom::new().fill(&mut bytes).expect("the system's random numbers");
            let token = base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes);
            sqlx::query!(
                "INSERT INTO identity.password_resets (token_hash, user_id, created_at, expires_at, purpose)
                 VALUES ($1, $2, $3, $4, 'SIGN_IN')",
                secrets::token_hash(&token),
                user,
                now,
                now + Duration::minutes(30)
            )
            .execute(&mut *conn)
            .await?;
            access_restored(conn, user, "SIGN_IN_LINK", Some(&token), a.password_hash.is_some(), now).await?;
            Restored { method: "SIGN_IN_LINK".to_owned(), sent_to: Some(email), temporary_password: None }
        }
        Some("TEMPORARY_PASSWORD") => {
            let plain = random_from(TEMPORARY_ALPHABET, 14);
            let hash = secrets::hash_password(&plain).map_err(|_| Refusal::PasswordTooLong)?;
            sqlx::query!(
                "UPDATE identity.users SET password_hash = $2, password_must_change = true, updated_at = $3, version = version + 1 WHERE id = $1",
                user,
                hash,
                now
            )
            .execute(&mut *conn)
            .await?;
            end_everything(conn, redis, user, now).await?;
            access_restored(conn, user, "TEMPORARY_PASSWORD", None, true, now).await?;
            Restored { method: "TEMPORARY_PASSWORD".to_owned(), sent_to: None, temporary_password: Some(plain) }
        }
        _ => return Err(Refusal::RestoreMethod.into()),
    };
    let ticket = ticket.map(domain::text::java_strip).filter(|t| !t.is_empty()).unwrap_or("-");
    let line = AuditLine {
        action: "ACCESS_RESTORED",
        target: user,
        label: None,
        details: match reason {
            // #1525 (B1a's review): the admin's reason, when given ([`optional_reason`]), after method and ticket
            Some(why) => json!({ "method": restored.method, "ticket": ticket, "reason": why }),
            None => json!({ "method": restored.method, "ticket": ticket }),
        },
    };
    Ok((restored, line))
}

/// Every session, and every token, app and calendar link (`RESTORED`).
async fn end_everything(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    user: Uuid,
    now: OffsetDateTime,
) -> Result<(), Error> {
    end_all(redis, conn, user).await?;
    credentials::revoke_tokens_and_apps(conn, user, Cause::Restored, now).await?;
    Ok(())
}

/// `AccessRestored`'s notices: the login link (email only), then what happened.
async fn access_restored(
    conn: &mut PgConnection,
    user: Uuid,
    method: &str,
    token: Option<&str>,
    has_password: bool,
    at: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let millis = notices::millis(at);
    if let Some(token) = token {
        let link = Notice {
            kind: "SIGN_IN_LINK",
            // AO-6 (2026-12-15, #1695): "[Clubroom] Your login link", never "Clubroom" twice
            title: "Your login link".to_owned(),
            body: "A Clubroom admin sent you this link to get back into your account. It works once, for 30 minutes."
                .to_owned(),
            link: format!("/sign-in-link?token={token}"),
            data: json!({}),
            dedup_key: format!("SIGN_IN_LINK:{user}:{millis}"),
        };
        notices::send(conn, link, &[user]).await?;
    }
    let how = if method == "SIGN_IN_LINK" { "a one-time login link" } else { "a temporary password" };
    let notice = Notice {
        kind: "ACCESS_RESTORED",
        title: "Your Clubroom access was restored".to_owned(),
        body: format!(
            // the design lead (B1a): when, and who
            "A Clubroom admin helped you get back into your account on {}{}, using {how}. If this wasn't you, change {} \
             and tell us.",
            notices::when(at),
            notices::ZONE_NOTE,
            if has_password { "your password" } else { "your 42 password on the intra" }
        ),
        link: "/settings/security".to_owned(),
        data: json!({ "method": method }),
        dedup_key: format!("ACCESS_RESTORED:{user}:{millis}"),
    };
    notices::send(conn, notice, &[user]).await
}

/// An admin's reset to a temporary password: never their own, a 42 account's or an admin's; every session, token, app
/// and calendar link of theirs ends (`ADMIN_RESET`). The audit line, labelled with their handle.
///
/// # Errors
/// As Java's `LocalAccountService.resetPassword`; the database's, Redis's.
pub async fn reset_password(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    actor: Uuid,
    user: Uuid,
    temporary: Option<&str>,
    reason: &str,
    now: OffsetDateTime,
) -> Result<AuditLine, Error> {
    let now = micros(now);
    if user == actor {
        return Err(Refusal::CannotResetOwnPassword.into());
    }
    let a = load(conn, user).await?;
    let provider: String = sqlx::query_scalar!("SELECT auth_provider FROM identity.users WHERE id = $1", user)
        .fetch_one(&mut *conn)
        .await?;
    if provider != "LOCAL" {
        return Err(Refusal::NotLocalAccount.into());
    }
    if a.admin() {
        return Err(Refusal::AdminAccountPassword(a.display_name.clone()).into());
    }
    let hash = new_password(temporary)?;
    sqlx::query!(
        "UPDATE identity.users SET password_hash = $2, password_must_change = true, updated_at = $3, version = version + 1 WHERE id = $1",
        user,
        hash,
        now
    )
    .execute(&mut *conn)
    .await?;
    end_all(redis, conn, user).await?;
    // #1880 (AR-1): every reset tells the person, with what went, in one notice (not ACCESS_REMOVED besides): a reset
    // nobody hears of is a quiet way to take an account over
    let removed = credentials::revoke_quietly(conn, user, now).await?;
    notices::send(conn, reset_notice(user, &removed, now), &[user]).await?;
    Ok(AuditLine {
        action: "USER_PASSWORD_RESET",
        target: user,
        label: Some(a.handle),
        details: json!({ "reason": reason }),
    })
}

/// #1880's notice (notifications-cold.md, AR-1): locked, bell and email, never pushed.
fn reset_notice(user: Uuid, removed: &credentials::Removed, now: OffsetDateTime) -> Notice<'static> {
    // In the app "tell us" names Help & feedback (a bell row is a link itself); the email says "tell us" and its
    // security footer links /cant-log-in (notifications-cold.md:112, notify's email wording)
    let mut body = "Log in with the temporary password the admin gave you, then choose your own. If you didn't ask \
                    for this, tell us in Help & feedback."
        .to_owned();
    if removed.any() {
        body.push_str("\nWe also removed ");
        body.push_str(&removed.items());
        body.push('.');
    }
    Notice {
        kind: "ADMIN_PASSWORD_RESET",
        title: "A Clubroom admin reset your password".to_owned(),
        body,
        link: "/settings/security".to_owned(),
        data: json!({ "tokens": removed.tokens, "apps": removed.apps.len(), "calendarLinkRemoved": removed.calendar_link }),
        dedup_key: format!("ADMIN_PASSWORD_RESET:{user}:{}", notices::millis(now)),
    }
}

/// Every token of theirs revoked; no check that they exist (Java's, #1651: the label is then null).
///
/// # Errors
/// The database's.
pub async fn revoke_tokens(
    conn: &mut PgConnection,
    user: Uuid,
    reason: &str,
    now: OffsetDateTime,
) -> Result<AuditLine, sqlx::Error> {
    sqlx::query!(
        "UPDATE identity.personal_access_tokens SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL",
        user,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    let handle =
        sqlx::query_scalar!("SELECT handle FROM identity.users WHERE id = $1", user).fetch_optional(&mut *conn).await?;
    Ok(AuditLine { action: "USER_TOKENS_REVOKED", target: user, label: handle, details: json!({ "reason": reason }) })
}

/// A lost phone: an admin turns someone's second factor off (never their own, never an admin's); their sessions end,
/// their tokens and apps stay; they're told.
///
/// # Errors
/// As Java's `TwoFactorService.resetByAdmin`; the database's, Redis's.
pub async fn reset_two_factor(
    conn: &mut PgConnection,
    redis: &ConnectionManager,
    actor: Uuid,
    user: Uuid,
    reason: &str,
    now: OffsetDateTime,
) -> Result<AuditLine, Error> {
    let now = micros(now);
    if user == actor {
        return Err(Refusal::CannotResetOwnTwoFactor.into());
    }
    let a = sqlx::query!("SELECT platform_role AS role, display_name, handle FROM identity.users WHERE id = $1", user)
        .fetch_optional(&mut *conn)
        .await?;
    if let Some(a) = a.as_ref().filter(|a| a.role == "ADMIN") {
        return Err(Refusal::AdminAccountTwoFactor(a.display_name.clone()).into());
    }
    let on = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM identity.two_factor WHERE user_id = $1 AND confirmed_at IS NOT NULL) AS "on!""#,
        user
    )
    .fetch_one(&mut *conn)
    .await?;
    if !on {
        return Err(Refusal::TwoFactorNotOn.into());
    }
    sqlx::query!("DELETE FROM identity.two_factor_recovery_codes WHERE user_id = $1", user).execute(&mut *conn).await?;
    sqlx::query!("DELETE FROM identity.two_factor WHERE user_id = $1", user).execute(&mut *conn).await?;
    end_all(redis, conn, user).await?;
    let notice = Notice {
        kind: "TWO_FACTOR_RESET",
        // one builder with the server's reset (#1338), in the design lead's words, so the two can't drift
        title: crate::two_factor_off::TITLE.to_owned(),
        body: crate::two_factor_off::body(crate::two_factor_off::By::Admin, now),
        link: crate::two_factor_off::LINK.to_owned(),
        data: json!({}),
        dedup_key: format!("TWO_FACTOR_RESET:{user}:{}", notices::millis(now)),
    };
    notices::send(conn, notice, &[user]).await?;
    Ok(AuditLine {
        action: "USER_TWO_FACTOR_RESET",
        target: user,
        label: a.map(|a| a.handle),
        details: json!({ "reason": reason }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logins_follow_java_s_patterns() {
        assert!(login_well_formed("ana.silva_2"));
        assert!(!login_well_formed("ab"), "three at least");
        assert!(!login_well_formed("-ana"), "a letter or digit first");
        assert!(!login_well_formed("Ana"), "lower case (the caller lowers it)");
        assert!(forty_two_login_well_formed("ana-s"));
        assert!(!forty_two_login_well_formed("ana.s"));
    }

    #[test]
    fn temporary_passwords_are_fourteen_unambiguous_characters() {
        let p = random_from(TEMPORARY_ALPHABET, 14);
        assert_eq!(p.len(), 14);
        assert!(p.bytes().all(|b| TEMPORARY_ALPHABET.contains(&b)));
        assert_eq!(TEMPORARY_ALPHABET.len(), 55);
    }

    #[test]
    fn remove_posts_reaches_back_as_asked() {
        let now = OffsetDateTime::UNIX_EPOCH + Duration::days(30);
        assert_eq!(remove_posts_since(None, now), Ok(None));
        assert_eq!(remove_posts_since(Some("DAY"), now), Ok(Some(now - Duration::hours(24))));
        assert_eq!(remove_posts_since(Some("ALL"), now), Ok(Some(OffsetDateTime::UNIX_EPOCH)));
        assert_eq!(remove_posts_since(Some("YEAR"), now), Err(Refusal::RemovePostsInvalid));
    }
}
