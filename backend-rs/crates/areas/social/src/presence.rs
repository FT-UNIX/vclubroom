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
/// otherwise Busy is busy, with its end, whether or not the app is open (U-177 A, FC-10: people writing to you
/// should know their message waits); no heartbeat is offline, an active one online and an idle one away. The custom
/// status shows with any of them. Whoever may see the state sees the end too (#1110's audience, when it lands, hides
/// both through `hidden`).
fn see(user_id: Uuid, beat: Option<&str>, status: &Status, hidden: bool) -> Seen {
    if hidden || status.mode == Mode::Invisible {
        return Seen { user_id, state: State::Offline, text: None, emoji: None, expires_at: None, busy_until: None };
    }
    let state = match (beat, status.mode) {
        (_, Mode::Busy) => State::Busy,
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
        busy_until: status.busy_until.filter(|_| state == State::Busy),
    }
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
    let blocked = identity::blocked_either_way(pool, me).await?;
    let audience = seen_by(pool, me, &ids).await?;
    let beats: Vec<Option<String>> =
        redis::cmd("MGET").arg(ids.iter().map(|id| key(*id)).collect::<Vec<_>>()).query_async(redis).await?;
    let chosen = status::of_people(pool, &ids, now).await?;
    Ok(ids
        .iter()
        .enumerate()
        .map(|(i, id)| {
            let beat = beats.get(i).and_then(Option::as_deref);
            let hidden = blocked.contains(id) || !audience.contains(id);
            see(*id, beat, chosen.get(id).unwrap_or(&Status::AUTO), hidden)
        })
        .collect())
}

/// Who among `ids` lets me see their presence (U-153 A; #1110, #1246 R9V-1): myself, my friends and the people in a
/// club I'm in too, unless they turned "Show my status" off. Everyone else looks offline with nothing more, exactly as
/// the invisible do, so nothing tells a stranger from someone away. One query, whatever the number asked.
async fn seen_by(pool: &PgPool, me: Uuid, ids: &[Uuid]) -> Result<HashSet<Uuid>, sqlx::Error> {
    let rows = sqlx::query_scalar!(
        r#"SELECT u.id AS "id!" FROM unnest($2::uuid[]) AS u(id)
           LEFT JOIN social.settings s ON s.user_id = u.id
           WHERE COALESCE(s.show_status, true)
             AND (u.id = $1
                  OR EXISTS (SELECT 1 FROM social.friendships f
                             WHERE f.user_a = LEAST($1, u.id) AND f.user_b = GREATEST($1, u.id))
                  OR EXISTS (SELECT 1 FROM membership.memberships mine
                             JOIN membership.memberships theirs ON theirs.club_id = mine.club_id
                             WHERE mine.user_id = $1 AND mine.status = 'ACTIVE'
                               AND theirs.user_id = u.id AND theirs.status = 'ACTIVE'))"#,
        me,
        ids
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().collect())
}

/// Someone around now, with how lists show them.
#[derive(Debug, Clone)]
pub struct Around {
    pub person: identity::UserSummary,
    pub presence: Seen,
}

