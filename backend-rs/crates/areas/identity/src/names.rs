//! Clubroom names and whether 42 logins show (#597 A; Java's `ClubroomNameService` and `HandleRules`, U-15, E37-S05).
//! One platform setting: SHOWN (everyone's 42 login shows, the launch value) or HIDDEN (profiles show the Clubroom
//! name; each person may show their login). An admin's per-person choice wins in both modes and locks the person's
//! own switch. A name changes once every 30 days; the one given up is kept for its owner as long (retired handles).
//! #1172 (FD-12): a 42 login is never anyone else's Clubroom name. Taking a login back at a 42 sign-in or link stays
//! with the 42 sign-in (a later slice).

use domain::problem::Problem;
use platform::outbox::{self, Target};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

pub const SHOWN: &str = "SHOWN";
pub const HIDDEN: &str = "HIDDEN";
const SETTING: &str = "ft_logins_on_profiles";
/// How long a chosen name stays, and how long the one given up is kept for its owner.
pub const COOLDOWN: Duration = Duration::days(30);
/// notify's kind (`notify::dispatch::REQUESTED`; notify depends on clubs, which depends on this crate).
pub(crate) const NOTIFY_REQUESTED: &str = "notify.requested";

/// Words the app's own pages use, never a Clubroom name.
pub const RESERVED: [&str; 14] = [
    "admin",
    "support",
    "settings",
    "clubs",
    "community",
    "calendar",
    "messages",
    "me",
    "api",
    "login",
    "help",
    "about",
    "u",
    "c",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    UserNotFound,
    /// When a new name may be chosen (Java's `Instant.toString`).
    Cooldown(OffsetDateTime),
    Invalid,
    Reserved,
    IsA42Login,
    Taken,
    /// `ADMIN` or `PLATFORM`.
    Locked(&'static str),
    NotLinked,
    InvalidMode,
    InvalidVisibility,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        let (status, code, detail): (u16, &str, String) = match self {
            Self::UserNotFound => (404, "USER_NOT_FOUND", "We couldn't find that person.".into()),
            Self::Cooldown(at) => {
                (422, "HANDLE_COOLDOWN", format!("You can change it again on {}.", platform::instant::format(*at)))
            }
            Self::Invalid => (
                400,
                "HANDLE_INVALID",
                "Use 3 to 30 lowercase letters, numbers, dots or underscores, starting and ending with a letter or number."
                    .into(),
            ),
            Self::Reserved => (409, "HANDLE_RESERVED", "That name is reserved. Try another.".into()),
            Self::IsA42Login => (409, "HANDLE_IS_A_42_LOGIN", "That name is someone's 42 login. Try another.".into()),
            Self::Taken => (409, "HANDLE_TAKEN", "That name is taken. Try another.".into()),
            Self::Locked(by) => (
                422,
                "FT_LOGIN_LOCKED",
                if *by == "ADMIN" { "An admin hid your 42 login." } else { "Admins show 42 logins for everyone." }.into(),
            ),
            Self::NotLinked => (422, "FORTY_TWO_NOT_LINKED", "Your account isn't linked to 42.".into()),
            Self::InvalidMode => (400, "INVALID_MODE", "Choose whether the 42 login shows: SHOWN or HIDDEN.".into()),
            Self::InvalidVisibility => (
                400,
                "INVALID_VISIBILITY",
                "Choose whether their 42 login shows: SHOWN or HIDDEN, or null to follow Clubroom's setting.".into(),
            ),
        };
        Problem::new(status, code, detail)
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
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

// ---------------------------------------------------------------------------------------------------------------------
// Java's `HandleRules`

/// Stripped (Java's `String.strip`) and lower-cased.
#[must_use]
pub fn normalize(raw: Option<&str>) -> String {
    raw.map(domain::text::java_strip).unwrap_or_default().to_lowercase()
}

/// 3 to 30 of `a-z0-9._`, starting and ending with a letter or digit, never two dots in a row.
#[must_use]
pub fn well_formed(handle: &str) -> bool {
    let b = handle.as_bytes();
    let edge = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    (3..=30).contains(&b.len())
        && edge(b[0])
        && edge(b[b.len() - 1])
        && b.iter().all(|c| edge(*c) || *c == b'.' || *c == b'_')
        && !handle.contains("..")
}

/// What a generated name starts from: the display name with accents folded (João → joao), anything else turned into
/// single dots, trimmed to 28 so a number still fits. Empty when nothing usable is left.
#[must_use]
pub fn base(display_name: &str) -> String {
    let folded: String = display_name.nfd().filter(|c| !unicode_normalization::char::is_combining_mark(*c)).collect();
    let mut dotted = String::new();
    for c in folded.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            dotted.push(c);
        } else if !dotted.is_empty() && !dotted.ends_with('.') {
            dotted.push('.');
        }
    }
    while dotted.ends_with('.') {
        dotted.pop();
    }
    if dotted.len() > 28 {
        dotted.truncate(28);
        while dotted.ends_with('.') {
            dotted.pop();
        }
    }
    dotted
}

