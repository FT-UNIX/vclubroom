//! #1482: what a post or comment says lives on in two other places, the feed's activity row and the inbox's notices.
//! These keep both in step, in the same transaction: rewritten on edit; on delete the activity goes and the notices
//! keep their place with neutral text (PT-20), never naming who removed it (the design lead's words, 2026-12-14):
//! - a post's: "A post in Chess Club", "This post isn't available.";
//! - a comment on it: "Tiago commented on a post in Chess Club", "This post isn't available." (NT-1's title quotes
//!   the post's, so it goes); a reply's title names no post and stays;
//! - a deleted comment's: "A comment in Chess Club", "This comment isn't available.".

use sqlx::PgConnection;
use uuid::Uuid;

use crate::excerpt;

/// A gone post's notice, when its club can't be named.
const A_POST: &str = "A post";
const POST_GONE: &str = "This post isn't available.";
const COMMENT_GONE: &str = "This comment isn't available.";

pub(crate) async fn post_edited(
    conn: &mut PgConnection,
    post: Uuid,
    title: Option<&str>,
    body: &str,
) -> Result<(), sqlx::Error> {
    let excerpt = excerpt(body);
    social::activity::post_edited(&mut *conn, post, title, &excerpt).await?;
    // The code review on #1482: the notices keep NT-1's forms (#1617): the post's T3, its comments' T1 quoting it
    let Some(place) = sqlx::query!(
        r#"SELECT coalesce(nullif(btrim(u.display_name), ''), u.handle, 'Someone') AS "who!", c.name AS "club?",
                  ch.name AS "channel?"
           FROM forum.posts p LEFT JOIN identity.users u ON u.id = p.author_id
           LEFT JOIN club.clubs c ON c.id = p.club_id LEFT JOIN space.channels ch ON ch.id = p.channel_id
           WHERE p.id = $1"#,
        post
    )
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(());
    };
    let t3 = notify::titles::new_post(&place.who, title, place.club.as_deref(), place.channel.as_deref());
    notify::inbox::rewrite(&mut *conn, &format!("NEW_POST:{post}"), Some(&t3), &excerpt).await?;
    let commenters = sqlx::query!(
        r#"SELECT m.id, coalesce(nullif(btrim(u.display_name), ''), u.handle, 'Someone') AS "who!"
           FROM forum.comments m LEFT JOIN identity.users u ON u.id = m.author_id
           WHERE m.post_id = $1 AND m.deleted_at IS NULL"#,
        post
    )
    .fetch_all(&mut *conn)
    .await?;
    for c in commenters {
        let t1 = notify::titles::new_comment(&c.who, title, place.club.as_deref());
        notify::inbox::retitle(&mut *conn, &format!("NEW_COMMENT:{}", c.id), &t1).await?;
    }
    Ok(())
}

/// Deleted posts, each with its club.
pub(crate) async fn posts_deleted(conn: &mut PgConnection, posts: &[(Uuid, Uuid)]) -> Result<(), sqlx::Error> {
    let ids: Vec<Uuid> = posts.iter().map(|(post, _)| *post).collect();
    social::activity::post_deleted(&mut *conn, &ids).await?;
    let mut clubs: Vec<Uuid> = posts.iter().map(|(_, club)| *club).collect();
    clubs.sort_unstable();
    clubs.dedup();
    let names = clubs::find_many(&mut *conn, &clubs).await?;
    for (post, club) in posts {
        let club = names.get(club).map(|c| c.name.as_str());
        let title = club.map_or_else(|| A_POST.to_owned(), |c| format!("{A_POST} in {c}"));
        notify::inbox::rewrite(&mut *conn, &format!("NEW_POST:{post}"), Some(&title), POST_GONE).await?;
        // the comments on it: their notices quote the post's title (NT-1), so it goes too
        let commenters = sqlx::query!(
            r#"SELECT m.id, coalesce(nullif(btrim(u.display_name), ''), u.handle, 'Someone') AS "who!"
               FROM forum.comments m LEFT JOIN identity.users u ON u.id = m.author_id
               WHERE m.post_id = $1 AND m.deleted_at IS NULL"#,
            post
        )
        .fetch_all(&mut *conn)
        .await?;
        for c in commenters {
            let title = match club {
                Some(club) => format!("{} commented on a post in {club}", c.who),
                None => format!("{} commented on a post", c.who),
            };
            notify::inbox::rewrite(&mut *conn, &format!("NEW_COMMENT:{}", c.id), Some(&title), POST_GONE).await?;
        }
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
    let clubs = sqlx::query!(
        r#"SELECT m.id, c.name AS "club?" FROM forum.comments m JOIN forum.posts p ON p.id = m.post_id
           LEFT JOIN club.clubs c ON c.id = p.club_id WHERE m.id = ANY($1)"#,
        comments
    )
    .fetch_all(&mut *conn)
    .await?;
    for comment in comments {
        let club = clubs.iter().find(|r| r.id == *comment).and_then(|r| r.club.as_deref());
        let title = club.map_or_else(|| "A comment".to_owned(), |c| format!("A comment in {c}"));
        for kind in ["NEW_COMMENT", "NEW_REPLY"] {
            notify::inbox::rewrite(&mut *conn, &format!("{kind}:{comment}"), Some(&title), COMMENT_GONE).await?;
        }
    }
    Ok(())
}
