//! Every password a signed-in person is asked for (#597 B1; Java's `PasswordCheck`): ten wrong ones in 15 minutes
//! pause password checks for 15 minutes. The Redis keys are the login form's (`LoginThrottle`), so ten wrong anywhere
//! pause both. As Java's, a pause reached here is silent (no `LoginPaused` notice: #1651).

use domain::problem::Problem;
use platform::kv::ConnectionManager;
use redis::AsyncCommands as _;
use uuid::Uuid;

use crate::secrets;

const TRIES: i64 = 10;
const WINDOW_SECONDS: i64 = 15 * 60;
const PAUSE_SECONDS: u64 = 15 * 60;

/// Why a password wasn't taken.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// 429 with `Retry-After` (seconds left).
    Paused(i64),
    Wrong,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        match self {
            Self::Paused(left) => {
                let minutes = ((left + 59) / 60).max(1);
                let unit = if minutes == 1 { "minute" } else { "minutes" };
                Problem::new(
                    429,
                    "PASSWORD_PAUSED",
                    format!("Too many tries. Wait {minutes} {unit} and try again, or reset your password."),
                )
            }
            Self::Wrong => Problem::new(400, "PASSWORD_WRONG", "That password isn't right."),
        }
    }

    /// `Retry-After` for a pause.
    #[must_use]
    pub fn retry_after(&self) -> Option<i64> {
        match self {
            Self::Paused(left) => Some(*left),
            Self::Wrong => None,
        }
    }
}

#[derive(Debug)]
pub enum Error {
    Redis(redis::RedisError),
    Refused(Refusal),
}

impl From<redis::RedisError> for Error {
    fn from(e: redis::RedisError) -> Self {
        Self::Redis(e)
    }
}

fn tries(user: Uuid) -> String {
    format!("password-tries:{user}")
}

fn paused(user: Uuid) -> String {
    format!("password-paused:{user}")
}

/// Java's `PasswordCheck.check`: refused while paused (not counted); an empty password is wrong but not counted
/// (F404-4); a right one clears the count; a wrong one counts.
///
/// # Errors
/// [`Refusal::Paused`], [`Refusal::Wrong`]; Redis's.
pub async fn check(
    redis: &ConnectionManager,
    user: Uuid,
    stored: Option<&str>,
    password: Option<&str>,
) -> Result<(), Error> {
    let mut r = redis.clone();
    let left: i64 = r.ttl(paused(user)).await?;
    if left > 0 {
        return Err(Error::Refused(Refusal::Paused(left)));
    }
    let Some(password) = password.filter(|p| !p.is_empty()) else { return Err(Error::Refused(Refusal::Wrong)) };
    if stored.is_some_and(|hash| secrets::password_matches(password, hash, false)) {
        let () = r.del(tries(user)).await?;
        return Ok(());
    }
    wrong(&mut r, user).await?;
    Err(Error::Refused(Refusal::Wrong))
}

async fn wrong(r: &mut ConnectionManager, user: Uuid) -> redis::RedisResult<()> {
    let count: i64 = r.incr(tries(user), 1).await?;
    if count == 1 {
        let () = r.expire(tries(user), WINDOW_SECONDS).await?;
    }
    if count >= TRIES {
        let () = r.del(tries(user)).await?;
        let opts = redis::SetOptions::default()
            .conditional_set(redis::ExistenceCheck::NX)
            .with_expiration(redis::SetExpiry::EX(PAUSE_SECONDS));
        let _: Option<String> = r.set_options(paused(user), "1", opts).await?;
    }
    Ok(())
}
