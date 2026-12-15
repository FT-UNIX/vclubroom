//! Rate limits (Java's E20-S03 and E25-S03), in the same Redis buckets as the Java backend, so a person's requests
//! count once whichever backend serves them: same keys (`ratelimit:<bucket>`), same script, same limits.
//!
//! Each request takes one token from every bucket it falls in, or from none when one of them is empty. Buckets refill
//! continuously and expire once full. Refusals are counted per minute (`ratelimit:refused:<minute>`) for the admin
//! health card. Without Redis, everything is let through rather than refused, as in Java.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::config::{ConfigError, number};
use crate::kv::ConnectionManager;

/// KEYS: the buckets. ARGV: burst and per-second refill of each. Returns allowed, limit, remaining, reset, retry.
/// Java's script, character for character (a test compares them while Java's exists): the two backends share buckets.
pub const TAKE: &str = r"local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local buckets, allowed = {}, 1
for i = 1, #KEYS do
  local burst, rate = tonumber(ARGV[2 * i - 1]), tonumber(ARGV[2 * i])
  local saved = redis.call('HMGET', KEYS[i], 'tokens', 'at')
  local tokens, at = tonumber(saved[1]), tonumber(saved[2])
  if tokens == nil then tokens, at = burst, now end
  tokens = math.min(burst, tokens + math.max(0, now - at) / 1000 * rate)
  if tokens < 1 then allowed = 0 end
  buckets[i] = {tokens, burst, rate}
end
local tightest, retry = 1, 0
for i = 1, #KEYS do
  local b = buckets[i]
  if allowed == 1 then b[1] = b[1] - 1 end
  redis.call('HSET', KEYS[i], 'tokens', tostring(b[1]), 'at', tostring(now))
  redis.call('PEXPIRE', KEYS[i], math.ceil(b[2] / b[3] * 1000) + 1000)
  if b[1] < 1 then retry = math.max(retry, math.ceil((1 - b[1]) / b[3])) end
  if b[1] / b[2] < buckets[tightest][1] / buckets[tightest][2] then tightest = i end
end
local b = buckets[tightest]
return {allowed, b[2], math.max(0, math.floor(b[1])), math.ceil((b[2] - b[1]) / b[3]), retry}
";

/// A bucket of `burst` requests, refilled at `per_hour` an hour.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limit {
    pub burst: u32,
    pub per_hour: u32,
}

impl Limit {
    #[must_use]
    pub fn per_second(self) -> f64 {
        f64::from(self.per_hour) / 3600.0
    }
}

/// The limits, the same as Java's `app.rate-limits` (application.yml; a test compares them while that file exists).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// Each token.
    pub token: Limit,
    /// Each token's changes.
    pub token_writes: Limit,
    /// All the tokens of one person together.
    pub user: Limit,
    /// `/api/public` without signing in, per IP.
    pub anonymous: Limit,
    /// Every change a signed-in browser makes, per person.
    pub session_writes: Limit,
    /// Chat messages, on top of `session_writes`.
    pub chat_messages: Limit,
    /// Reports, on top of `session_writes`.
    pub reports: Limit,
    /// "Forgot password?" and support requests without signing in, per IP, on top of the address's own bucket.
    pub password_resets: Limit,
    /// The Rust backend's public routes under `/api/public/`, per IP (not Java's: see [`Limits::from_vars`]).
    pub public: Limit,
}

impl Default for Limits {
    fn default() -> Self {
        let l = |burst, per_hour| Limit { burst, per_hour };
        Self {
            token: l(60, 1000),
            token_writes: l(10, 60),
            user: l(120, 2000),
            anonymous: l(60, 3600),
            session_writes: l(60, 1200),
            chat_messages: l(30, 600),
            reports: l(5, 20),
            password_resets: l(20, 200), // #1238: campus-sized, as Java
            public: l(600, 36_000),
        }
    }
}

impl Limits {
    /// Java's limits, plus the public routes' per-address limit from `RATE_LIMIT_PUBLIC_BURST` (600) and
    /// `RATE_LIMIT_PUBLIC_PER_HOUR` (36000): ten times Java's anonymous one. A public route can't tell who is
    /// calling, so everyone behind one address shares it, signed in or not, and a campus puts hundreds of people
    /// behind one NAT. It has its own key (`public-ip:<address>`), because a bucket shared with Java's smaller
    /// `ip:` one would be capped at Java's burst. nginx's micro-cache keeps most bursts from reaching it at all.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let defaults = Self::default();
        Ok(Self {
            public: Limit {
                burst: number(&var, "RATE_LIMIT_PUBLIC_BURST", defaults.public.burst)?,
                per_hour: number(&var, "RATE_LIMIT_PUBLIC_PER_HOUR", defaults.public.per_hour)?,
            },
            ..defaults
        })
    }
}

