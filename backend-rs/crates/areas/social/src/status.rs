//! People's status (E32-S06, U-18): what they chose. Online (the default, `AUTO`), Busy (shown busy, notifications
//! not emailed) or Invisible (shown offline), and a custom status, a text and an emoji that may expire. Busy ends by
//! itself at a chosen time; a job ends it in the database and tells its owner's open tabs.

use std::collections::HashMap;
use std::future::Future;
use std::time::Duration;

use domain::text::java_strip;
use platform::db::PgPool;
use platform::realtime::{self, Push};
use sqlx::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

/// What someone chose to be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Auto,
    Busy,
    Invisible,
}

impl Mode {
    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "AUTO" => Some(Self::Auto),
            "BUSY" => Some(Self::Busy),
            "INVISIBLE" => Some(Self::Invisible),
            _ => None,
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "AUTO",
            Self::Busy => "BUSY",
            Self::Invisible => "INVISIBLE",
        }
    }
}

/// A status as it stands now: a custom status past its expiry is gone, and so is Busy past its end, even before the
/// job has run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Status {
    pub mode: Mode,
    pub text: Option<String>,
    pub emoji: Option<String>,
    pub expires_at: Option<OffsetDateTime>,
    pub busy_until: Option<OffsetDateTime>,
}

impl Status {
    /// Nobody chose anything.
    pub const AUTO: Self = Self { mode: Mode::Auto, text: None, emoji: None, expires_at: None, busy_until: None };
}

/// A row of `social.statuses`, as stored.
struct Stored {
    mode: String,
    text: Option<String>,
    emoji: Option<String>,
    expires_at: Option<OffsetDateTime>,
    busy_until: Option<OffsetDateTime>,
}

fn as_of(row: Stored, now: OffsetDateTime) -> Status {
    let expired = row.expires_at.is_some_and(|t| t <= now);
    let busy_over = row.busy_until.is_some_and(|t| t <= now);
    let mode = match Mode::parse(&row.mode).unwrap_or(Mode::Auto) {
        Mode::Busy if busy_over => Mode::Auto,
        mode => mode,
    };
    Status {
        mode,
        text: row.text.filter(|_| !expired),
        emoji: row.emoji.filter(|_| !expired),
        expires_at: row.expires_at.filter(|_| !expired),
        busy_until: row.busy_until.filter(|_| mode == Mode::Busy),
    }
}

/// These people's statuses; anyone without one has [`Status::AUTO`] (left out here).
pub async fn of_people(
    db: impl PgExecutor<'_>,
    ids: &[Uuid],
    now: OffsetDateTime,
) -> Result<HashMap<Uuid, Status>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query!(
        "SELECT user_id, mode, text, emoji, expires_at, busy_until FROM social.statuses WHERE user_id = ANY($1)",
        ids
    )
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let stored = Stored {
                mode: r.mode,
                text: r.text,
                emoji: r.emoji,
                expires_at: r.expires_at,
                busy_until: r.busy_until,
            };
            (r.user_id, as_of(stored, now))
        })
        .collect())
}

/// My status as it stands now.
pub async fn mine(db: impl PgExecutor<'_>, me: Uuid, now: OffsetDateTime) -> Result<Status, sqlx::Error> {
    Ok(of_people(db, &[me], now).await?.remove(&me).unwrap_or(Status::AUTO))
}

/// A status someone asks for, as sent. Every field may be missing.
#[derive(Debug, Clone, Default)]
pub struct Wanted {
    pub mode: Option<String>,
    pub text: Option<String>,
    pub emoji: Option<String>,
    pub expires_at: Option<OffsetDateTime>,
    pub busy_until: Option<OffsetDateTime>,
    /// How long Busy lasts: `UNTIL_4AM` (the default), `1H`, `4H`, `TOMORROW_18` or `UNTIL_TURNED_OFF`. Without it,
    /// `busy_until` says when; without that too, a Busy already on keeps its end (#1575), and a new one ends at 4 a.m.
    pub duration: Option<String>,
}

/// Why a status is refused: Java's codes and texts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    ModeInvalid,
    TextTooLong,
    EmojiInvalid,
    BusyDurationInvalid,
}