// ---------------------------------------------------------------------------------------------------------------------

/// SHOWN or HIDDEN.
///
/// # Errors
/// The database's.
pub async fn mode(conn: &mut PgConnection) -> Result<String, sqlx::Error> {
    Ok(sqlx::query_scalar!("SELECT value FROM identity.platform_settings WHERE key = $1", SETTING)
        .fetch_optional(&mut *conn)
        .await?
        .unwrap_or_else(|| SHOWN.to_owned()))
}

/// What Settings › Profile shows (Java's `MyName`). lockedBy: null, `PLATFORM` (logins show for everyone) or `ADMIN`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyName {
    pub handle: String,
    #[serde(with = "platform::instant::option")]
    pub changeable_from: Option<OffsetDateTime>,
    pub forty_two_login: Option<String>,
    pub show_forty_two_login: bool,
    pub platform_mode: String,
    pub locked_by: Option<&'static str>,
}

struct Person {
    id: Uuid,
    handle: String,
    display_name: String,
    handle_changed_at: Option<OffsetDateTime>,
    ft_login: Option<String>,
    ft_login_override: Option<String>,
    show_ft_login: bool,
}

impl Person {
    /// Whether their 42 login shows (U-15): an admin's SHOWN or HIDDEN, else the platform's, else their own choice.
    fn ft_login_visible(&self, platform_shows: bool) -> bool {
        if self.ft_login.is_none() {
            return false;
        }
        match self.ft_login_override.as_deref() {
            Some(o) => o == SHOWN,
            None => platform_shows || self.show_ft_login,
        }
    }

    fn locked_by(&self, mode: &str) -> Option<&'static str> {
        if self.ft_login_override.is_some() {
            Some("ADMIN")
        } else if mode == SHOWN {
            Some("PLATFORM")
        } else {
            None
        }
    }
}

async fn load(conn: &mut PgConnection, user: Uuid, lock: bool) -> Result<Person, Error> {
    let found = if lock {
        sqlx::query_as!(
            Person,
            "SELECT id, handle, display_name, handle_changed_at, ft_login, ft_login_override, show_ft_login
             FROM identity.users WHERE id = $1 FOR UPDATE",
            user
        )
        .fetch_optional(&mut *conn)
        .await?
    } else {
        sqlx::query_as!(
            Person,
            "SELECT id, handle, display_name, handle_changed_at, ft_login, ft_login_override, show_ft_login
             FROM identity.users WHERE id = $1",
            user
        )
        .fetch_optional(&mut *conn)
        .await?
    };
    found.ok_or_else(|| Refusal::UserNotFound.into())
}

fn view(p: &Person, mode: &str, now: OffsetDateTime) -> MyName {
    let from = p.handle_changed_at.map(|at| at + COOLDOWN).filter(|from| *from > now);
    MyName {
        handle: p.handle.clone(),
        changeable_from: from,
        forty_two_login: p.ft_login.clone(),
        show_forty_two_login: p.ft_login_visible(mode == SHOWN),
        platform_mode: mode.to_owned(),
        locked_by: p.locked_by(mode),
    }
}

/// My Clubroom name.
///
/// # Errors
/// `USER_NOT_FOUND`; the database's.
pub async fn mine(conn: &mut PgConnection, user: Uuid, now: OffsetDateTime) -> Result<MyName, Error> {
    let p = load(conn, user, false).await?;
    let mode = mode(conn).await?;
    Ok(view(&p, &mode, now))
}

