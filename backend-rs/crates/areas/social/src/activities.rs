//! The activity log behind the feed (`social.activities`; Java's `ActivityRecorder` writes it). #1482: a post's
//! `POSTED` row follows the post, so nothing it no longer says lives on in anyone's feed.

use sqlx::PgConnection;
use uuid::Uuid;

/// The post's row shows its new title and excerpt (up to 200 and 300 UTF-16 units, as Java's `clip`).
///
/// # Errors
/// The database's.
pub async fn post_edited(
    conn: &mut PgConnection,
    post: Uuid,
    title: Option<&str>,
    excerpt: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE social.activities SET title = $2, excerpt = $3 WHERE kind = 'POSTED' AND target_id = $1",
        post,
        title.map(|t| clip(t, 200)),
        clip(excerpt, 300)
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// A deleted post leaves the feed.
///
/// # Errors
/// The database's.
pub async fn post_deleted(conn: &mut PgConnection, posts: &[Uuid]) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM social.activities WHERE kind = 'POSTED' AND target_id = ANY($1)", posts)
        .execute(conn)
        .await?;
    Ok(())
}

/// Java's `clip`: the text, or its first `max - 1` UTF-16 units and "…" (never splitting a character).
fn clip(text: &str, max: usize) -> String {
    if text.encode_utf16().count() <= max {
        return text.to_owned();
    }
    let mut units = 0;
    let mut out = String::new();
    for c in text.chars() {
        units += c.len_utf16();
        if units > max - 1 {
            break;
        }
        out.push(c);
    }
    out.push('\u{2026}');
    out
}

#[cfg(test)]
mod tests {
    use super::clip;

    #[test]
    fn clips_as_java_does_without_splitting_a_character() {
        assert_eq!(clip("short", 5), "short");
        assert_eq!(clip("abcdef", 5), "abcd\u{2026}");
        assert_eq!(clip("abc\u{1F600}x", 5), "abc\u{2026}"); // the emoji is two units: it doesn't fit before "…"
    }
}
