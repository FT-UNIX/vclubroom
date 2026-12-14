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

#[cfg(test)]
mod tests {
    use super::*;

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
