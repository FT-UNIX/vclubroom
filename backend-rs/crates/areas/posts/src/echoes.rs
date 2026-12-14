//! #1482: what a post or comment says lives on in two other places, the feed's activity row and the inbox's notices.
//! These keep both in step, in the same transaction: rewritten on edit; on delete the activity goes and the notices
//! keep their place with neutral text (PT-20), never saying who removed it: "New post in Chess Club", "This post
//! isn't available."; a comment's keeps its own title.

use sqlx::PgConnection;
use uuid::Uuid;

use crate::excerpt;

/// The `NEW_POST` notice's title when the post has none (Java's `ForumNotificationListener`).
const UNTITLED: &str = "New post";
const POST_GONE: &str = "This post isn't available.";
const COMMENT_GONE: &str = "This comment isn't available.";

pub(crate) async fn post_edited(
    conn: &mut PgConnection,
    post: Uuid,
    title: Option<&str>,
    body: &str,
) -> Result<(), sqlx::Error> {
    let excerpt = excerpt(body);
    social::activities::post_edited(&mut *conn, post, title, &excerpt).await?;
    notify::inbox::rewrite(conn, &format!("NEW_POST:{post}"), Some(title.unwrap_or(UNTITLED)), &excerpt).await?;
    Ok(())
}

/// Deleted posts, each with its club.
pub(crate) async fn posts_deleted(conn: &mut PgConnection, posts: &[(Uuid, Uuid)]) -> Result<(), sqlx::Error> {
    let ids: Vec<Uuid> = posts.iter().map(|(post, _)| *post).collect();
    social::activities::post_deleted(&mut *conn, &ids).await?;
    let mut clubs: Vec<Uuid> = posts.iter().map(|(_, club)| *club).collect();
    clubs.sort_unstable();
    clubs.dedup();
    let names = clubs::find_many(&mut *conn, &clubs).await?;
    for (post, club) in posts {
        let title = names.get(club).map_or_else(|| UNTITLED.to_owned(), |c| format!("New post in {}", c.name));
        notify::inbox::rewrite(&mut *conn, &format!("NEW_POST:{post}"), Some(&title), POST_GONE).await?;
    }
    Ok(())
}

pub(crate) async fn comment_edited(conn: &mut PgConnection, comment: Uuid, body: &str) -> Result<(), sqlx::Error> {
    let excerpt = excerpt(body);
    for kind in ["NEW_COMMENT", "NEW_REPLY"] {
        notify::inbox::rewrite(&mut *conn, &format!("{kind}:{comment}"), None, &excerpt).await?;
    }
    Ok(())
}

pub(crate) async fn comments_deleted(conn: &mut PgConnection, comments: &[Uuid]) -> Result<(), sqlx::Error> {
    for comment in comments {
        for kind in ["NEW_COMMENT", "NEW_REPLY"] {
            notify::inbox::rewrite(&mut *conn, &format!("{kind}:{comment}"), None, COMMENT_GONE).await?;
        }
    }
    Ok(())
}