/// Nobody else's name, sign-in login or 42 login, and not given up lately by someone else.
async fn free(conn: &mut PgConnection, handle: &str, me: Uuid) -> Result<bool, sqlx::Error> {
    if RESERVED.contains(&handle) {
        return Ok(false);
    }
    sqlx::query_scalar!(
        r#"SELECT NOT EXISTS (SELECT 1 FROM identity.users
                              WHERE (lower(handle) = lower($1) OR lower(login) = lower($1) OR lower(ft_login) = lower($1))
                                AND id <> $2)
              AND NOT EXISTS (SELECT 1 FROM identity.retired_handles
                              WHERE lower(handle) = lower($1) AND user_id <> $2 AND until > now()) AS "free!""#,
        handle,
        me
    )
    .fetch_one(&mut *conn)
    .await
}

async fn someone_elses_42_login(conn: &mut PgConnection, handle: &str, me: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM identity.users WHERE lower(ft_login) = lower($1) AND id <> $2) AS "taken!""#,
        handle,
        me
    )
    .fetch_one(&mut *conn)
    .await
}

/// ana.lopes, then ana.lopes2, ana.lopes3…; "li" becomes li2; nothing usable becomes member2, member3…
async fn generate(conn: &mut PgConnection, display_name: &str, me: Uuid) -> Result<String, sqlx::Error> {
    let base = base(display_name);
    let usable = base.chars().next().is_some_and(|c| c.is_ascii_alphanumeric());
    let stem = if usable { base } else { "member".to_owned() };
    if stem.len() >= 3 && free(conn, &stem, me).await? {
        return Ok(stem);
    }
    let mut n = 2u32;
    loop {
        let candidate = format!("{stem}{n}");
        if well_formed(&candidate) && free(conn, &candidate, me).await? {
            return Ok(candidate);
        }
        n += 1;
    }
}

async fn change_handle(
    conn: &mut PgConnection,
    user: Uuid,
    handle: &str,
    auto: bool,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE identity.users SET handle = $2, handle_auto = $3,
                handle_changed_at = CASE WHEN $3 THEN handle_changed_at ELSE $4 END, updated_at = $4, version = version + 1
         WHERE id = $1",
        user,
        handle,
        auto,
        now
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Settings › Profile: another Clubroom name, once every 30 days. The one given up is kept for me as long.
///
/// # Errors
/// `USER_NOT_FOUND`, `HANDLE_COOLDOWN`, `HANDLE_INVALID`, `HANDLE_RESERVED`, `HANDLE_IS_A_42_LOGIN`, `HANDLE_TAKEN`;
/// the database's.
pub async fn change(
    conn: &mut PgConnection,
    user: Uuid,
    raw: Option<&str>,
    now: OffsetDateTime,
) -> Result<MyName, Error> {
    let now = micros(now);
    let p = load(conn, user, true).await?;
    let handle = normalize(raw);
    let mode = mode(conn).await?;
    if handle == p.handle {
        return Ok(view(&p, &mode, now));
    }
    if let Some(at) = p.handle_changed_at
        && at + COOLDOWN > now
    {
        return Err(Refusal::Cooldown(at + COOLDOWN).into());
    }
    if !well_formed(&handle) {
        return Err(Refusal::Invalid.into());
    }
    if RESERVED.contains(&handle.as_str()) {
        return Err(Refusal::Reserved.into());
    }
    if someone_elses_42_login(conn, &handle, user).await? {
        return Err(Refusal::IsA42Login.into());
    }
    if !free(conn, &handle, user).await? {
        return Err(Refusal::Taken.into());
    }
    sqlx::query!(
        "INSERT INTO identity.retired_handles (handle, user_id, until) VALUES ($1, $2, $3)
         ON CONFLICT (handle) DO UPDATE SET user_id = excluded.user_id, until = excluded.until",
        p.handle,
        user,
        now + COOLDOWN
    )
    .execute(&mut *conn)
    .await?;
    // two people choosing the same free name at once: the second gets HANDLE_TAKEN, never a 500
    match change_handle(conn, user, &handle, false, now).await {
        Err(sqlx::Error::Database(e)) if e.constraint() == Some("ux_users_handle") => return Err(Refusal::Taken.into()),
        other => other?,
    }
    mine(conn, user, now).await
}

/// "Show my 42 login on my profile": only while logins are hidden and no admin decided for them.
///
/// # Errors
/// `USER_NOT_FOUND`, `FT_LOGIN_LOCKED`, `FORTY_TWO_NOT_LINKED`; the database's.
pub async fn choose_show(
    conn: &mut PgConnection,
    user: Uuid,
    show: bool,
    now: OffsetDateTime,
) -> Result<MyName, Error> {
    let now = micros(now);
    let p = load(conn, user, true).await?;
    let mode = mode(conn).await?;
    if let Some(by) = p.locked_by(&mode) {
        return Err(Refusal::Locked(by).into());
    }
    if p.ft_login.is_none() {
        return Err(Refusal::NotLinked.into());
    }
    sqlx::query!(
        "UPDATE identity.users SET show_ft_login = $2, updated_at = $3, version = version + 1 WHERE id = $1",
        user,
        show,
        now
    )
    .execute(&mut *conn)
    .await?;
    mine(conn, user, now).await
}

/// How many people a switch to HIDDEN gives a made-up name to (for the confirm dialog).
///
/// # Errors
/// The database's.
pub async fn to_rename(conn: &mut PgConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM identity.users WHERE ft_login IS NOT NULL AND lower(handle) = lower(ft_login)"#
    )
    .fetch_one(&mut *conn)
    .await
}

