//! Goals across days (Java's `ClubDay` and `Streaks`): the club day ends at 04:00 Lisbon (U-04: 42 runs late, so 01:00
//! still counts as the evening before); a challenge's period is a club day, or a club week from Monday. For daily
//! challenges one missed day in any 7 is forgiven (a nap); the current period, still open, never breaks a streak.

use std::collections::BTreeSet;

use serde::Serialize;
use time::{Date, Duration, OffsetDateTime, Weekday};

/// The hour a club day ends, in Lisbon.
const ENDS_AT_HOUR: i64 = 4;

/// The club day at `now`.
///
/// # Panics
/// Never: the time zone database is built in (jiff's `tzdb-bundle-always`), and a test proves it has Lisbon.
#[must_use]
pub fn club_day(now: OffsetDateTime) -> Date {
    let lisbon = jiff::tz::TimeZone::get("Europe/Lisbon").expect("the bundled time zone database has Lisbon");
    jiff::Timestamp::from_nanosecond(now.unix_timestamp_nanos())
        .ok()
        .and_then(|t| t.to_zoned(lisbon).datetime().checked_sub(jiff::SignedDuration::from_hours(ENDS_AT_HOUR)).ok())
        .and_then(|local| {
            let d = local.date();
            let month = time::Month::try_from(u8::try_from(d.month()).ok()?).ok()?;
            Date::from_calendar_date(i32::from(d.year()), month, u8::try_from(d.day()).ok()?).ok()
        })
        .unwrap_or_else(|| now.date())
}

/// When the next club day starts (04:00 Lisbon) after `now` (#1391: goals that ended by date are told then).
///
/// # Panics
/// Never: the time zone database is built in, and a test proves it has Lisbon.
#[must_use]
pub fn next_day_start(now: OffsetDateTime) -> OffsetDateTime {
    let lisbon = jiff::tz::TimeZone::get("Europe/Lisbon").expect("the bundled time zone database has Lisbon");
    let Ok(at) = jiff::Timestamp::from_nanosecond(now.unix_timestamp_nanos()) else { return now + Duration::DAY };
    let today = at.to_zoned(lisbon.clone()).date();
    #[allow(clippy::cast_possible_truncation)] // 4
    let start =
        |d: jiff::civil::Date| d.at(ENDS_AT_HOUR as i8, 0, 0, 0).to_zoned(lisbon.clone()).map(|z| z.timestamp());
    let next = match start(today) {
        Ok(t) if t > at => Ok(t),
        _ => today.tomorrow().and_then(start),
    };
    next.ok()
        .and_then(|t| OffsetDateTime::from_unix_timestamp_nanos(t.as_nanosecond()).ok())
        .unwrap_or(now + Duration::DAY)
}

/// How often a challenge asks for a check-in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cadence {
    Daily,
    Weekly,
}

impl Cadence {
    /// As stored; anything but `WEEKLY` counts as daily, as in Java.
    #[must_use]
    pub fn of(stored: Option<&str>) -> Self {
        if stored == Some("WEEKLY") { Self::Weekly } else { Self::Daily }
    }

    /// The period a club day falls in: the day, or its week's Monday.
    #[must_use]
    pub fn period_of(self, club_day: Date) -> Date {
        match self {
            Self::Daily => club_day,
            Self::Weekly => club_day - Duration::days(i64::from(club_day.weekday().number_days_from_monday())),
        }
    }

    fn step(self) -> Duration {
        match self {
            Self::Daily => Duration::days(1),
            Self::Weekly => Duration::weeks(1),
        }
    }