/// One bucket a request takes from: `key` without the `ratelimit:` prefix, such as `token:<id>` or `ip:<address>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bucket {
    pub key: String,
    pub limit: Limit,
}

/// What the `RateLimit-*` headers say, about the bucket closest to empty.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Decision {
    pub allowed: bool,
    /// 0 when nothing was checked (Redis was down): then no `RateLimit-*` headers.
    pub limit: u64,
    pub remaining: u64,
    pub reset_seconds: u64,
    pub retry_after_seconds: u64,
}

impl Decision {
    /// Let through without checking.
    pub const UNCHECKED: Self =
        Self { allowed: true, limit: 0, remaining: 0, reset_seconds: 0, retry_after_seconds: 0 };
}

/// The buckets in Redis, or nothing (`off`, for tests that aren't about rate limits).
#[derive(Clone)]
pub struct RateLimiter {
    redis: Option<ConnectionManager>,
    script: Arc<redis::Script>,
    pub limits: Limits,
}

impl std::fmt::Debug for RateLimiter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RateLimiter")
            .field("redis", &self.redis.is_some())
            .field("limits", &self.limits)
            .finish_non_exhaustive()
    }
}

impl RateLimiter {
    #[must_use]
    pub fn new(redis: ConnectionManager, limits: Limits) -> Self {
        Self { redis: Some(redis), script: Arc::new(redis::Script::new(TAKE)), limits }
    }

    /// Lets everything through.
    #[must_use]
    pub fn off() -> Self {
        Self { redis: None, script: Arc::new(redis::Script::new(TAKE)), limits: Limits::default() }
    }

    /// One request against these buckets.
    pub async fn take(&self, buckets: &[Bucket]) -> Decision {
        let Some(mut redis) = self.redis.clone() else {
            return Decision::UNCHECKED;
        };
        if buckets.is_empty() {
            return Decision::UNCHECKED;
        }
        let mut call = self.script.prepare_invoke();
        for bucket in buckets {
            call.key(format!("ratelimit:{}", bucket.key));
        }
        for bucket in buckets {
            call.arg(bucket.limit.burst).arg(bucket.limit.per_second());
        }
        match call.invoke_async::<(i64, i64, i64, i64, i64)>(&mut redis).await {
            Ok((allowed, limit, remaining, reset, retry)) => {
                let n = |v: i64| u64::try_from(v).unwrap_or(0);
                let decision = Decision {
                    allowed: allowed == 1,
                    limit: n(limit),
                    remaining: n(remaining),
                    reset_seconds: n(reset),
                    retry_after_seconds: n(retry),
                };
                if !decision.allowed {
                    count_refusal(&mut redis).await;
                }
                decision
            }
            Err(error) => {
                tracing::warn!(%error, "rate limits not checked, Redis failed");
                Decision::UNCHECKED
            }
        }
    }
}

/// The requests refused in the last hour (the 60 minute counters, the current one included), for the admins' ops
/// report (E20-S03): 0 when Redis doesn't answer, as Java's `refusedLastHour`.
pub async fn refused_last_hour(redis: &mut ConnectionManager) -> i64 {
    let minute = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() / 60);
    let keys: Vec<String> = (0..60).map(|m| format!("ratelimit:refused:{}", minute.saturating_sub(m))).collect();
    let counts: redis::RedisResult<Vec<Option<i64>>> = redis::cmd("MGET").arg(&keys).query_async(redis).await;
    counts.map_or(0, |counts| counts.into_iter().flatten().sum())
}

