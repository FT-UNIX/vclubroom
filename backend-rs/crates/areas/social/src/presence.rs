//! Presence like Discord's (E32-S06). The app sends a heartbeat every minute while it's open, saying whether its
//! person is active; Redis keeps the last one for [`HEARTBEAT_TTL`], shared by every instance of both backends. No
//! heartbeat: offline. Idle (no input for 10 minutes, decided by the app): away. On top, what people chose
//! ([`crate::status`]): Busy, or Invisible (shown offline). Nothing shows across a block, either way.
//!
//! The Redis keys are the Java backend's, so both read the same presence while they run side by side.

use std::collections::HashSet;

use platform::db::PgPool;
use platform::kv::ConnectionManager;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Error;
use crate::status::{self, Mode, Status};

/// How long a heartbeat counts.
pub const HEARTBEAT_TTL_MS: i64 = 150_000;
/// The most people one lookup answers for.
pub const MAX_LOOKUP: usize = 100;
/// The most people "around now" lists.
pub const ACTIVE_LIMIT: usize = 50;
/// `presence:<id>` holds the last heartbeat: `active` or `idle`.
const KEY: &str = "presence:";
/// Everyone's last heartbeat, scored by time in milliseconds: who's around, in one lookup (E32-S05).
const RECENT: &str = "presence-recent";

fn key(id: Uuid) -> String {
    format!("{KEY}{id}")
}

fn millis(now: OffsetDateTime) -> i64 {
    i64::try_from(now.unix_timestamp_nanos() / 1_000_000).unwrap_or(i64::MAX)
}

/// The app is open; `active`: its person used it in the last 10 minutes.
pub async fn heartbeat(
    redis: &mut ConnectionManager,
    me: Uuid,
    active: bool,
    now: OffsetDateTime,
) -> redis::RedisResult<()> {
    let now = millis(now);
    redis::pipe()
        .cmd("SET")
        .arg(key(me))
        .arg(if active { "active" } else { "idle" })
        .arg("PX")
        .arg(HEARTBEAT_TTL_MS)
        .ignore()
        .cmd("ZADD")
        .arg(RECENT)
        .arg(now)
        .arg(me.to_string())
        .ignore()
        .cmd("ZREMRANGEBYSCORE")
        .arg(RECENT)
        .arg(0)
        .arg(now - HEARTBEAT_TTL_MS)
        .ignore()
        .query_async(redis)
        .await
}

/// How someone looks to others.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Online,
    Away,
    Busy,
    Offline,
}

impl State {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Online => "ONLINE",
            Self::Away => "AWAY",
            Self::Busy => "BUSY",
            Self::Offline => "OFFLINE",
        }
    }
}

/// One person's presence, as someone else sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seen {
    pub user_id: Uuid,
    pub state: State,
    pub text: Option<String>,
    pub emoji: Option<String>,
    pub expires_at: Option<OffsetDateTime>,
    /// When Busy ends (#1190, FC-10), for Busy only: None otherwise, or when it lasts until turned off.
    pub busy_until: Option<OffsetDateTime>,
}

/// The rules, on what Redis and the database said: hidden (a block) or invisible looks offline with nothing else;
/// otherwise Busy is busy, an active heartbeat online and an idle one away. With no heartbeat (the app closed),
/// friends still see Busy and its end (U-177 A, FC-10: their message waits); everyone else sees offline, and nobody
/// but friends gets Busy's end, until #1110's audience and "Show my status" decide who may know more. The custom
/// status shows with any of them.
fn see(user_id: Uuid, beat: Option<&str>, status: &Status, hidden: bool, friend: bool) -> Seen {
    if hidden || status.mode == Mode::Invisible {
        return Seen { user_id, state: State::Offline, text: None, emoji: None, expires_at: None, busy_until: None };
    }
    let state = match (beat, status.mode) {
        (Some(_), Mode::Busy) => State::Busy,
        (None, Mode::Busy) if friend => State::Busy,
        (None, _) => State::Offline,
        (Some("active"), _) => State::Online,
        (Some(_), _) => State::Away,
    };
    Seen {
        user_id,
        state,
        text: status.text.clone(),
        emoji: status.emoji.clone(),
        expires_at: status.expires_at,
        busy_until: status.busy_until.filter(|_| state == State::Busy && friend),
    }
}