/// Who's around now (E32-S05), most recent heartbeat first: people with a heartbeat, minus the invisible and anyone
/// across a block, and only those who let me see them (U-153 A, through [`of`]), up to [`ACTIVE_LIMIT`]. Myself left
/// out.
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
        let state = |beat, mode, hidden| see(id, beat, &status(mode), hidden).state;
        assert_eq!(state(Some("active"), Mode::Auto, false), State::Online);
        assert_eq!(state(Some("idle"), Mode::Auto, false), State::Away);
        assert_eq!(state(Some("idle"), Mode::Busy, false), State::Busy);
        assert_eq!(state(None, Mode::Busy, false), State::Busy, "FC-10: Busy shows with the app closed too");
        assert_eq!(state(None, Mode::Auto, false), State::Offline);
        let friday = OffsetDateTime::UNIX_EPOCH + time::Duration::days(20_000);
        let busy = Status { busy_until: Some(friday), ..status(Mode::Busy) };
        assert_eq!(see(id, None, &busy, false).busy_until, Some(friday), "its end, to say \"Busy until Fri\"");
        assert_eq!(see(id, Some("active"), &status(Mode::Busy), false).busy_until, None, "until turned off");
        assert_eq!(see(id, Some("active"), &busy, true).busy_until, None, "across a block: nothing");
        assert_eq!(see(id, None, &Status { busy_until: Some(friday), ..status(Mode::Auto) }, false).busy_until, None);
        assert_eq!(state(Some("active"), Mode::Invisible, false), State::Offline);
        assert_eq!(state(Some("active"), Mode::Auto, true), State::Offline);
        assert_eq!(
            see(id, None, &status(Mode::Auto), false).text.as_deref(),
            Some("Exams"),
            "offline keeps its status"
        );
        assert_eq!(see(id, Some("active"), &status(Mode::Invisible), false).text, None);
        assert_eq!(see(id, Some("active"), &status(Mode::Auto), true).text, None);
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
        // U-153 A: they all share a club with me, so they may see each other.
        clubs::testing::club(&pool, me, &[ana, rui, eva, gone]).await;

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
    }

    /// U-153 A (#1110, #1246 R9V-1): friends and people in a shared club see my presence; strangers see me offline with
    /// nothing else, as they would someone invisible, and nobody does once I turn "Show my status" off.
    #[tokio::test]
    async fn only_friends_and_clubmates_see_me() {
        let (Some(pool), Some(mut redis)) = (platform::testing::database().await, platform::testing::redis().await)
        else {
            return;
        };
        let now = OffsetDateTime::now_utc();
        let [me, friend, mate, stranger, former] = [
            identity::test_person(&pool, "aud-me", None).await,
            identity::test_person(&pool, "aud-friend", None).await,
            identity::test_person(&pool, "aud-mate", None).await,
            identity::test_person(&pool, "aud-stranger", None).await,
            identity::test_person(&pool, "aud-former", None).await,
        ];
        let busy = Status {
            mode: Mode::Busy,
            text: Some("Exams".into()),
            busy_until: Some(now + time::Duration::days(2)),
            ..Status::AUTO
        };
        for who in [me, friend, mate, stranger, former] {
            heartbeat(&mut redis, who, true, now).await.unwrap();
            status::store(&pool, who, &busy).await.unwrap();
        }
        let (a, b) = if me < friend { (me, friend) } else { (friend, me) };
        sqlx::query("INSERT INTO social.friendships (user_a, user_b, since) VALUES ($1, $2, now())")
            .bind(a)
            .bind(b)
            .execute(&pool)
            .await
            .unwrap();
        clubs::testing::club(&pool, mate, &[me]).await;
        let club = clubs::testing::club(&pool, former, &[me]).await;
        sqlx::query("UPDATE membership.memberships SET status = 'LEFT' WHERE club_id = $1 AND user_id = $2")
            .bind(club)
            .bind(me)
            .execute(&pool)
            .await
            .unwrap();

        let seen = of(&pool, &mut redis, me, &[me, friend, mate, stranger, former], now).await.unwrap();
        let states: Vec<State> = seen.iter().map(|s| s.state).collect();
        assert_eq!(
            states,
            [State::Busy, State::Busy, State::Busy, State::Offline, State::Offline],
            "a club I left counts no more"
        );
        let stranger_sees = &seen[3];
        assert_eq!(
            (stranger_sees.text.as_deref(), stranger_sees.emoji.as_deref(), stranger_sees.busy_until),
            (None, None, None),
            "nothing more for a stranger"
        );
        assert_eq!(seen[1].text.as_deref(), Some("Exams"));
        let around: Vec<Uuid> =
            around_now(&pool, &mut redis, me, now).await.unwrap().iter().map(|a| a.person.id).collect();
        assert!(around.contains(&friend) && around.contains(&mate), "{around:?}");
        assert!(!around.contains(&stranger) && !around.contains(&former), "Active now: only those who let me");
        // The stranger sees me as I see them.
        assert_eq!(of(&pool, &mut redis, stranger, &[me], now).await.unwrap()[0].state, State::Offline);

        assert!(crate::show_status::shown(&pool, friend).await.unwrap(), "on by default");
        crate::show_status::choose(&pool, friend, false).await.unwrap();
        let hidden = &of(&pool, &mut redis, me, &[friend], now).await.unwrap()[0];
        assert_eq!(
            (hidden.state, hidden.text.as_deref(), hidden.busy_until),
            (State::Offline, None, None),
            "switched off"
        );
        assert_eq!(
            of(&pool, &mut redis, friend, &[friend], now).await.unwrap()[0].state,
            State::Offline,
            "as others see me"
        );
        crate::show_status::choose(&pool, friend, true).await.unwrap();
        assert_eq!(of(&pool, &mut redis, me, &[friend], now).await.unwrap()[0].state, State::Busy);
    }
}
