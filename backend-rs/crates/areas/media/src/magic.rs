//! #1512: a file's first bytes against the type it was uploaded as. Storage keeps the declared type and serves it
//! with that, so a file that's really something else is refused at completion, before anyone is shown it.

/// How many first bytes [`matches`] looks at.
pub const NEEDED: usize = 12;

/// Whether `head` (the file's first bytes, [`NEEDED`] or all of a shorter file) starts as `content_type`'s files do.
/// A type it doesn't know never matches.
#[must_use]
pub fn matches(content_type: &str, head: &[u8]) -> bool {
    let riff = |form: &[u8; 4]| head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == form;
    match content_type {
        "image/jpeg" => head.starts_with(&[0xFF, 0xD8, 0xFF]),
        "image/png" => head.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/gif" => head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a"),
        "image/webp" => riff(b"WEBP"),
        "audio/wav" => riff(b"WAVE"),
        "video/mp4" => head.len() >= 8 && &head[4..8] == b"ftyp",
        "video/webm" | "audio/webm" => head.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]),
        "audio/ogg" => head.starts_with(b"OggS"),
        // An ID3 tag first, or straight into an MPEG audio frame (11 sync bits)
        "audio/mpeg" => head.starts_with(b"ID3") || (head.len() >= 2 && head[0] == 0xFF && head[1] & 0xE0 == 0xE0),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::matches;

    #[test]
    fn each_type_by_its_first_bytes() {
        let cases: [(&str, &[u8]); 11] = [
            ("image/jpeg", &[0xFF, 0xD8, 0xFF, 0xE0]),
            ("image/png", b"\x89PNG\r\n\x1a\n\0\0\0\r"),
            ("image/gif", b"GIF89a\x01\0"),
            ("image/gif", b"GIF87a\x01\0"),
            ("image/webp", b"RIFF\x10\0\0\0WEBPVP8 "),
            ("audio/wav", b"RIFF\x10\0\0\0WAVEfmt "),
            ("video/mp4", b"\0\0\0\x20ftypisom"),
            ("video/webm", &[0x1A, 0x45, 0xDF, 0xA3, 0x9F]),
            ("audio/ogg", b"OggS\0\x02"),
            ("audio/mpeg", b"ID3\x04\0"),
            ("audio/mpeg", &[0xFF, 0xFB, 0x90, 0x64]),
        ];
        for (content_type, head) in cases {
            assert!(matches(content_type, head), "{content_type}");
        }
    }

    #[test]
    fn a_file_that_is_something_else_does_not_match() {
        assert!(!matches("image/png", b"<html><script>"));
        assert!(!matches("image/jpeg", b"\x89PNG\r\n\x1a\n"));
        assert!(!matches("image/webp", b"RIFF\x10\0\0\0WAVEfmt "));
        assert!(!matches("video/mp4", b"\0\0\0\x20moov"));
        assert!(!matches("audio/mpeg", &[0xFF, 0x1B]));
        assert!(!matches("image/png", b""));
        assert!(!matches("image/svg+xml", b"<svg"));
    }
}
