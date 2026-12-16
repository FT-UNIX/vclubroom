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

/// The login form's subject for a typed name that isn't an account with a password (Java's `LoginThrottle.subject`):
/// `name:` and the hex SHA-256 of the name stripped (Java's `String.strip`) and lower-cased (`Locale.ROOT`), so Redis
/// never holds what people typed.
#[must_use]
pub fn name_subject(typed: &str) -> String {
    format!("name:{}", crate::secrets::token_hash(&normalized_name(typed)))
}

/// Java's `username.strip().toLowerCase(Locale.ROOT)`.
#[must_use]
pub fn normalized_name(typed: &str) -> String {
    domain::text::java_strip(typed).to_lowercase()
}

fn tries(subject: &str) -> String {
    format!("password-tries:{subject}")
}

fn paused(subject: &str) -> String {
    format!("password-paused:{subject}")
}

/// Counting a wrong one, at once (#597 C2, the code review: no window between the count and the pause): the count
/// (its 15 minutes from the first), and at the tenth the count starts again and the subject is paused unless it was.
const WRONG: &str = r"
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[2]) end
if n >= tonumber(ARGV[1]) then
  redis.call('DEL', KEYS[1])
  if redis.call('SET', KEYS[2], '1', 'NX', 'EX', ARGV[3]) then return 2 end
  return 1
end
return 0
";

/// What a wrong one did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Counted {
    Counted,
    /// The tenth: the tries reached the limit (Java's `wrong` answering true), the pause already there.
    Reached,
    /// The tenth, and it paused the subject just now.
    PausedNow,
}

/// Seconds left on the subject's pause; none when it isn't paused.
///
/// # Errors
/// Redis's.
pub async fn paused_for(redis: &ConnectionManager, subject: &str) -> redis::RedisResult<Option<i64>> {
    let left: i64 = redis.clone().ttl(paused(subject)).await?;
    Ok((left > 0).then_some(left))
}

/// A wrong one against the subject (an account's id, or [`name_subject`]).
///
/// # Errors
/// Redis's.
pub async fn wrong_for(redis: &ConnectionManager, subject: &str) -> redis::RedisResult<Counted> {
    let script = redis::Script::new(WRONG);
    let n: i64 = script
        .key(tries(subject))
        .key(paused(subject))
        .arg(TRIES)
        .arg(WINDOW_SECONDS)
        .arg(PAUSE_SECONDS)
        .invoke_async(&mut redis.clone())
        .await?;
    Ok(match n {
        2 => Counted::PausedNow,
        1 => Counted::Reached,
        _ => Counted::Counted,
    })
}

/// A pause on this subject too (Java's `pause`: the typed name of an account just paused).
///
/// # Errors
/// Redis's.
pub async fn pause_for(redis: &ConnectionManager, subject: &str) -> redis::RedisResult<()> {
    let opts = redis::SetOptions::default()
        .conditional_set(redis::ExistenceCheck::NX)
        .with_expiration(redis::SetExpiry::EX(PAUSE_SECONDS));
    let _: Option<String> = redis.clone().set_options(paused(subject), "1", opts).await?;
    Ok(())
}

/// The right one: the count starts again.
///
/// # Errors
/// Redis's.
pub async fn right_for(redis: &ConnectionManager, subject: &str) -> redis::RedisResult<()> {
    redis.clone().del(tries(subject)).await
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
    let subject = user.to_string();
    if let Some(left) = paused_for(redis, &subject).await? {
        return Err(Error::Refused(Refusal::Paused(left)));
    }
    let Some(password) = password.filter(|p| !p.is_empty()) else { return Err(Error::Refused(Refusal::Wrong)) };
    if stored.is_some_and(|hash| secrets::password_matches(password, hash, false)) {
        right_for(redis, &subject).await?;
        return Ok(());
    }
    wrong_for(redis, &subject).await?;
    Err(Error::Refused(Refusal::Wrong))
}
