//! What a report about a post or a comment shows (#598 F3, Java's `ForumContent`): where it is, who wrote it, an
//! excerpt, and the whole of it as it is now (#1237's copy at report time is compared with it).

use domain::text::{java_len, java_strip};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

/// A post or comment as moderation reads it. Deleted: no excerpt, no text, no pictures. `removed` (#365 F365-1):
/// deleted by someone other than its author, a moderator.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reported {
    pub club: Uuid,
    pub channel: Uuid,
    pub author: Uuid,
    pub excerpt: Option<String>,
    pub link: String,
    pub deleted: bool,
    pub text: Option<String>,
    pub media: Vec<Uuid>,
    pub edited_at: Option<OffsetDateTime>,
    pub removed: bool,
}

/// Java's `ForumContentService.excerpt`: whitespace runs as one space, stripped, 200 UTF-16 units at most with "…".
#[must_use]
pub fn excerpt(text: &str) -> String {
    // Java's \s: ASCII whitespace only
    let flat =
        text.split([' ', '\t', '\n', '\x0b', '\x0c', '\r']).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let flat = java_strip(&flat).to_owned();
    if java_len(&flat) <= 200 {
        return flat;
    }
    let mut out = String::new();
    let mut units = 0;
    for c in flat.chars() {
        if units + c.len_utf16() > 199 {
            break;
        }
        units += c.len_utf16();
        out.push(c);
    }
    out.push('…');
    out
}

/// A post, deleted ones included.
///
/// # Errors
/// The database's.
pub async fn post(conn: &mut PgConnection, id: Uuid) -> Result<Option<Reported>, sqlx::Error> {
    let Some(p) = sqlx::query!(
        "SELECT club_id, channel_id, author_id, title, body, status, edited_at, deleted_by FROM forum.posts WHERE id = $1",
        id
    )
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(None);
    };
    let deleted = p.status == "DELETED";
    let media = if deleted {
        Vec::new()
    } else {
        sqlx::query_scalar!("SELECT media_id FROM forum.post_media WHERE post_id = $1 ORDER BY position", id)
            .fetch_all(&mut *conn)
            .await?
    };
    let (excerpt_of, text) = match &p.title {
        None => (p.body.clone(), p.body.clone()),
        Some(title) => (format!("{title} — {}", p.body), format!("{title}\n\n{}", p.body)),
    };
    Ok(Some(Reported {
        club: p.club_id,
        channel: p.channel_id,
        author: p.author_id,
        excerpt: (!deleted).then(|| excerpt(&excerpt_of)),
        link: format!("/posts/{id}"),
        deleted,
        text: (!deleted).then_some(text),
        media,
        edited_at: p.edited_at,
        removed: deleted && p.deleted_by != Some(p.author_id),
    }))
}

/// A comment, with its post's club and channel; deleted ones included. A comment has no pictures.
///
/// # Errors
/// The database's.
pub async fn comment(conn: &mut PgConnection, id: Uuid) -> Result<Option<Reported>, sqlx::Error> {
    let c = sqlx::query!(
        "SELECT c.post_id, c.author_id, c.body, c.edited_at, c.deleted_at, c.deleted_by, p.club_id, p.channel_id
         FROM forum.comments c JOIN forum.posts p ON p.id = c.post_id WHERE c.id = $1",
        id
    )
    .fetch_optional(conn)
    .await?;
    Ok(c.map(|c| {
        let deleted = c.deleted_at.is_some();
        Reported {
            club: c.club_id,
            channel: c.channel_id,
            author: c.author_id,
            excerpt: (!deleted).then(|| excerpt(&c.body)),
            link: format!("/posts/{}", c.post_id),
            deleted,
            text: (!deleted).then(|| c.body.clone()),
            media: Vec::new(),
            edited_at: c.edited_at,
            removed: deleted && c.deleted_by != Some(c.author_id),
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::excerpt;

    #[test]
    fn excerpts_are_one_line_of_200_at_most() {
        assert_eq!(excerpt("  Kit list —\n\n bring  solder "), "Kit list — bring solder");
        assert_eq!(excerpt(&"x".repeat(200)), "x".repeat(200));
        assert_eq!(excerpt(&"x".repeat(201)), format!("{}…", "x".repeat(199)));
    }
}