impl Refusal {
    #[must_use]
    pub const fn code_and_detail(self) -> (&'static str, &'static str) {
        match self {
            Self::ModeInvalid => ("STATUS_MODE_INVALID", "Choose online, busy or invisible."),
            Self::TextTooLong => ("STATUS_TEXT_TOO_LONG", "A status has up to 80 characters."),
            Self::EmojiInvalid => ("STATUS_EMOJI_INVALID", "Pick one emoji."),
            Self::BusyDurationInvalid => (
                "BUSY_DURATION_INVALID",
                "Choose For 1 hour, For 4 hours, Until 04:00, Until tomorrow at 18:00 or Until I turn it off.",
            ),
        }
    }
}

/// The longest custom status, in characters (code points, as the column counts them).
pub const MAX_TEXT: usize = 80;

/// What to store for a request, or why not. Checks in Java's order: the mode, the text, the emoji, Busy's duration.
///
/// `current`: what's stored now, so saving Busy again with no duration and no end keeps the end it has (#1575).
pub fn decide(wanted: &Wanted, current: Option<&Status>, now: OffsetDateTime) -> Result<Status, Refusal> {
    let mode = match wanted.mode.as_deref() {
        None => Mode::Auto,
        Some(name) => Mode::parse(name).ok_or(Refusal::ModeInvalid)?,
    };
    let text = wanted.text.as_deref().map(java_strip).filter(|t| !t.is_empty());
    let emoji = wanted.emoji.as_deref().map(java_strip).filter(|e| !e.is_empty());
    if text.is_some_and(|t| t.chars().count() > MAX_TEXT) {
        return Err(Refusal::TextTooLong);
    }
    if emoji.is_some_and(|e| !domain::emoji::is_single(e)) {
        return Err(Refusal::EmojiInvalid);
    }
    let expires_at = if text.is_none() && emoji.is_none() { None } else { wanted.expires_at };
    let busy_until = if mode == Mode::Busy { busy_until(wanted, current, now)? } else { None };
    Ok(Status { mode, text: text.map(str::to_owned), emoji: emoji.map(str::to_owned), expires_at, busy_until })
}

/// When Busy ends; None: when it's turned off.
fn busy_until(
    wanted: &Wanted,
    current: Option<&Status>,
    now: OffsetDateTime,
) -> Result<Option<OffsetDateTime>, Refusal> {
    match wanted.duration.as_deref() {
        None => Ok(match (wanted.busy_until, current) {
            (Some(at), _) => Some(at),
            (None, Some(busy)) if busy.mode == Mode::Busy => busy.busy_until, // #1575: saving again keeps its end
            (None, _) => Some(next_four_am(now)),
        }),
        Some("TOMORROW_18") => Ok(Some(tomorrow_at_six_pm(now))),
        Some("1H") => Ok(Some(now + time::Duration::hours(1))),
        Some("4H") => Ok(Some(now + time::Duration::hours(4))),
        Some("UNTIL_TURNED_OFF") => Ok(None),
        Some("UNTIL_4AM") => Ok(Some(next_four_am(now))),
        Some(_) => Err(Refusal::BusyDurationInvalid),
    }
}

/// #1575: 18:00 in Lisbon on the day after the club day ("Until tomorrow at 18:00"). The club day turns at 04:00
/// Lisbon, as Busy's default end does (U-04): picked at 01:30 on Tuesday, it's still Monday's, so Tuesday at 18:00.
///
/// # Panics
/// Never: the time zone database is built in, as for [`next_four_am`].
#[must_use]
pub fn tomorrow_at_six_pm(now: OffsetDateTime) -> OffsetDateTime {
    let lisbon = jiff::tz::TimeZone::get("Europe/Lisbon").expect("the bundled time zone database has Lisbon");
    let Ok(at) = jiff::Timestamp::from_nanosecond(now.unix_timestamp_nanos()) else { return now };
    at.to_zoned(lisbon.clone())
        .datetime()
        .checked_sub(jiff::SignedDuration::from_hours(4))
        .map(jiff::civil::DateTime::date)
        .and_then(jiff::civil::Date::tomorrow)
        .and_then(|d| d.at(18, 0, 0, 0).to_zoned(lisbon))
        .ok()
        .and_then(|z| OffsetDateTime::from_unix_timestamp_nanos(z.timestamp().as_nanosecond()).ok())
        .unwrap_or(now)
}

