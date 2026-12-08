//! What counts as one emoji (E32-S04): a reaction, or the emoji of a custom status. The Java backend's `Emoji.isSingle`.

use unicode_properties::UnicodeEmoji;
use unicode_segmentation::UnicodeSegmentation;

/// The longest value stored, in UTF-16 units (as Java counts): long enough for family and flag sequences.
pub const MAX_UTF16_UNITS: usize = 32;

/// Exactly one user-perceived character (an extended grapheme cluster, so ZWJ sequences, skin tones, flags and
/// keycaps count as one) that is an emoji. Plain ASCII letters, digits or punctuation alone never are.
///
/// Java also accepts unassigned code points in the blocks reserved for pictographs (`Extended_Pictographic`); this
/// doesn't, and nobody can type those. The Unicode version may be newer than the Java runtime's, so an emoji added
/// since may pass here and not there.
#[must_use]
pub fn is_single(value: &str) -> bool {
    if value.is_empty() || value.encode_utf16().count() > MAX_UTF16_UNITS {
        return false;
    }
    let mut graphemes = value.graphemes(true);
    if graphemes.next().is_none() || graphemes.next().is_some() {
        return false;
    }
    value.contains('\u{20E3}') // a keycap
        || value.chars().any(|c| !c.is_ascii() && (c.is_emoji_char() || ('\u{1F1E6}'..='\u{1F1FF}').contains(&c)))
}

#[cfg(test)]
mod tests {
    use super::is_single;

    #[test]
    fn one_emoji_of_any_shape() {
        for emoji in ["📚", "👍🏽", "👨‍👩‍👧", "🇵🇹", "1️⃣", "#️⃣", "©", "❤️", "🏳️‍🌈"]
        {
            assert!(is_single(emoji), "{emoji}");
        }
    }

    #[test]
    fn not_one_emoji() {
        for value in ["", "a", "ab", "1", "#", "é", "😀😀", "😀 ", " 😀", "ok👍", "中"] {
            assert!(!is_single(value), "{value:?}");
        }
    }

    #[test]
    fn too_long_even_as_one_cluster() {
        let long = format!("😀{}", "\u{FE0F}".repeat(31));
        assert!(!is_single(&long));
    }
}
