//! What the author of removed content is told (#1185, moderation-system MO-3a), the same lines wherever it was: why
//! (the moderator's reason and note, each only when given), a copy of what they posted, and where to object (RV-1);
//! nothing of who removed it. Push shows the title only.

/// A reason's length: a rule's name or a few words.
pub const REASON: usize = 120;
/// A note's length.
pub const NOTE: usize = 300;
/// How much of the removed text the author gets back, in characters.
const COPY: usize = 300;
/// Every removal and sanction notice's last line (RV-1; "Ask for a review" comes with #1138).
pub const RECOURSE: &str = "Think this was a mistake? Tell us in Help & feedback.";

/// Why a moderator removed something, as the removal dialog sends it: both optional (RR-2).
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Deserialize)]
pub struct Why {
    pub reason: Option<String>,
    pub note: Option<String>,
}

/// A reason or note longer than it may be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TooLong {
    Reason,
    Note,
}

impl TooLong {
    /// 400, in words the dialog can show.
    #[must_use]
    pub fn problem(self) -> domain::problem::Problem {
        match self {
            Self::Reason => domain::problem::Problem::new(
                400,
                "REMOVAL_REASON_TOO_LONG",
                format!("The reason can be up to {REASON} characters."),
            ),
            Self::Note => domain::problem::Problem::new(
                400,
                "REMOVAL_NOTE_TOO_LONG",
                format!("The note can be up to {NOTE} characters."),
            ),
        }
    }
}

impl Why {
    /// Trimmed, blanks dropped, lengths checked.
    ///
    /// # Errors
    /// Which one is too long.
    pub fn checked(self) -> Result<Self, TooLong> {
        let tidy = |v: Option<String>| v.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
        let (reason, note) = (tidy(self.reason), tidy(self.note));
        if reason.as_ref().is_some_and(|r| r.chars().count() > REASON) {
            return Err(TooLong::Reason);
        }
        if note.as_ref().is_some_and(|n| n.chars().count() > NOTE) {
            return Err(TooLong::Note);
        }
        Ok(Self { reason, note })
    }

    /// For the audit log's details.
    #[must_use]
    pub fn audit(&self) -> serde_json::Value {
        let mut details = serde_json::Map::new();
        if let Some(reason) = &self.reason {
            details.insert("reason".into(), reason.clone().into());
        }
        if let Some(note) = &self.note {
            details.insert("note".into(), note.clone().into());
        }
        serde_json::Value::Object(details)
    }
}

/// What was posted, for the author's copy.
#[derive(Debug, Clone, Copy, Default)]
pub struct Posted<'a> {
    pub text: &'a str,
    pub pictures: usize,
}

/// The notice's body, line by line in MO-3a's order.
#[must_use]
pub fn body(why: &Why, posted: Posted<'_>) -> String {
    let mut lines = Vec::new();
    if let Some(reason) = &why.reason {
        let stop = if reason.ends_with(['.', '!', '?']) { "" } else { "." };
        lines.push(format!("Reason: {reason}{stop}"));
    }
    if let Some(note) = &why.note {
        lines.push(format!("Their note: “{note}”"));
    }
    let text = posted.text.trim();
    let mut copy = if text.chars().count() > COPY {
        let mut cut: String = text.chars().take(COPY).collect();
        cut.push('…');
        cut
    } else {
        text.to_owned()
    };
    if posted.pictures > 0 {
        let pictures =
            if posted.pictures == 1 { "1 picture".to_owned() } else { format!("{} pictures", posted.pictures) };
        copy = if copy.is_empty() { pictures } else { format!("{copy} ({pictures})") };
    }
    if !copy.is_empty() {
        lines.push(format!("What you posted: {copy}"));
    }
    if why.reason.is_none() && why.note.is_none() {
        lines.push("It broke a rule, or didn't fit where it was posted.".to_owned());
    }
    lines.push(RECOURSE.to_owned());
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn why(reason: Option<&str>, note: Option<&str>) -> Why {
        Why { reason: reason.map(Into::into), note: note.map(Into::into) }
    }

    #[test]
    fn each_line_only_when_given() {
        let posted = Posted { text: "buy now", pictures: 0 };
        assert_eq!(
            body(&why(Some("Rule 3: Be kind."), Some("please stop")), posted),
            format!("Reason: Rule 3: Be kind.\nTheir note: “please stop”\nWhat you posted: buy now\n{RECOURSE}")
        );
        assert_eq!(
            body(&why(Some("Spam"), None), posted),
            format!("Reason: Spam.\nWhat you posted: buy now\n{RECOURSE}")
        );
        assert_eq!(
            body(&Why::default(), posted),
            format!("What you posted: buy now\nIt broke a rule, or didn't fit where it was posted.\n{RECOURSE}")
        );
    }

    #[test]
    fn the_copy_is_300_characters_and_counts_pictures() {
        let long = "é".repeat(301);
        let text = body(&why(Some("Spam"), None), Posted { text: &long, pictures: 0 });
        assert!(text.contains(&format!("{}…\n", "é".repeat(300))));
        assert_eq!(
            body(&why(Some("Spam"), None), Posted { text: "", pictures: 1 }),
            format!("Reason: Spam.\nWhat you posted: 1 picture\n{RECOURSE}")
        );
        assert_eq!(
            body(&why(Some("Spam"), None), Posted { text: "look", pictures: 2 }),
            format!("Reason: Spam.\nWhat you posted: look (2 pictures)\n{RECOURSE}")
        );
    }

    #[test]
    fn reasons_and_notes_are_trimmed_and_bounded() {
        assert_eq!(why(Some("  "), Some(" hi ")).checked().unwrap(), why(None, Some("hi")));
        assert_eq!(why(Some(&"x".repeat(121)), None).checked(), Err(TooLong::Reason));
        assert_eq!(why(None, Some(&"x".repeat(301))).checked(), Err(TooLong::Note));
        assert_eq!(why(Some("Spam"), Some("n")).audit(), serde_json::json!({"reason": "Spam", "note": "n"}));
    }
}
