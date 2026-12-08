//! PostgreSQL access for the Rust backend.
//!
//! The Java backend's Flyway migrations own the schema (one PostgreSQL schema per module) until E61-S12: this crate
//! only reads and writes rows, and never runs DDL. Queries use sqlx's checked macros with the committed offline
//! cache (see backend-rs/README.md, "Queries and the .sqlx cache").

use std::time::Duration;

use sqlx::postgres::{PgConnectOptions, PgPoolOptions};

pub use sqlx::PgPool;

/// Where to connect: the same settings the Java backend reads (`DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`,
/// `DB_PASSWORD`).
#[derive(Clone)]
pub struct DbConfig {
    pub host: String,
    pub port: u16,
    pub name: String,
    pub user: String,
    pub password: String,
    pub max_connections: u32,
}

impl std::fmt::Debug for DbConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DbConfig")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("name", &self.name)
            .field("user", &self.user)
            .field("password", &"<redacted>")
            .field("max_connections", &self.max_connections)
            .finish()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("{0} is not set")]
    Missing(&'static str),
    #[error("{name} is not a valid number: {value:?}")]
    NotANumber { name: &'static str, value: String },
}

impl DbConfig {
    /// Reads the settings through `var` (normally `std::env::var`), so tests don't touch the process environment.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let text = |name: &str, default: &str| var(name).unwrap_or_else(|| default.to_owned());
        Ok(Self {
            host: text("DB_HOST", "localhost"),
            port: parse_number(&var, "DB_PORT", 5432)?,
            name: text("DB_NAME", "vclubroom"),
            user: text("DB_USER", "vclubroom"),
            password: var("DB_PASSWORD").ok_or(ConfigError::Missing("DB_PASSWORD"))?,
            max_connections: parse_number(&var, "DB_MAX_CONNECTIONS", 5)?,
        })
    }
}

fn parse_number<T: std::str::FromStr>(
    var: impl Fn(&str) -> Option<String>,
    name: &'static str,
    default: T,
) -> Result<T, ConfigError> {
    match var(name) {
        None => Ok(default),
        Some(value) => value.parse().map_err(|_| ConfigError::NotANumber { name, value }),
    }
}

/// A pool that connects lazily: the service starts (and answers `/health`) while PostgreSQL is still coming up, and
/// `/health/ready` reports when it can reach it.
#[must_use]
pub fn connect_lazy(config: &DbConfig) -> PgPool {
    let options = PgConnectOptions::new()
        .host(&config.host)
        .port(config.port)
        .database(&config.name)
        .username(&config.user)
        .password(&config.password)
        .application_name("vclubroom-backend-rs");
    PgPoolOptions::new()
        .max_connections(config.max_connections)
        .acquire_timeout(Duration::from_secs(3))
        .connect_lazy_with(options)
}

/// Whether the database answers.
pub async fn ping(pool: &PgPool) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT 1").execute(pool).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn vars(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
        move |k| map.get(k).cloned()
    }

    #[test]
    fn defaults_match_the_java_backend() {
        let c = DbConfig::from_vars(vars(&[("DB_PASSWORD", "s")])).unwrap();
        assert_eq!(
            (c.host.as_str(), c.port, c.name.as_str(), c.user.as_str()),
            ("localhost", 5432, "vclubroom", "vclubroom")
        );
    }

    #[test]
    fn needs_a_password() {
        assert!(matches!(DbConfig::from_vars(vars(&[])), Err(ConfigError::Missing("DB_PASSWORD"))));
    }

    #[test]
    fn rejects_a_bad_port_and_never_prints_the_password() {
        let err = DbConfig::from_vars(vars(&[("DB_PASSWORD", "s"), ("DB_PORT", "x")])).unwrap_err();
        assert!(matches!(err, ConfigError::NotANumber { name: "DB_PORT", .. }));
        let c = DbConfig::from_vars(vars(&[("DB_PASSWORD", "hunter2")])).unwrap();
        assert!(!format!("{c:?}").contains("hunter2"));
    }

    #[tokio::test]
    async fn a_lazy_pool_does_not_connect_until_used() {
        let c = DbConfig::from_vars(vars(&[("DB_PASSWORD", "s"), ("DB_HOST", "127.0.0.1"), ("DB_PORT", "1")])).unwrap();
        let pool = connect_lazy(&c);
        assert!(ping(&pool).await.is_err());
    }
}