/// The next 4 a.m. in Lisbon after `now` (Busy's default end: the night is over).
///
/// # Panics
/// Never: the time zone database is built in (jiff's `tzdb-bundle-always`), and a test proves it has Lisbon.
#[must_use]
pub fn next_four_am(now: OffsetDateTime) -> OffsetDateTime {
    let lisbon = jiff::tz::TimeZone::get("Europe/Lisbon").expect("the bundled time zone database has Lisbon");
    let Ok(at) = jiff::Timestamp::from_nanosecond(now.unix_timestamp_nanos()) else { return now };
    let today = at.to_zoned(lisbon.clone()).date();
    let four_am = |date: jiff::civil::Date| date.at(4, 0, 0, 0).to_zoned(lisbon.clone()).map(|z| z.timestamp());
    let next = match four_am(today) {
        Ok(t) if t > at => Ok(t),
        _ => today.tomorrow().and_then(four_am),
    };
    next.ok().and_then(|t| OffsetDateTime::from_unix_timestamp_nanos(t.as_nanosecond()).ok()).unwrap_or(now)
}

/// Stores my status.
pub async fn store(db: impl PgExecutor<'_>, me: Uuid, status: &Status) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "INSERT INTO social.statuses (user_id, mode, text, emoji, expires_at, busy_until)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (user_id) DO UPDATE SET mode = excluded.mode, text = excluded.text, emoji = excluded.emoji,
                                             expires_at = excluded.expires_at, busy_until = excluded.busy_until",
        me,
        status.mode.as_str(),
        status.text,
        status.emoji,
        status.expires_at,
        status.busy_until
    )
    .execute(db)
    .await?;
    Ok(())
}

/// Busy that has run out ends, and its owner's open tabs hear it (`status.changed` on `/queue/status`), through the
/// outbox: in the same transaction, so a push never announces what didn't commit. Several instances may run this;
/// each row ends once, and the instance that ended it pushes.
pub async fn end_expired_busy(pool: &PgPool, now: OffsetDateTime) -> Result<Vec<Uuid>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let ended = sqlx::query_scalar!(
        "UPDATE social.statuses SET mode = 'AUTO', busy_until = NULL
         WHERE mode = 'BUSY' AND busy_until <= $1
         RETURNING user_id",
        now
    )
    .fetch_all(&mut *tx)
    .await?;
    for &id in &ended {
        let status = mine(&mut *tx, id, now).await?;
        let payload = serde_json::to_value(crate::http::MyStatus::from(&status)).unwrap_or_default();
        realtime::queue(&mut tx, &Push::to_user(id, "/queue/status", "status.changed", payload)).await?;
    }
    tx.commit().await?;
    Ok(ended)
}

/// How often Busy that ran out is ended (Java's `app.presence.busy-check`).
pub const BUSY_CHECK: Duration = Duration::from_secs(30);