    /// How many periods a challenge's row shows: 14 days, or 8 weeks.
    #[must_use]
    pub fn recent_count(self) -> usize {
        match self {
            Self::Daily => 14,
            Self::Weekly => 8,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Mark {
    Done,
    Napped,
    Missed,
    Open,
}

/// One period of a challenge's row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Day {
    #[serde(with = "crate::http::date")]
    pub period: Date,
    pub mark: Mark,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Summary {
    pub current: i32,
    pub longest: i32,
    pub recent: Vec<Day>,
}

/// Someone's streaks from the periods they checked in, at the club day `today`, with the last `recent_count` periods.
#[must_use]
pub fn summarize(checkins: &BTreeSet<Date>, today: Date, cadence: Cadence, recent_count: usize) -> Summary {
    let now = cadence.period_of(today);
    let mut marks = Vec::new();
    let mut last_nap: Option<Date> = None;
    let (mut run, mut longest) = (0, 0);
    let mut p = checkins.first().copied().unwrap_or(now);
    while p <= now {
        let mark = if checkins.contains(&p) {
            run += 1;
            Mark::Done
        } else if p == now {
            Mark::Open
        } else if cadence == Cadence::Daily && run > 0 && last_nap.is_none_or(|nap| nap + Duration::days(7) <= p) {
            last_nap = Some(p);
            Mark::Napped
        } else {
            run = 0;
            Mark::Missed
        };
        longest = longest.max(run);
        marks.push(Day { period: p, mark });
        p += cadence.step();
    }
    let mut recent = Vec::with_capacity(recent_count);
    let mut p = now;
    while recent.len() < recent_count {
        let day = marks
            .iter()
            .find(|d| d.period == p)
            .copied()
            .unwrap_or(Day { period: p, mark: if p == now { Mark::Open } else { Mark::Missed } });
        recent.push(day);
        p -= cadence.step();
    }
    recent.reverse();
    Summary { current: run, longest, recent }
}

/// Whole days from `from` to `to`.
#[must_use]
pub fn days_between(from: Date, to: Date) -> i64 {
    (to - from).whole_days()
}

#[must_use]
pub fn is_monday(d: Date) -> bool {
    d.weekday() == Weekday::Monday
}

#[cfg(test)]
mod tests {
    use time::macros::{date, datetime};

    use super::*;

    #[test]
    fn a_club_day_starts_at_four_in_lisbon() {
        assert_eq!(next_day_start(datetime!(2026-12-08 03:00 UTC)), datetime!(2026-12-08 04:00 UTC)); // winter: UTC
        assert_eq!(next_day_start(datetime!(2026-12-08 04:00 UTC)), datetime!(2026-12-09 04:00 UTC));
        assert_eq!(next_day_start(datetime!(2026-07-08 10:00 UTC)), datetime!(2026-07-09 03:00 UTC)); // summer: UTC+1
    }

    #[test]
    fn one_in_the_morning_is_still_the_evening_before() {
        assert_eq!(club_day(datetime!(2026-12-11 01:00 UTC)), date!(2026 - 12 - 10)); // Lisbon is UTC in winter
        assert_eq!(club_day(datetime!(2026-12-11 03:59 UTC)), date!(2026 - 12 - 10));
        assert_eq!(club_day(datetime!(2026-12-11 04:00 UTC)), date!(2026 - 12 - 11));
        assert_eq!(club_day(datetime!(2026-07-11 02:30 UTC)), date!(2026 - 07 - 10)); // summer (UTC+1): 03:30 Lisbon
        assert_eq!(club_day(datetime!(2026-07-11 03:00 UTC)), date!(2026 - 07 - 11)); // 04:00 Lisbon
    }

    const TODAY: Date = date!(2026 - 12 - 20);

    fn days(list: &[u8]) -> BTreeSet<Date> {
        list.iter().map(|d| Date::from_calendar_date(2026, time::Month::December, *d).unwrap()).collect()
    }

    #[test]
    fn today_still_open_does_not_break_the_streak() {
        let s = summarize(&days(&[17, 18, 19]), TODAY, Cadence::Daily, 14);
        assert_eq!(s.current, 3);
        assert_eq!(s.recent.last().unwrap().mark, Mark::Open);
        assert_eq!(s.recent.len(), 14);
    }

    #[test]
    fn one_missed_day_in_seven_is_a_nap() {
        let s = summarize(&days(&[15, 16, 18, 19, 20]), TODAY, Cadence::Daily, 14);
        assert_eq!(s.current, 5); // the 17th napped
        assert_eq!(s.recent.iter().find(|d| d.period == date!(2026 - 12 - 17)).unwrap().mark, Mark::Napped);
    }

    #[test]
    fn two_misses_in_a_week_break_it_but_longest_remains() {
        let s = summarize(&days(&[10, 11, 12, 13, 15, 17, 18, 19]), TODAY, Cadence::Daily, 14);
        // The 14th napped (the run reaches 5 on the 15th); the 16th missed: a second miss within 7 days. 17–19: 3.
        assert_eq!((s.longest, s.current), (5, 3));
    }

    #[test]
    fn weekly_counts_weeks_from_monday() {
        assert_eq!(Cadence::Weekly.period_of(date!(2026 - 12 - 20)), date!(2026 - 12 - 14)); // Sunday → Monday the 14th
        let s = summarize(&days(&[7, 14]), TODAY, Cadence::Weekly, 8);
        assert_eq!(s.current, 2);
        assert_eq!(s.recent.len(), 8);
        assert!(s.recent.iter().all(|d| is_monday(d.period)));
    }

    #[test]
    fn no_check_ins_is_an_open_period_and_misses() {
        let s = summarize(&BTreeSet::new(), TODAY, Cadence::Daily, 3);
        assert_eq!((s.current, s.longest), (0, 0));
        assert_eq!(s.recent.iter().map(|d| d.mark).collect::<Vec<_>>(), [Mark::Missed, Mark::Missed, Mark::Open]);
    }
}
