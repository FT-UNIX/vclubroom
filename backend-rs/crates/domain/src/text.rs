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
