//! What report notices say (#1125, admin-phone.md AM-1, notifications-cold.md NT-6, admin-console.md AC-9; the design
//! lead's words of 2026-12-15). Names are a person's display name, else "@login"; never the content itself, only a
//! reporter's note on a single report.

/// A reason as people read it.
#[must_use]
pub fn reason(code: &str) -> &'static str {
    match code {
        "SPAM" => "Spam",
        "HARASSMENT" => "Harassment",
        "INAPPROPRIATE" => "Inappropriate",
        _ => "Something else",
    }
}

/// Who wrote or is a reported thing: their display name, else "@login"; "a deleted account" when they're gone.
#[must_use]
pub fn who(person: Option<&identity::UserSummary>) -> String {
    match person {
        Some(p) if !p.display_name.trim().is_empty() => p.display_name.trim().to_owned(),
        Some(p) => format!("@{}", p.login),
        None => "a deleted account".to_owned(),
    }
}

/// What was reported, with whose it is: "post by Ana Silva", "emoji :partyparrot: by Ana Silva". `emoji`: the
/// emoji's ":name:", when the report is about one.
#[must_use]
pub fn kind(target_type: &str, who: &str, emoji: Option<&str>) -> String {
    match target_type {
        "MESSAGE" | "ROOM_MESSAGE" => format!("message by {who}"),
        "DIRECT_MESSAGE" => format!("direct message by {who}"),
        "POST" | "COMMUNITY_POST" => format!("post by {who}"),
        "COMMENT" => format!("comment by {who}"),
        "USER" => format!("profile of {who}"),
        "PROFILE_PICTURE" => format!("profile picture of {who}"),
        _ => match emoji {
            Some(name) => format!("emoji {name} by {who}"),
            None => format!("emoji by {who}"),
        },
    }
}

/// The reasons of one thing's open reports, given oldest first: each with its count, the most frequent first, ties
/// in the order they were first given.
#[must_use]
pub fn tally<'a>(oldest_first: impl IntoIterator<Item = &'a str>) -> Vec<(&'a str, usize)> {
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for r in oldest_first {
        match counts.iter_mut().find(|(seen, _)| *seen == r) {
            Some((_, n)) => *n += 1,
            None => counts.push((r, 1)),
        }
    }
    counts.sort_by_key(|c| std::cmp::Reverse(c.1)); // stable: ties keep their first-given order
    counts
}

/// A reporter's note in a notice: one line, curly-quoted, at most 80 characters (79 and "…").
fn note(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut =
        if flat.chars().count() > 80 { format!("{}…", flat.chars().take(79).collect::<String>()) } else { flat };
    format!("“{cut}”")
}

/// A notice's summary of one thing's open reports: "Spam · post by Ana Silva" (with a single report's note:
/// "Spam · post by Ana Silva · “note”"), or "3 reports · Spam (2), Harassment (1) · post by Ana Silva".
/// `with_note`: the escalations never quote one.
#[must_use]
pub fn summary(reasons: &[(&str, usize)], kind: &str, single_note: Option<&str>, with_note: bool) -> String {
    let total: usize = reasons.iter().map(|(_, n)| n).sum();
    if total <= 1 {
        let reason = reason(reasons.first().map_or("OTHER", |(r, _)| r));
        return match single_note.map(str::trim).filter(|n| with_note && !n.is_empty()) {
            Some(n) => format!("{reason} · {kind} · {}", note(n)),
            None => format!("{reason} · {kind}"),
        };
    }
    let each: Vec<String> = reasons.iter().map(|(r, n)| format!("{} ({n})", reason(r))).collect();
    format!("{total} reports · {} · {kind}", each.join(", "))
}

/// Where a report is handled, for its titles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place<'a> {
    Club(&'a str),
    Community,
    /// Platform admins: people, pictures, direct messages and emoji outside clubs. The report's target type.
    Admins(&'a str),
}

impl Place<'_> {
    fn name(self) -> &'static str {
        match self {
            Self::Admins("USER") => "a person",
            Self::Admins("PROFILE_PICTURE") => "a profile picture",
            Self::Admins("DIRECT_MESSAGE") => "a message",
            Self::Admins(_) => "an emoji",
            _ => "",
        }
    }
}