#[allow(clippy::too_many_arguments)] // a notice's fields, one by one
async fn tell(
    conn: &mut PgConnection,
    kind: &str,
    to: Uuid,
    title: String,
    body: String,
    link: String,
    data: Value,
    dedup_key: String,
) -> Result<(), sqlx::Error> {
    let request = json!({
        "draft": { "type": kind, "title": title, "body": body, "link": link, "data": data, "dedupKey": dedup_key },
        "recipients": [to],
        "actorId": Value::Null,
        "throughBusy": false,
    });
    outbox::append(conn, Target::Rust, NOTIFY_REQUESTED, &request).await.map(|_| ())
}

fn millis(at: OffsetDateTime) -> i128 {
    at.unix_timestamp_nanos() / 1_000_000
}

/// #597 B1a (Java's `ClubroomNameService.overrideFortyTwoLogin`): an admin shows or hides one person's 42 login
/// (blank: the platform's choice again). Hiding it hides it from the Clubroom name too: a name that is the 42 login
/// is replaced by a made-up one. The person is told when what shows changes. The value set.
///
/// # Errors
/// `INVALID_VISIBILITY`, `USER_NOT_FOUND`, `FORTY_TWO_NOT_LINKED`; the database's.
pub async fn override_forty_two_login(
    conn: &mut PgConnection,
    user: Uuid,
    raw: &str,
    now: OffsetDateTime,
) -> Result<Option<String>, Error> {
    let value = Some(domain::text::java_strip(raw).to_uppercase()).filter(|v| !v.is_empty());
    if value.as_deref().is_some_and(|v| v != SHOWN && v != HIDDEN) {
        return Err(Refusal::InvalidVisibility.into());
    }
    let mut p = load(conn, user, true).await?;
    let Some(login) = p.ft_login.clone() else { return Err(Refusal::NotLinked.into()) };
    let platform_shows = mode(conn).await? == SHOWN;
    let before = p.ft_login_visible(platform_shows);
    let now = micros(now);
    sqlx::query!(
        "UPDATE identity.users SET ft_login_override = $2, updated_at = $3, version = version + 1 WHERE id = $1",
        user,
        value,
        now
    )
    .execute(&mut *conn)
    .await?;
    p.ft_login_override.clone_from(&value);
    let after = p.ft_login_visible(platform_shows);
    if !after && p.handle.eq_ignore_ascii_case(&login) {
        let handle = generate(conn, &p.display_name, p.id).await?;
        change_handle(conn, p.id, &handle, true, now).await?;
        p.handle = handle;
    }
    if before != after {
        let millis = millis(now);
        if after {
            let key = format!("FT_LOGIN_SHOWN_BY_ADMIN:{user}:{millis}");
            // the design lead (B1a)
            let body = "A Clubroom admin made it visible again.".to_owned();
            let link = format!("/u/id/{user}"); // #1641: a stored link names the person by id
            let title = "Your 42 login shows on your profile again".to_owned();
            tell(conn, "FT_LOGIN_SHOWN_BY_ADMIN", user, title, body, link, json!({}), key).await?;
        } else {
            let key = format!("FT_LOGIN_HIDDEN_BY_ADMIN:{user}:{millis}");
            let body = format!("Your profile shows @{} instead.", p.handle);
            let title = "A Clubroom admin hid your 42 login".to_owned();
            tell(conn, "FT_LOGIN_HIDDEN_BY_ADMIN", user, title, body, "/settings/profile".into(), json!({}), key)
                .await?;
        }
    }
    Ok(value)
}

