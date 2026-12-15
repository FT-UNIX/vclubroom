//! Text as the Java backend measured it, so limits and trimming agree while both backends run.

/// Java's `String.strip`: whitespace by `Character.isWhitespace`, which leaves out the no-break spaces.
#[must_use]
pub fn java_strip(s: &str) -> &str {
    s.trim_matches(|c: char| {
        (c.is_whitespace() && !matches!(c, '\u{a0}' | '\u{2007}' | '\u{202f}' | '\u{85}'))
            || ('\u{1c}'..='\u{1f}').contains(&c)
    })
}

/// Java's `String.length`: UTF-16 code units, so an emoji outside the basic plane counts 2.
#[must_use]
pub fn java_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// A forum excerpt (PT-12, #1246): the text up to 140 characters, else its first 139 and "…". Characters are code
/// points, as Java's `offsetByCodePoints`: never half an emoji. `posts::excerpt` and the feed say the same.
#[must_use]
pub fn excerpt(text: &str) -> String {
    if text.chars().count() <= 140 {
        text.to_owned()
    } else {
        format!("{}…", text.chars().take(139).collect::<String>())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_excerpt_is_140_characters_with_one_ellipsis() {
        assert_eq!(excerpt(&"a".repeat(140)), "a".repeat(140));
        assert_eq!(excerpt(&"a".repeat(141)), format!("{}…", "a".repeat(139)));
        assert_eq!(excerpt(&"🤖".repeat(141)), format!("{}…", "🤖".repeat(139)), "never half an emoji");
    }

    #[test]
    fn strips_and_counts_as_java_does() {
        assert_eq!(java_strip("\u{1f} a\u{a0} \n"), "a\u{a0}");
        assert_eq!(java_len("a😀"), 3);
    }
}

/// #1233 (PT-8): a name someone chose (a person's, a club's, a group's, an event's) inside one of our sentences,
/// isolated with FIRST STRONG ISOLATE … POP DIRECTIONAL ISOLATE, so a right-to-left name keeps its own order and
/// leaves the sentence's alone. Java's `Bidi.isolate` is the same; "" stays "".
#[must_use]
pub fn isolate(name: &str) -> String {
    if name.is_empty() { String::new() } else { format!("\u{2068}{name}\u{2069}") }
}

#[cfg(test)]
mod isolate_tests {
    use super::isolate;

    /// #1233: a right-to-left name keeps the sentence's order around it; "" stays "".
    #[test]
    fn names_are_isolated() {
        assert_eq!(isolate("محمد علي"), "\u{2068}محمد علي\u{2069}");
        assert_eq!(format!("Leave {}?", isolate("🤖🤖")), "Leave \u{2068}🤖🤖\u{2069}?");
        assert_eq!(isolate(""), "");
    }
}