/// Runs [`end_expired_busy`] every [`BUSY_CHECK`] until `stop` resolves. The `worker` role runs it.
pub async fn end_expired_busy_periodically(pool: PgPool, stop: impl Future<Output = ()>) {
    tokio::pin!(stop);
    let mut every = tokio::time::interval(BUSY_CHECK);
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            () = &mut stop => return,
            _ = every.tick() => {
                match end_expired_busy(&pool, OffsetDateTime::now_utc()).await {
                    Ok(ended) if !ended.is_empty() => tracing::debug!(count = ended.len(), "busy ended"),
                    Ok(_) => {}
                    Err(error) => tracing::warn!(%error, "couldn't end busy statuses that ran out"),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::datetime;

    const NOW: OffsetDateTime = datetime!(2026-11-30 15:00 UTC);

    fn wanted(mode: &str) -> Wanted {
        Wanted { mode: Some(mode.to_owned()), ..Wanted::default() }
    }

    /// #1575: "Until tomorrow at 18:00" (`TOMORROW_18`) ends at 18:00 in Lisbon the next day, and saving Busy again with
    /// no duration and no end keeps the end it has (an until-turned-off Busy stays so).
    #[test]
    fn tomorrow_at_six_and_a_busy_saved_again_keeps_its_end() {
        let tomorrow = decide(&Wanted { duration: Some("TOMORROW_18".into()), ..wanted("BUSY") }, None, NOW).unwrap();
        assert_eq!(tomorrow.busy_until, Some(datetime!(2026-12-01 18:00 UTC)), "winter: Lisbon is UTC");
        // the club day turns at 04:00 Lisbon (U-04): 01:30 on Tuesday is still Monday's, so "tomorrow" is Tuesday
        assert_eq!(
            tomorrow_at_six_pm(datetime!(2026-12-15 01:30 UTC)),
            datetime!(2026-12-15 18:00 UTC),
            "01:30: same day"
        );
        assert_eq!(
            tomorrow_at_six_pm(datetime!(2026-12-15 05:00 UTC)),
            datetime!(2026-12-16 18:00 UTC),
            "05:00: next day"
        );
        assert_eq!(
            tomorrow_at_six_pm(datetime!(2026-07-01 23:30 UTC)),
            datetime!(2026-07-02 17:00 UTC),
            "summer: 00:30 in Lisbon is still the club day before; UTC+1"
        );
        assert_eq!(
            tomorrow_at_six_pm(datetime!(2027-03-27 23:30 UTC)),
            datetime!(2027-03-28 17:00 UTC),
            "the night the clocks go forward: Sunday 18:00 is already summer time"
        );
        let friday = datetime!(2026-12-04 18:00 UTC);
        let on = Status { busy_until: Some(friday), ..decide(&wanted("BUSY"), None, NOW).unwrap() };
        let again = decide(&Wanted { text: Some("Exams".into()), ..wanted("BUSY") }, Some(&on), NOW).unwrap();
        assert_eq!(again.busy_until, Some(friday), "not cut back to 4 a.m.");
        let off = Status { busy_until: None, ..on.clone() };
        assert_eq!(decide(&wanted("BUSY"), Some(&off), NOW).unwrap().busy_until, None, "until turned off stays so");
        assert_eq!(decide(&wanted("BUSY"), Some(&Status::AUTO), NOW).unwrap().busy_until, Some(next_four_am(NOW)));
    }

    #[test]
    fn four_am_in_lisbon_whatever_the_season() {
        assert_eq!(next_four_am(NOW), datetime!(2026-12-01 04:00 UTC), "winter: Lisbon is UTC");
        assert_eq!(next_four_am(datetime!(2026-12-01 03:59 UTC)), datetime!(2026-12-01 04:00 UTC));
        assert_eq!(next_four_am(datetime!(2026-12-01 04:00 UTC)), datetime!(2026-12-02 04:00 UTC));
        assert_eq!(next_four_am(datetime!(2026-07-01 12:00 UTC)), datetime!(2026-07-02 03:00 UTC), "summer: UTC+1");
        assert_eq!(
            next_four_am(datetime!(2027-03-27 23:00 UTC)),
            datetime!(2027-03-28 03:00 UTC),
            "the night DST starts"
        );
    }

    #[test]
    fn busy_lasts_as_asked() {
        let busy = |duration: Option<&str>, until: Option<OffsetDateTime>| {
            decide(&Wanted { duration: duration.map(str::to_owned), busy_until: until, ..wanted("BUSY") }, None, NOW)
                .map(|s| s.busy_until)
        };
        assert_eq!(busy(None, None), Ok(Some(datetime!(2026-12-01 04:00 UTC))));
        assert_eq!(busy(None, Some(datetime!(2026-12-24 18:00 UTC))), Ok(Some(datetime!(2026-12-24 18:00 UTC))));
        assert_eq!(busy(Some("1H"), None), Ok(Some(datetime!(2026-11-30 16:00 UTC))));
        assert_eq!(busy(Some("4H"), None), Ok(Some(datetime!(2026-11-30 19:00 UTC))));
        assert_eq!(busy(Some("UNTIL_TURNED_OFF"), None), Ok(None));
        assert_eq!(busy(Some("UNTIL_4AM"), None), Ok(Some(datetime!(2026-12-01 04:00 UTC))));
        assert_eq!(busy(Some("FOREVER"), None), Err(Refusal::BusyDurationInvalid));
        let auto = decide(&Wanted { duration: Some("FOREVER".into()), ..wanted("AUTO") }, None, NOW).unwrap();
        assert_eq!(auto.busy_until, None, "only Busy reads the duration");
    }

    #[test]
    fn statuses_are_checked_in_javas_order() {
        assert_eq!(decide(&wanted("LOUD"), None, NOW), Err(Refusal::ModeInvalid));
        assert_eq!(decide(&wanted("auto"), None, NOW), Err(Refusal::ModeInvalid));
        let long = Wanted { text: Some("é".repeat(81)), emoji: Some("ab".into()), ..wanted("AUTO") };
        assert_eq!(decide(&long, None, NOW), Err(Refusal::TextTooLong));
        assert!(
            decide(&Wanted { text: Some("é".repeat(80)), ..wanted("AUTO") }, None, NOW).is_ok(),
            "characters, not bytes"
        );
        assert_eq!(
            decide(&Wanted { emoji: Some("ab".into()), ..wanted("AUTO") }, None, NOW),
            Err(Refusal::EmojiInvalid)
        );
        assert_eq!(decide(&Wanted::default(), None, NOW), Ok(Status::AUTO), "nothing sent: online");
    }

    #[test]
    fn blank_text_is_none_and_expiry_needs_something_to_expire() {
        let later = Some(datetime!(2026-11-30 18:00 UTC));
        let s = decide(&Wanted { text: Some("  Exams \n".into()), expires_at: later, ..wanted("AUTO") }, None, NOW)
            .unwrap();
        assert_eq!((s.text.as_deref(), s.expires_at), (Some("Exams"), later));
        let s = decide(&Wanted { text: Some("   ".into()), expires_at: later, ..wanted("AUTO") }, None, NOW).unwrap();
        assert_eq!((s.text, s.expires_at), (None, None));
        let nbsp = decide(&Wanted { text: Some("\u{a0}x".into()), ..wanted("AUTO") }, None, NOW).unwrap();
        assert_eq!(nbsp.text.as_deref(), Some("\u{a0}x"), "Java's strip keeps no-break spaces");
    }

    #[test]
    fn a_stored_status_as_it_stands_now() {
        let stored = |expires_at, busy_until| Stored {
            mode: "BUSY".into(),
            text: Some("Exams".into()),
            emoji: Some("📚".into()),
            expires_at,
            busy_until,
        };
        let fresh = as_of(stored(Some(datetime!(2026-11-30 16:00 UTC)), Some(datetime!(2026-11-30 17:00 UTC))), NOW);
        assert_eq!((fresh.mode, fresh.text.as_deref()), (Mode::Busy, Some("Exams")));
        let stale = as_of(stored(Some(NOW), Some(NOW)), NOW);
        assert_eq!(
            stale,
            Status { mode: Mode::Auto, text: None, emoji: None, expires_at: None, busy_until: None },
            "an expiry at this instant has passed (Java: not after now)"
        );
        let open_ended = as_of(stored(None, None), NOW);
        assert_eq!((open_ended.mode, open_ended.busy_until), (Mode::Busy, None));
    }

    #[tokio::test]
    async fn stored_read_back_and_ended_with_a_push_for_the_owner() {
        let Some(pool) = platform::testing::database().await else { return };
        let me = identity::test_person(&pool, "me", None).await;
        let other = identity::test_person(&pool, "other", None).await;
        assert_eq!(mine(&pool, me, NOW).await.unwrap(), Status::AUTO);

        let busy =
            decide(&Wanted { text: Some("Exams".into()), duration: Some("1H".into()), ..wanted("BUSY") }, None, NOW)
                .unwrap();
        store(&pool, me, &busy).await.unwrap();
        store(&pool, other, &decide(&Wanted { duration: Some("4H".into()), ..wanted("BUSY") }, None, NOW).unwrap())
            .await
            .unwrap();
        assert_eq!(mine(&pool, me, NOW).await.unwrap(), busy);

        let later = NOW + time::Duration::minutes(90);
        assert_eq!(end_expired_busy(&pool, later).await.unwrap(), vec![me], "only the one that ran out");
        assert!(end_expired_busy(&pool, later).await.unwrap().is_empty(), "and only once");
        let after = mine(&pool, me, later).await.unwrap();
        assert_eq!((after.mode, after.text.as_deref()), (Mode::Auto, Some("Exams")), "the custom status stays");

        let rows =
            platform::outbox::claim(&pool, platform::outbox::Target::Rust, 10, Duration::from_secs(60)).await.unwrap();
        assert_eq!(rows.len(), 1);
        let push: Push = serde_json::from_value(rows[0].payload.clone()).unwrap();
        assert_eq!(push.audience, realtime::Audience::User { user_id: me, destination: "/queue/status".into() });
        assert_eq!(push.kind, "status.changed");
        assert_eq!((push.payload["mode"].as_str(), push.payload["text"].as_str()), (Some("AUTO"), Some("Exams")));
        assert!(push.payload["busyUntil"].is_null() && push.payload["duration"].is_null(), "{}", push.payload);
    }
}
