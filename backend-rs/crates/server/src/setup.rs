//! Commands for whoever runs the server (#1338): the break-glass for a sole admin who lost their phone and recovery
//! codes. `vclubroom-backend admin reset-two-factor <login>`, run where the backend's environment is (its database).

use std::process::ExitCode;

use time::OffsetDateTime;

/// What the command printed, and whether it worked.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Reset(String),
    NoAccount(String),
}

impl Outcome {
    #[must_use]
    pub fn line(&self) -> String {
        match self {
            Self::Reset(login) => format!(
                "Two-factor login is off for @{login}. They've been emailed. They set it up again at their next login."
            ),
            Self::NoAccount(login) => format!("No account @{login}."),
        }
    }
}

/// The `TWO_FACTOR_RESET` email's day, as Java writes it ("13 Dec 2026", Lisbon).
fn day(at: OffsetDateTime) -> String {
    jiff::Timestamp::from_second(at.unix_timestamp())
        .ok()
        .and_then(|t| jiff::tz::TimeZone::get("Europe/Lisbon").ok().map(|z| t.to_zoned(z)))
        .map_or_else(String::new, |z| z.strftime("%-d %b %Y").to_string())
}

/// The outbox kind that asks Java to end a person's sessions started before a moment (`identity.sessions_end`,
/// `{userId, before}`): a sign-in after the reset survives a late delivery.
pub const SESSIONS_END: &str = "identity.sessions_end";

/// Turns `login`'s two-factor login off, audited as "Clubroom setup", and emails them (Java's `TWO_FACTOR_RESET` words).
///
/// # Errors
/// The database's.
pub async fn reset_two_factor(
    pool: &platform::db::PgPool,
    login: &str,
    now: OffsetDateTime,
) -> Result<Outcome, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let Some(person) = identity::find_by_login(&mut tx, login).await? else {
        return Ok(Outcome::NoAccount(login.to_owned()));
    };
    identity::reset_two_factor(&mut tx, person.id).await?;
    // #1338 (the code review): whoever is signed in with the lost factor is signed out too, as Java's admin reset does.
    // Sessions live in Spring Session (Java's), so Java ends them from the outbox (identity's SessionsEndBridge).
    platform::outbox::append(
        &mut tx,
        platform::outbox::Target::Java,
        SESSIONS_END,
        &serde_json::json!({
            "userId": person.id,
            "before": platform::instant::format(now)
        }),
    )
    .await?;
    admin::audit::record(
        &mut tx,
        admin::audit::Entry {
            actor: admin::audit::SETUP_ACTOR,
            action: "USER_TWO_FACTOR_RESET",
            target_type: "USER",
            target_id: person.id.to_string(),
            label: Some(person.login.clone()),
            details: serde_json::json!({ "reason": "Reset on the server (break-glass)", "by": "Clubroom setup" }),
        },
        now,
    )
    .await?;
    let draft = notify::Draft {
        kind: notify::Type::TwoFactorReset,
        title: "Two-factor sign-in was turned off on your account".to_owned(),
        body: Some(format!(
            "An administrator reset it on {}, after a request about a lost phone. If this wasn't you, change your \
             password and tell us. Turn it on again in Settings › Two-factor sign-in.",
            day(now)
        )),
        link: Some("/settings/security".to_owned()),
        data: serde_json::json!({}),
        dedup_key: format!(
            "TWO_FACTOR_RESET:{}:{}",
            person.id,
            now.unix_timestamp() * 1000 + i64::from(now.millisecond())
        ),
    };
    let request = notify::Request { draft, recipients: vec![person.id], actor_id: None, through_busy: false };
    notify::request(&mut tx, &request).await?;
    tx.commit().await?;
    Ok(Outcome::Reset(person.login))
}

/// `admin reset-two-factor <login>`.
pub async fn run(args: &[String]) -> ExitCode {
    let [command, login] = args else {
        eprintln!("usage: admin reset-two-factor <login>");
        return ExitCode::from(2);
    };
    if command != "reset-two-factor" {
        eprintln!("unknown admin command {command:?}: `admin reset-two-factor <login>`");
        return ExitCode::from(2);
    }
    let var = |k: &str| std::env::var(k).ok();
    let pool = match platform::db::DbConfig::from_vars(var) {
        Ok(db) => platform::db::connect_lazy(&db),
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::FAILURE;
        }
    };
    let login = login.trim_start_matches('@');
    match reset_two_factor(&pool, login, OffsetDateTime::now_utc()).await {
        Ok(outcome) => {
            println!("{}", outcome.line());
            if matches!(outcome, Outcome::Reset(_)) { ExitCode::SUCCESS } else { ExitCode::from(1) }
        }
        Err(e) => {
            eprintln!("couldn't reset two-factor login: {e}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_lines_are_the_specs() {
        assert_eq!(
            Outcome::Reset("ana".into()).line(),
            "Two-factor login is off for @ana. They've been emailed. They set it up again at their next login."
        );
        assert_eq!(Outcome::NoAccount("bo".into()).line(), "No account @bo.");
        assert_eq!(day(time::macros::datetime!(2026-12-13 23:30 UTC)), "13 Dec 2026");
    }
}
