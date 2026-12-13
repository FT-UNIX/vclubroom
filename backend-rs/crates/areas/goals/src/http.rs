//! What the goals API takes and answers (Java's `GoalViews`, `GoalCalendar` and `GoalBadges` records).

use identity::UserSummary;
use serde::{Deserialize, Serialize};
use time::{Date, OffsetDateTime};
use uuid::Uuid;

use crate::days::Day;

/// Dates as Java's `LocalDate`: `yyyy-MM-dd`.
pub mod date {
    use serde::{Deserialize, Deserializer, Serializer};
    use time::{Date, Month};

    #[must_use]
    pub fn format(d: Date) -> String {
        format!("{:04}-{:02}-{:02}", d.year(), u8::from(d.month()), d.day())
    }

    /// `yyyy-MM-dd`, as `LocalDate.parse` takes it (four-digit years).
    #[must_use]
    pub fn parse(text: &str) -> Option<Date> {
        let mut parts = text.splitn(3, '-');
        let (y, m, d) = (parts.next()?, parts.next()?, parts.next()?);
        if y.len() != 4 || m.len() != 2 || d.len() != 2 || !text.bytes().all(|b| b.is_ascii_digit() || b == b'-') {
            return None;
        }
        let month = Month::try_from(m.parse::<u8>().ok()?).ok()?;
        Date::from_calendar_date(y.parse().ok()?, month, d.parse().ok()?).ok()
    }