/// Who among `ids` is my friend; myself too (my own end is mine to see).
async fn friends_among(pool: &PgPool, me: Uuid, ids: &[Uuid]) -> Result<HashSet<Uuid>, sqlx::Error> {
    let mut friends: HashSet<Uuid> = sqlx::query_scalar!(
        r#"SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS "person!" FROM social.friendships
           WHERE (user_a = $1 AND user_b = ANY($2)) OR (user_b = $1 AND user_a = ANY($2))"#,
        me,
        ids
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect();
    friends.insert(me);
    Ok(friends)
}

/// The presence of up to [`MAX_LOOKUP`] people (the first ones, repeats dropped) as I see them, in the order asked.
/// Myself included, as others see me.
pub async fn of(
    pool: &PgPool,
    redis: &mut ConnectionManager,
    me: Uuid,
    ids: &[Uuid],
    now: OffsetDateTime,
) -> Result<Vec<Seen>, Error> {
    let mut unique = HashSet::new();
    let ids: Vec<Uuid> = ids.iter().copied().filter(|id| unique.insert(*id)).take(MAX_LOOKUP).collect();
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let hidden = identity::blocked_either_way(pool, me).await?;
    let beats: Vec<Option<String>> =
        redis::cmd("MGET").arg(ids.iter().map(|id| key(*id)).collect::<Vec<_>>()).query_async(redis).await?;
    let chosen = status::of_people(pool, &ids, now).await?;
    let friends = friends_among(pool, me, &ids).await?;
    Ok(ids
        .iter()
        .enumerate()
        .map(|(i, id)| {
            let beat = beats.get(i).and_then(Option::as_deref);
            see(*id, beat, chosen.get(id).unwrap_or(&Status::AUTO), hidden.contains(id), friends.contains(id))
        })
        .collect())
}

/// Someone around now, with how lists show them.
#[derive(Debug, Clone)]
pub struct Around {
    pub person: identity::UserSummary,
    pub presence: Seen,
}

/// Who's around now (E32-S05), most recent heartbeat first: people with a heartbeat, minus the invisible and anyone
/// across a block, up to [`ACTIVE_LIMIT`]. Myself left out.
pub async fn around_now(
    pool: &PgPool,
    redis: &mut ConnectionManager,
    me: Uuid,
    now: OffsetDateTime,
) -> Result<Vec<Around>, Error> {
    let since = millis(now) - HEARTBEAT_TTL_MS;
    let recent: Vec<String> = redis::cmd("ZREVRANGEBYSCORE")
        .arg(RECENT)
        .arg("+inf")
        .arg(since)
        .arg("LIMIT")
        .arg(0)
        .arg(ACTIVE_LIMIT * 2)
        .query_async(redis)
        .await?;
    let ids: Vec<Uuid> = recent.iter().filter_map(|id| Uuid::parse_str(id).ok()).filter(|id| *id != me).collect();
    let seen: Vec<Seen> = of(pool, redis, me, &ids, now)
        .await?
        .into_iter()
        .filter(|s| s.state != State::Offline)
        .take(ACTIVE_LIMIT)
        .collect();
    let ids: Vec<Uuid> = seen.iter().map(|s| s.user_id).collect();
    let mut people = identity::summaries(pool, &ids).await?;
    Ok(seen
        .into_iter()
        .filter_map(|presence| people.remove(&presence.user_id).map(|person| Around { person, presence }))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(mode: Mode) -> Status {
        Status { mode, text: Some("Exams".into()), ..Status::AUTO }
    }

    #[test]
    fn what_others_see() {
        let id = Uuid::nil();
        let state = |beat, mode, hidden| see(id, beat, &status(mode), hidden, false).state;
        assert_eq!(state(Some("active"), Mode::Auto, false), State::Online);
        assert_eq!(state(Some("idle"), Mode::Auto, false), State::Away);
        assert_eq!(state(Some("idle"), Mode::Busy, false), State::Busy);
        assert_eq!(state(None, Mode::Busy, false), State::Offline, "app closed: offline to anyone but friends");
        assert_eq!(see(id, None, &status(Mode::Busy), false, true).state, State::Busy, "FC-10: friends see Busy");
        assert_eq!(state(None, Mode::Auto, false), State::Offline);
        let friday = OffsetDateTime::UNIX_EPOCH + time::Duration::days(20_000);
        let busy = Status { busy_until: Some(friday), ..status(Mode::Busy) };
        assert_eq!(see(id, None, &busy, false, true).busy_until, Some(friday), "its end, to say \"Busy until Fri\"");
        assert_eq!(see(id, Some("active"), &busy, false, false).busy_until, None, "not a friend: Busy, no end");
        assert_eq!(see(id, Some("active"), &busy, false, false).state, State::Busy);
        assert_eq!(see(id, Some("active"), &status(Mode::Busy), false, true).busy_until, None, "until turned off");
        assert_eq!(see(id, Some("active"), &busy, true, true).busy_until, None, "across a block: nothing");
        assert_eq!(
            see(id, None, &Status { busy_until: Some(friday), ..status(Mode::Auto) }, false, true).busy_until,
            None
        );
        assert_eq!(state(Some("active"), Mode::Invisible, false), State::Offline);
        assert_eq!(state(Some("active"), Mode::Auto, true), State::Offline);
        assert_eq!(
            see(id, None, &status(Mode::Auto), false, false).text.as_deref(),
            Some("Exams"),
            "offline keeps its status"
        );
        assert_eq!(see(id, Some("active"), &status(Mode::Invisible), false, false).text, None);
        assert_eq!(see(id, Some("active"), &status(Mode::Auto), true, false).text, None);
    }

    #[tokio::test]
    async fn heartbeats_statuses_and_blocks_together() {
        let (Some(pool), Some(mut redis)) = (platform::testing::database().await, platform::testing::redis().await)
        else {
            return;
        };
        // The real clock: every heartbeat trims the shared set by its own time.
        let now = OffsetDateTime::now_utc();
        let me = identity::test_person(&pool, "me", None).await;
        let ana = identity::test_person(&pool, "ana", Some("https://img.invalid/ana.png")).await;
        let rui = identity::test_person(&pool, "rui", None).await;
        let eva = identity::test_person(&pool, "eva", None).await;
        let gone = identity::test_person(&pool, "gone", None).await;
        for (who, active) in [(me, true), (ana, true), (rui, false), (eva, true)] {
            heartbeat(&mut redis, who, active, now).await.unwrap();
        }
        heartbeat(&mut redis, gone, true, now - time::Duration::minutes(5)).await.unwrap();
        status::store(&pool, eva, &Status { mode: Mode::Invisible, ..Status::AUTO }).await.unwrap();

        let seen = of(&pool, &mut redis, me, &[ana, rui, eva, ana, Uuid::now_v7()], now).await.unwrap();
        let states: Vec<State> = seen.iter().map(|s| s.state).collect();
        assert_eq!(states, [State::Online, State::Away, State::Offline, State::Offline], "repeats dropped, in order");

        let around = around_now(&pool, &mut redis, me, now).await.unwrap();
        let ids: Vec<Uuid> = around.iter().map(|a| a.person.id).collect();
        assert!(ids.contains(&ana) && ids.contains(&rui), "{ids:?}");
        assert!(!ids.contains(&me) && !ids.contains(&eva), "not myself, not the invisible");
        assert!(!ids.contains(&gone), "a heartbeat older than 150 s doesn't count");
        let entry = around.iter().find(|a| a.person.id == ana).unwrap();
        assert_eq!(entry.person.avatar_url.as_deref(), Some("https://img.invalid/ana.png"));

        sqlx::query("INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now())")
            .bind(ana)
            .bind(me)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(of(&pool, &mut redis, me, &[ana], now).await.unwrap()[0].state, State::Offline);
        assert!(!around_now(&pool, &mut redis, me, now).await.unwrap().iter().any(|a| a.person.id == ana));

        // #1190: Busy with the app closed, and its end, reach friends only (until #1110's audience).
        let away = identity::test_person(&pool, "busy", None).await;
        let friday = now + time::Duration::days(3);
        status::store(&pool, away, &Status { mode: Mode::Busy, busy_until: Some(friday), ..Status::AUTO })
            .await
            .unwrap();
        let stranger = of(&pool, &mut redis, me, &[away], now).await.unwrap().remove(0);
        assert_eq!((stranger.state, stranger.busy_until), (State::Offline, None));
        let (a, b) = if me < away { (me, away) } else { (away, me) };
        sqlx::query("INSERT INTO social.friendships (user_a, user_b, since) VALUES ($1, $2, now())")
            .bind(a)
            .bind(b)
            .execute(&pool)
            .await
            .unwrap();
        let friend = of(&pool, &mut redis, me, &[away], now).await.unwrap().remove(0);
        assert_eq!(friend.state, State::Busy);
        assert_eq!(friend.busy_until.map(time::OffsetDateTime::unix_timestamp), Some(friday.unix_timestamp()));
    }
}
