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

/// The outbox kind that asks Java to end a person's sessions started before a moment (`identity.sessions_end`,
/// `{userId, before}`): a sign-in after the reset survives a late delivery.
pub const SESSIONS_END: &str = "identity.sessions_end";

/// Why the reset failed.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("the database: {0}")]
    Db(#[from] sqlx::Error),
    #[error("ending the sessions: {0}")]
    Sessions(String),
}

/// Turns `login`'s two-factor login off, signs them out everywhere, audited as "Clubroom setup", and emails them
/// (`identity::two_factor_off`'s words). With it, how many of Java's session index members for them couldn't be read
/// (#1827: never a reason to fail the break-glass; Java ends those sessions while it runs).
///
/// # Errors
/// The database's, Redis's.
pub async fn reset_two_factor(
    pool: &platform::db::PgPool,
    redis: &platform::kv::ConnectionManager,
    login: &str,
    now: OffsetDateTime,
) -> Result<(Outcome, usize), Error> {
    let mut tx = pool.begin().await?;
    let Some(person) = identity::find_by_login(&mut tx, login).await? else {
        return Ok((Outcome::NoAccount(login.to_owned()), 0));
    };
    identity::reset_two_factor(&mut tx, person.id).await?;
    // #1338 (the code review): whoever is signed in with the lost factor is signed out too, as Java's admin reset does.
    // #1827: in both stores, here and now, so a Rust session (BACKEND_RS_WHOAMI=rust, or Java off) ends with Java's,
    // and push unbinds the lost phone's devices (identity.signed_out). Java still hears it while it runs (its
    // SessionsEndBridge ends what it holds signed in before the reset; by then nothing is left).
    // A stray member of Java's index never stops it (#1827's review): it's counted and said, not failed on.
    let (_, unreadable) =
        identity::revocation::revoke_all_break_glass(redis, &mut tx, person.id).await.map_err(Error::Sessions)?;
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
        // the design lead's words, shared with an admin's reset (#597 B1a)
        title: identity::two_factor_off::TITLE.to_owned(),
        body: Some(identity::two_factor_off::body(identity::two_factor_off::By::Server, now)),
        link: Some(identity::two_factor_off::LINK.to_owned()),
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
    if unreadable > 0 {
        eprintln!(
            "{unreadable} entries in Java's session index for @{} couldn't be read; Java ends those sessions while it \
             runs, or remove them with SREM {} <member>",
            person.login,
            identity::revocation::keys::java_index(person.id)
        );
    }
    Ok((Outcome::Reset(person.login), unreadable))
}

/// `admin reset-two-factor <login>`.
pub async fn run(args: &[String]) -> ExitCode {
    let [command, login] = args else {
        eprintln!("usage: admin reset-two-factor <login>");
        return ExitCode::from(2);
    };
    if command != "reset-two-factor" {
        eprintln!(
            "unknown admin command {command:?}: `admin reset-two-factor <login>` or `admin leaked-invites [--revoke]`"
        );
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
    let redis = match platform::kv::RedisConfig::from_vars(var)
        .map_err(|e| e.to_string())
        .and_then(|c| platform::kv::connect_lazy(&c, std::time::Duration::from_secs(2)).map_err(|e| e.to_string()))
    {
        Ok(redis) => redis,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::FAILURE;
        }
    };
    let login = login.trim_start_matches('@');
    match reset_two_factor(&pool, &redis, login, OffsetDateTime::now_utc()).await {
        Ok((outcome, _)) => {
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
    }
}