/// The handlers' notice title: "New report in Robot Lab", "New report about a person"; once several reports wait on
/// the same thing, "3 new reports in Robot Lab".
#[must_use]
pub fn received_title(place: Place<'_>, open: usize) -> String {
    let (one, many) = match place {
        Place::Club(club) => (format!("New report in {club}"), format!("{open} new reports in {club}")),
        Place::Community => ("New report in Community".to_owned(), format!("{open} new reports in Community")),
        Place::Admins(_) => {
            (format!("New report about {}", place.name()), format!("{open} new reports about {}", place.name()))
        }
    };
    if open > 1 { many } else { one }
}

/// Nobody where it was reported can handle it, so the admins hear at once.
#[must_use]
pub fn for_admins(club: Option<&str>, summary: &str) -> (String, String) {
    match club {
        Some(club) => (
            format!("New report in {club} for admins"),
            format!("{summary}. {club} has nobody who can handle reports right now."),
        ),
        None => (
            "New report in Community for admins".to_owned(),
            format!("{summary}. Community has no moderators right now."), // F3B-1: Community is a name
        ),
    }
}

/// NT-6: nobody acted on it for 2 hours, so the admins hear of it.
#[must_use]
pub fn waiting(club: Option<&str>, summary: &str) -> (String, String) {
    match club {
        Some(club) => (
            format!("A report in {club} is waiting"),
            format!("{summary}. No one in {club} has acted on it for 2 hours."),
        ),
        None => (
            "A report in Community is waiting".to_owned(),
            format!("{summary}. No Community moderator has acted on it for 2 hours."),
        ),
    }
}

/// What settled a reported thing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Done {
    Dismissed,
    Handled,
    Removed,
    SentToAdmins,
}

impl Done {
    /// A decision's outcome as stored: `DISMISSED` or `ACTIONED` (handled).
    #[must_use]
    pub fn of(status: &str) -> Self {
        if status == "DISMISSED" { Self::Dismissed } else { Self::Handled }
    }
}

/// The line a settled notice and a late decision read (AM-1, PT-18): "Marta Costa already removed this.", or "A
/// Clubroom admin already handled this." when `by` is None (club moderators never see an admin's name, AC-9).
#[must_use]
pub fn done(by: Option<&str>, what: Done) -> String {
    let by = by.unwrap_or("A Clubroom admin");
    match what {
        Done::Dismissed => format!("{by} already dismissed this."),
        Done::Handled => format!("{by} already handled this."),
        Done::Removed => format!("{by} already removed this."),
        Done::SentToAdmins => format!("{by} sent this to admins."),
    }
}

/// The reporter's thing (AC-9): "a post". Direct messages and emoji: not in the design lead's list, worded alike.
fn thing(target_type: &str) -> &'static str {
    match target_type {
        "MESSAGE" | "ROOM_MESSAGE" => "a chat message",
        "POST" | "COMMUNITY_POST" => "a post",
        "COMMENT" => "a comment",
        "USER" | "PROFILE_PICTURE" => "a profile",
        "DIRECT_MESSAGE" => "a direct message",
        _ => "an emoji",
    }
}