/// The admin switch. To HIDDEN: everyone whose Clubroom name is their 42 login gets one made from their display name,
/// and is told. To SHOWN: everyone whose login was hidden is told it shows again. How many were affected; the mode
/// after.
///
/// # Errors
/// `INVALID_MODE`; the database's.
pub async fn switch_to(
    conn: &mut PgConnection,
    raw: Option<&str>,
    now: OffsetDateTime,
) -> Result<(String, i64), Error> {
    let now = micros(now);
    let target = raw.map(domain::text::java_strip).unwrap_or_default().to_uppercase();
    if target != SHOWN && target != HIDDEN {
        return Err(Refusal::InvalidMode.into());
    }
    let current = mode(conn).await?;
    if target == current {
        return Ok((current, 0));
    }
    let linked = sqlx::query_as!(
        Person,
        "SELECT id, handle, display_name, handle_changed_at, ft_login, ft_login_override, show_ft_login
         FROM identity.users WHERE ft_login IS NOT NULL ORDER BY id FOR UPDATE",
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut affected = 0;
    for p in linked {
        let login = p.ft_login.clone().unwrap_or_default();
        if target == HIDDEN {
            if !p.handle.eq_ignore_ascii_case(&login) || p.ft_login_visible(false) {
                continue; // they show it anyway (or an admin does)
            }
            let handle = generate(conn, &p.display_name, p.id).await?;
            change_handle(conn, p.id, &handle, true, now).await?;
            let title = format!("Your Clubroom name is @{handle}");
            let body = format!(
                "Admins now hide 42 logins on profiles, so your profile shows @{handle} instead of your 42 login. Your \
                 profile address changed to /u/{handle}. You can pick another name or show your 42 login in Settings › \
                 Profile."
            );
            let key = format!("CLUBROOM_NAME_ASSIGNED:{}:{}", p.id, millis(now));
            let data = json!({ "handle": handle });
            tell(conn, "CLUBROOM_NAME_ASSIGNED", p.id, title, body, "/settings/profile".into(), data, key).await?;
            affected += 1;
        } else if !p.ft_login_visible(false) && p.ft_login_override.is_none() {
            let title = "Your 42 login shows on your profile again".to_owned();
            let body = format!(
                "Admins now show 42 logins for everyone, so your profile shows {login} again. Your Clubroom name stays @{}.",
                p.handle
            );
            let key = format!("FT_LOGIN_SHOWN_AGAIN:{}:{}", p.id, millis(now));
            // Java's AppLinks.profile: /u/<handle>. No frontend route serves /u/id/… yet; both backends move to the id
            // form with #1641's route.
            let link = format!("/u/{}", p.handle);
            tell(conn, "FT_LOGIN_SHOWN_AGAIN", p.id, title, body, link, json!({}), key).await?;
            affected += 1;
        }
    }
    sqlx::query!(
        "UPDATE identity.platform_settings SET value = $1, updated_at = now() WHERE key = $2",
        target,
        SETTING
    )
    .execute(&mut *conn)
    .await?;
    Ok((target, affected))
}

pub(crate) fn micros(t: OffsetDateTime) -> OffsetDateTime {
    t.replace_nanosecond(t.nanosecond() / 1000 * 1000).unwrap_or(t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handle_rules_as_java_s() {
        assert!(well_formed("ana.lopes") && well_formed("a_1") && !well_formed("ab") && !well_formed("ana..l"));
        assert!(!well_formed(".ana") && !well_formed("ana_") && !well_formed("Ana") && !well_formed(&"a".repeat(31)));
        assert_eq!(base("João Lopes"), "joao.lopes");
        assert_eq!(base("  --Li--  "), "li");
        assert_eq!(base("😀"), "");
        assert_eq!(base(&"x y".repeat(20)).len(), 28);
        assert_eq!(normalize(Some("  Ana.Lopes ")), "ana.lopes");
    }

    #[test]
    fn refusals_say_java_s_words() {
        let at = time::macros::datetime!(2027-01-13 10:00 UTC);
        assert_eq!(
            Refusal::Cooldown(at).problem().detail.as_deref(),
            Some("You can change it again on 2027-01-13T10:00:00Z.")
        );
        assert_eq!(Refusal::Locked("ADMIN").problem().detail.as_deref(), Some("An admin hid your 42 login."));
    }
}