/// For the health card only: Redis failing here must not turn the refusal into a pass.
async fn count_refusal(redis: &mut ConnectionManager) {
    let minute = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() / 60);
    let key = format!("ratelimit:refused:{minute}");
    let counted: redis::RedisResult<()> =
        redis::pipe().incr(&key, 1).ignore().expire(&key, 61 * 60).ignore().query_async(redis).await;
    if let Err(error) = counted {
        tracing::warn!(%error, "rate limit refusal not counted, Redis failed");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    /// The Java backend's sources, while they exist (E61-S12 deletes them, and these comparisons with them).
    fn java(relative: &str) -> Option<String> {
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../backend").join(relative)).ok()
    }

    #[test]
    fn the_script_is_javas() {
        let Some(source) = java("src/main/java/pt/vclubroom/identity/infrastructure/security/RateLimiter.java") else {
            return;
        };
        let start = source.find("new DefaultRedisScript<>(\"\"\"\n").expect("Java's script") + 29;
        let end = start + source[start..].find("\"\"\"").expect("its end");
        let javas: Vec<&str> = source[start..end].lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        let ours: Vec<&str> = TAKE.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        assert_eq!(ours, javas);
    }

    #[test]
    fn the_limits_are_javas() {
        let Some(yml) = java("src/main/resources/application.yml") else {
            return;
        };
        let l = Limits::default();
        for (name, limit) in [
            ("token", l.token),
            ("token-writes", l.token_writes),
            ("user", l.user),
            ("anonymous", l.anonymous),
            ("session-writes", l.session_writes),
            ("chat-messages", l.chat_messages),
            ("reports", l.reports),
            ("password-resets", l.password_resets),
        ] {
            let line = format!("    {name}: {{ burst: {}, per-hour: {} }}", limit.burst, limit.per_hour);
            assert!(yml.lines().any(|l| l.starts_with(&line)), "application.yml has no {line:?}");
        }
    }

    /// Against a real Redis when `TEST_REDIS_URL` is set (CI sets it); skipped otherwise.
    #[tokio::test]
    async fn buckets_fill_empty_and_refuse_in_javas_keys() {
        let Ok(url) = std::env::var("TEST_REDIS_URL") else {
            eprintln!("TEST_REDIS_URL not set: skipped");
            return;
        };
        let client = redis::Client::open(url).unwrap();
        let mut redis = client.get_connection_manager().await.unwrap();
        let limiter = RateLimiter::new(redis.clone(), Limits::default());
        let id = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let small = Bucket { key: format!("test-small:{id}"), limit: Limit { burst: 2, per_hour: 3600 } };
        let large = Bucket { key: format!("test-large:{id}"), limit: Limit { burst: 100, per_hour: 3600 } };
        let both = [small.clone(), large.clone()];

        let first = limiter.take(&both).await;
        assert!(first.allowed);
        assert_eq!((first.limit, first.remaining), (2, 1), "the headers describe the bucket closest to empty");
        assert!(limiter.take(&both).await.allowed);
        let refused = limiter.take(&both).await;
        assert!(!refused.allowed);
        assert_eq!(refused.retry_after_seconds, 1, "one token a second");

        // Nothing was taken from the large bucket by the refusal: all or none.
        let tokens: f64 = redis::cmd("HGET")
            .arg(format!("ratelimit:{}", large.key))
            .arg("tokens")
            .query_async(&mut redis)
            .await
            .unwrap();
        assert!((97.9..98.1).contains(&tokens), "{tokens}");
        let ttl: i64 =
            redis::cmd("PTTL").arg(format!("ratelimit:{}", small.key)).query_async(&mut redis).await.unwrap();
        assert!(ttl > 0 && ttl <= 3000, "expires once full: {ttl}");
        let minute = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs() / 60;
        let refusals: Option<u64> =
            redis::cmd("GET").arg(format!("ratelimit:refused:{minute}")).query_async(&mut redis).await.unwrap();
        assert!(refusals.unwrap_or(0) >= 1, "the refusal is counted for the health card");
    }

    #[test]
    fn the_public_limit_is_configurable_and_ten_times_javas_anonymous_one() {
        let l = Limits::from_vars(crate::config::vars(&[])).unwrap();
        assert_eq!(l.public, Limit { burst: l.anonymous.burst * 10, per_hour: l.anonymous.per_hour * 10 });
        let l = Limits::from_vars(crate::config::vars(&[("RATE_LIMIT_PUBLIC_BURST", "900")])).unwrap();
        assert_eq!(l.public.burst, 900);
        assert!(Limits::from_vars(crate::config::vars(&[("RATE_LIMIT_PUBLIC_PER_HOUR", "lots")])).is_err());
    }

    #[tokio::test]
    async fn without_redis_everything_passes_unchecked() {
        let bucket = Bucket { key: "ip:192.0.2.1".into(), limit: Limit { burst: 1, per_hour: 1 } };
        assert_eq!(RateLimiter::off().take(&[bucket]).await, Decision::UNCHECKED);
    }

    #[tokio::test]
    async fn a_redis_that_is_down_fails_open_quickly() {
        let config = crate::kv::RedisConfig { host: "127.0.0.1".into(), port: 1 };
        let redis = crate::kv::connect_lazy(&config, std::time::Duration::from_millis(200)).unwrap();
        let limiter = RateLimiter::new(redis, Limits::default());
        let bucket = Bucket { key: "ip:192.0.2.1".into(), limit: Limit { burst: 1, per_hour: 1 } };
        let started = std::time::Instant::now();
        assert_eq!(limiter.take(&[bucket]).await, Decision::UNCHECKED);
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "took {:?}", started.elapsed());
    }
}