/// The reporter's notice of a decision (AC-9): its title and body. `place`: the club's name, "Community", or None.
/// An emoji report's dismissal doesn't suggest blocking: an emoji has no person to block (B1330-2).
#[must_use]
pub fn told(target_type: &str, place: Option<&str>, what: Done) -> (&'static str, String) {
    let about = match place {
        Some(place) => format!("About {} in {place}.", thing(target_type)),
        None => format!("About {}.", thing(target_type)),
    };
    match what {
        Done::Dismissed if target_type == "EMOJI" => {
            ("We looked at your report", format!("{about} We didn't find a rule broken."))
        }
        Done::Dismissed => (
            "We looked at your report",
            format!(
                "{about} We didn't find a rule broken. If it still bothers you, you can block the person from their profile."
            ),
        ),
        _ => ("We took action on your report", format!("{about} Thanks for telling us.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_and_grouped_summaries_read_as_am_1() {
        let one = tally(["SPAM"]);
        assert_eq!(summary(&one, "post by Ana Silva", None, true), "Spam · post by Ana Silva");
        assert_eq!(
            summary(&one, "post by Ana Silva", Some(" keeps\nposting links "), true),
            "Spam · post by Ana Silva · “keeps posting links”"
        );
        assert_eq!(summary(&one, "post by Ana Silva", Some("note"), false), "Spam · post by Ana Silva");
        let three = tally(["HARASSMENT", "SPAM", "SPAM"]);
        assert_eq!(three, vec![("SPAM", 2), ("HARASSMENT", 1)]);
        assert_eq!(
            summary(&three, "post by Ana Silva", Some("ignored"), true),
            "3 reports · Spam (2), Harassment (1) · post by Ana Silva"
        );
        // ties: first given first
        assert_eq!(tally(["OTHER", "SPAM"]), vec![("OTHER", 1), ("SPAM", 1)]);
        assert_eq!(reason("OTHER"), "Something else");
        assert_eq!(reason("INAPPROPRIATE"), "Inappropriate");
    }

    #[test]
    fn notes_are_cut_at_80() {
        let long = "x".repeat(81);
        let s = summary(&tally(["SPAM"]), "k", Some(&long), true);
        assert_eq!(s, format!("Spam · k · “{}…”", "x".repeat(79)));
        let exact = "y".repeat(80);
        assert_eq!(summary(&tally(["SPAM"]), "k", Some(&exact), true), format!("Spam · k · “{exact}”"));
    }

    #[test]
    fn kinds_name_the_thing_and_its_person() {
        assert_eq!(kind("ROOM_MESSAGE", "Ana Silva", None), "message by Ana Silva");
        assert_eq!(kind("DIRECT_MESSAGE", "Ana Silva", None), "direct message by Ana Silva");
        assert_eq!(kind("COMMUNITY_POST", "Ana Silva", None), "post by Ana Silva");
        assert_eq!(kind("USER", "Ana Silva", None), "profile of Ana Silva");
        assert_eq!(kind("PROFILE_PICTURE", "a deleted account", None), "profile picture of a deleted account");
        // F3B-3: a gone author, as who() says it
        assert_eq!(kind("POST", &who(None), None), "post by a deleted account");
        assert_eq!(kind("EMOJI", &who(None), Some(":wave:")), "emoji :wave: by a deleted account");
        assert_eq!(kind("EMOJI", "Mo Member", Some(":partyparrot:")), "emoji :partyparrot: by Mo Member");
    }

    #[test]
    fn titles_follow_the_place_and_the_count() {
        assert_eq!(received_title(Place::Club("Robot Lab"), 1), "New report in Robot Lab");
        assert_eq!(received_title(Place::Club("Robot Lab"), 3), "3 new reports in Robot Lab");
        assert_eq!(received_title(Place::Community, 8), "8 new reports in Community");
        assert_eq!(received_title(Place::Admins("USER"), 1), "New report about a person");
        assert_eq!(received_title(Place::Admins("PROFILE_PICTURE"), 1), "New report about a profile picture");
        assert_eq!(received_title(Place::Admins("DIRECT_MESSAGE"), 1), "New report about a message");
        assert_eq!(received_title(Place::Admins("EMOJI"), 1), "New report about an emoji");
        let s = "Spam · message by Ana Silva";
        assert_eq!(
            waiting(Some("Robot Lab"), s),
            (
                "A report in Robot Lab is waiting".to_owned(),
                "Spam · message by Ana Silva. No one in Robot Lab has acted on it for 2 hours.".to_owned()
            )
        );
        assert_eq!(
            for_admins(Some("Robot Lab"), s).1,
            "Spam · message by Ana Silva. Robot Lab has nobody who can handle reports right now."
        );
        assert_eq!(for_admins(None, s).0, "New report in Community for admins");
        assert_eq!(for_admins(None, s).1, format!("{s}. Community has no moderators right now.")); // F3B-1
        assert_eq!(
            waiting(None, s).1,
            "Spam · message by Ana Silva. No Community moderator has acted on it for 2 hours."
        );
    }

    #[test]
    fn done_lines_and_reporter_notices() {
        assert_eq!(done(Some("Marta Costa"), Done::Removed), "Marta Costa already removed this.");
        assert_eq!(done(None, Done::Handled), "A Clubroom admin already handled this.");
        assert_eq!(done(Some("Marta Costa"), Done::SentToAdmins), "Marta Costa sent this to admins.");
        assert_eq!(
            told("POST", Some("Robot Lab"), Done::Handled),
            ("We took action on your report", "About a post in Robot Lab. Thanks for telling us.".to_owned())
        );
        assert_eq!(
            told("USER", None, Done::Dismissed).1,
            "About a profile. We didn't find a rule broken. If it still bothers you, you can block the person from \
             their profile."
        );
        assert_eq!(
            told("EMOJI", Some("Robot Lab"), Done::Dismissed),
            ("We looked at your report", "About an emoji in Robot Lab. We didn't find a rule broken.".to_owned())
        );
    }
}