    pub fn serialize<S: Serializer>(d: &Date, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&format(*d))
    }

    /// A change's date: left out keeps it (`None`), null clears it (`Some(None)`), a date sets it.
    pub mod change {
        use super::{Date, Deserializer};

        pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<Date>>, D::Error> {
            super::option::deserialize(d).map(Some)
        }
    }

    pub mod option {
        use serde::de::Error as _;

        use super::{Date, Deserialize, Deserializer, Serializer, format, parse};

        #[allow(clippy::ref_option, reason = "serde's `with` passes a reference")]
        pub fn serialize<S: Serializer>(d: &Option<Date>, s: S) -> Result<S::Ok, S::Error> {
            match d {
                Some(d) => s.serialize_str(&format(*d)),
                None => s.serialize_none(),
            }
        }

        pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Date>, D::Error> {
            match Option::<String>::deserialize(d)? {
                Some(text) => parse(&text).map(Some).ok_or_else(|| D::Error::custom("not a yyyy-MM-dd date")),
                None => Ok(None),
            }
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemView {
    pub id: Uuid,
    pub title: String,
    #[serde(with = "date::option")]
    pub due_on: Option<Date>,
    pub position: i32,
    pub done_by_me: bool,
    pub done_count: i32,
    pub finishers: Vec<UserSummary>,
    pub ticked_by: Option<UserSummary>,
    #[serde(with = "platform::instant::option")]
    pub ticked_at: Option<OffsetDateTime>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Challenge {
    pub checked_in: bool,
    pub checked_in_count: i32,
    pub current_streak: i32,
    pub longest_streak: i32,
    pub recent: Vec<Day>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools, reason = "Java's record, field for field")]
pub struct GoalView {
    pub id: Uuid,
    pub club_id: Uuid,
    pub title: String,
    pub description: Option<String>,
    pub kind: String,
    pub progress: String,
    pub thread_post_id: Option<Uuid>,
    pub featured: bool,
    pub archived: bool,
    pub ended: bool,
    /// #1391 (GL-1): it ended once already (its notice went then), so ending it again asks "End {goal} again?".
    pub ended_before: bool,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    pub item_count: i32,
    pub my_done: i32,
    pub joiners: i32,
    pub joined: bool,
    pub can_manage: bool,
    pub items: Vec<ItemView>,
    pub cadence: Option<String>,
    pub challenge: Option<Challenge>,
    pub leaderboard: bool,
    /// The managers allow finishes in the club's chat (the club-side switch).
    pub announce_finish: bool,
    /// #1097 (CG-6): I chose to announce my finishes of this goal (false when I haven't joined).
    pub announce_my_finishes: bool,
    /// #1375 (GO-2): the last club day of the goal; ended once it's over. Null: until a manager ends it.
    #[serde(with = "date::option")]
    pub ends_on: Option<Date>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaderboardEntry {
    pub rank: Option<i32>,
    pub person: Option<UserSummary>,
    pub current_streak: i32,
    pub longest_streak: i32,
    pub me: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Leaderboard {
    pub top: Vec<LeaderboardEntry>,
    pub me: Option<LeaderboardEntry>,
    pub hidden: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewItem {
    pub title: Option<String>,
    #[serde(default, with = "date::option")]
    pub due_on: Option<Date>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewGoal {
    pub title: Option<String>,
    pub description: Option<String>,
    pub kind: Option<String>,
    pub progress: Option<String>,
    /// A null item is Java's `item == null`: a missing title.
    pub items: Option<Vec<Option<NewItem>>>,
    pub cadence: Option<String>,
    /// #1375 (GO-2): the club day it ends after; or, for a challenge, `length_days` (7, 30 or 100) from today.
    #[serde(default, with = "date::option")]
    pub ends_on: Option<Date>,
    pub length_days: Option<i32>,
}

/// A change: every field may be left out (or null) to keep it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalChange {
    pub title: Option<String>,
    pub description: Option<String>,
    pub featured: Option<bool>,
    pub archived: Option<bool>,
    pub thread_post_id: Option<Uuid>,
    pub leaderboard: Option<bool>,
    pub announce_finish: Option<bool>,
    /// #1375: left out keeps the end date, null clears it.
    #[serde(default, deserialize_with = "date::change::deserialize")]
    pub ends_on: Option<Option<Date>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deadline {
    pub goal_id: Uuid,
    pub item_id: Uuid,
    pub goal_title: String,
    pub item_title: String,
    #[serde(serialize_with = "date::serialize")]
    pub due_on: Date,
    pub club_id: Uuid,
    pub club_slug: String,
    pub club_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayEntry {
    pub goal_id: Uuid,
    pub goal_title: String,
    pub club_id: Uuid,
    pub club_slug: String,
    pub club_name: String,
    pub kind: String,
    pub checked_in: bool,
    pub current_streak: i32,
    pub item_id: Option<Uuid>,
    pub item_title: Option<String>,
    #[serde(with = "date::option")]
    pub due_on: Option<Date>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Badge {
    pub kind: String,
    /// The club, and the goal's title, only when the viewer may know the club (#1092): otherwise all null, "A club
    /// badge".
    pub club_id: Option<Uuid>,
    pub club_slug: Option<String>,
    pub club_name: Option<String>,
    #[serde(with = "platform::instant")]
    pub earned_at: OffsetDateTime,
    pub goal_title: Option<String>,
    pub cadence: Option<String>,
}

/// `shown` only for the person themselves; others get null.
#[derive(Debug, Clone, Serialize)]
pub struct Badges {
    pub shown: Option<bool>,
    pub badges: Vec<Badge>,
}

/// `{"shown": …}`; a missing or null value reads as false (W10).
#[derive(Debug, Clone, Default, Deserialize)]
pub struct BadgeSettings {
    #[serde(default)]
    pub shown: Option<bool>,
}

/// `?from=…&to=…`, both required.
#[derive(Debug, Clone, Deserialize)]
pub struct Range {
    pub from: String,
    pub to: String,
}

/// `?archived=true`; false when left out.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Archived {
    pub archived: Option<String>,
}

#[cfg(test)]
mod tests {
    use time::macros::date;

    use super::date;

    #[test]
    fn dates_as_local_date_writes_and_reads_them() {
        assert_eq!(date::format(date!(2026 - 01 - 05)), "2026-01-05");
        assert_eq!(date::parse("2026-12-31"), Some(date!(2026 - 12 - 31)));
        for bad in ["2026-1-05", "2026-02-30", "26-01-05", "2026-01-05T00", "+2026-01-05", ""] {
            assert_eq!(date::parse(bad), None, "{bad}");
        }
    }
}

/// What leaving a club would remove from its goals (E81-S15, #985): the goals where I have something of my own,
/// how many and the first few.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyGoalProgress {
    pub count: i64,
    pub first: Vec<GoalRef>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalRef {
    pub goal_id: Uuid,
    pub title: String,
}
