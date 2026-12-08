//! Redis, shared with the Java backend: the rate-limit buckets now; presence, sessions and the realtime channel as
//! their areas move (ARCHITECTURE.md §9).

use std::time::Duration;

pub use redis::aio::ConnectionManager;
use redis::aio::ConnectionManagerConfig;

use crate::config::{ConfigError, number, text};

/// Where Redis is: the Java backend's `REDIS_HOST` and `REDIS_PORT`.
#[derive(Debug, Clone)]
pub struct RedisConfig {
    pub host: String,
    pub port: u16,
}

impl RedisConfig {
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        Ok(Self { host: text(&var, "REDIS_HOST", "localhost"), port: number(&var, "REDIS_PORT", 6379)? })
    }

    #[must_use]
    pub fn url(&self) -> String {
        format!("redis://{}:{}/", self.host, self.port)
    }
}

/// A connection that opens on first use and reopens after a failure. Connecting and each command give up after
/// `timeout`, so a Redis outage delays a request by at most that much: the callers that can carry on without Redis
/// (the rate limiter fails open, as Java's does) then do.
pub fn connect_lazy(config: &RedisConfig, timeout: Duration) -> Result<ConnectionManager, redis::RedisError> {
    let client = redis::Client::open(config.url())?;
    let settings = ConnectionManagerConfig::new()
        .set_connection_timeout(Some(timeout))
        .set_response_timeout(Some(timeout))
        .set_number_of_retries(1)
        .set_max_delay(Duration::from_millis(100));
    ConnectionManager::new_lazy_with_config(client, settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::vars;

    #[test]
    fn defaults_match_the_java_backend() {
        assert_eq!(RedisConfig::from_vars(vars(&[])).unwrap().url(), "redis://localhost:6379/");
        assert_eq!(RedisConfig::from_vars(vars(&[("REDIS_HOST", "redis")])).unwrap().url(), "redis://redis:6379/");
    }
}
