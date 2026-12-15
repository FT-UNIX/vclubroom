//! The Clubroom team's pin (#1669) against a real database. Skipped without `TEST_DATABASE_URL`. One pin for the whole
//! database, so one test walks through it.

use clubs::Actor;
use platform::db::PgPool;
use posts::team_pin::{self, Error, LASTS, Refusal};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

async fn community_post(pool: &PgPool, author: Uuid, root: Option<Uuid>) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO community.posts (id, topic_id, author_id, body, root_id, reply_to_id, created_at)
         SELECT $1, t.id, $2, 'Hello', $3, $3, now() FROM community.topics t ORDER BY t.position LIMIT 1",
    )
    .bind(id)
    .bind(author)
    .bind(root)
    .execute(pool)
    .await
    .unwrap();
    id
}

async fn pin(
    pool: &PgPool,
    by: Actor,
    post: Uuid,
    restore: Option<OffsetDateTime>,
    now: OffsetDateTime,
) -> Result<team_pin::Pinned, Error> {
    let mut tx = pool.begin().await.unwrap();
    let pinned = team_pin::pin(&mut tx, by, post, restore, now).await;
    if pinned.is_ok() {
        tx.commit().await.unwrap();
    }
    pinned
}

/// One pin for the whole database: one test at a time holds it.
static ONE_PIN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn refused<T: std::fmt::Debug>(r: Result<T, Error>) -> Refusal {
    match r {
        Err(Error::Refused(r)) => r,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn one_post_is_pinned_at_a_time_and_unpins_itself() {
    let Some(pool) = platform::testing::database().await else { return };
    let _one = ONE_PIN.lock().await;
    let admin = Actor { user: identity::test_person(&pool, "pinadm", None).await, admin: true };
    let author = admin.user; // #1764: the team's pin is an admin's own post
    let first = community_post(&pool, author, None).await;
    let second = community_post(&pool, author, None).await;
    let reply = community_post(&pool, author, Some(first)).await;
    let now = OffsetDateTime::now_utc().replace_nanosecond(0).unwrap(); // as stored

    assert_eq!(refused(pin(&pool, admin, reply, None, now).await), Refusal::PostsOnly);
    let someone = identity::test_person(&pool, "pinother", None).await;
    let theirs = community_post(&pool, someone, None).await;
    let refusal = refused(pin(&pool, admin, theirs, None, now).await);
    assert_eq!(refusal, Refusal::OwnPostsOnly, "#1764: only an admin's own post");
    let p = refusal.problem();
    assert_eq!(
        (p.status, p.code.as_str(), p.detail.as_deref()),
        (400, "COMMUNITY_TEAM_PIN_OWN_POSTS_ONLY", Some("Only your own post can be pinned for the Clubroom team."))
    );
    assert_eq!(refused(pin(&pool, admin, Uuid::now_v7(), None, now).await), Refusal::NotFound);

    assert_eq!(
        refused(pin(&pool, admin, first, Some(now + Duration::days(1)), now).await),
        Refusal::CannotRestore,
        "never pinned: nothing to put back"
    );
    let pinned = pin(&pool, admin, first, None, now).await.unwrap();
    assert_eq!((pinned.pin.post_id, pinned.pin.pinned_until, pinned.replaced), (first, now + LASTS, None));
    let pinned = pinned.pin;
    let mut conn = pool.acquire().await.unwrap();
    assert_eq!(team_pin::current(&mut conn, now).await.unwrap(), Some(pinned));

    let soon = now + Duration::seconds(5);
    let second_pin = pin(&pool, admin, second, None, soon).await.unwrap();
    assert_eq!(second_pin.replaced, Some(pinned), "what the undo puts back");
    assert_eq!(team_pin::current(&mut conn, soon).await.unwrap().map(|p| p.post_id), Some(second), "replaced");

    // the 10 s undo: the replaced pin comes back with its own expiry, never a later one
    assert_eq!(
        refused(pin(&pool, admin, first, Some(pinned.pinned_until + Duration::seconds(1)), soon).await),
        Refusal::CannotRestore
    );
    assert_eq!(refused(pin(&pool, admin, first, Some(soon), soon).await), Refusal::CannotRestore, "not in the past");
    let undone = pin(&pool, admin, first, Some(pinned.pinned_until), soon).await.unwrap();
    assert_eq!((undone.pin, undone.replaced.map(|p| p.post_id)), (pinned, Some(second)));
    pin(&pool, admin, second, Some(second_pin.pin.pinned_until), soon).await.unwrap();
    let replaced: Option<String> = sqlx::query_scalar(
        "SELECT details->>'replaced' FROM audit.entries
         WHERE action = 'COMMUNITY_POST_TEAM_PINNED' AND target_id = $1 ORDER BY at LIMIT 1",
    )
    .bind(second.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(replaced, Some(first.to_string()));

    let later = soon + LASTS + Duration::seconds(1);
    assert_eq!(team_pin::current(&mut conn, later).await.unwrap(), None, "it unpins itself after 7 days");

    let mut tx = pool.begin().await.unwrap();
    assert!(!team_pin::unpin(&mut tx, admin, first, now).await.unwrap(), "not the pinned one");
    assert!(team_pin::unpin(&mut tx, admin, second, now).await.unwrap());
    tx.commit().await.unwrap();
    assert_eq!(team_pin::current(&mut conn, now).await.unwrap(), None);

    pin(&pool, admin, first, None, now).await.unwrap();
    sqlx::query("DELETE FROM community.posts WHERE id = $1").bind(reply).execute(&pool).await.unwrap();
    sqlx::query("DELETE FROM community.posts WHERE id = $1").bind(first).execute(&pool).await.unwrap();
    assert_eq!(team_pin::current(&mut conn, now).await.unwrap(), None, "a deleted post takes its pin with it");
}

/// TP-3: a deleted or removed post ends its pin, whichever backend did it, and restoring it doesn't bring the pin back.
/// TP-4: the replace confirm gets the author and how the post starts.
#[tokio::test]
async fn a_pin_ends_with_its_post_and_names_it() {
    let Some(pool) = platform::testing::database().await else { return };
    let _one = ONE_PIN.lock().await;
    let admin = Actor { user: identity::test_person(&pool, "pinadm2", None).await, admin: true };
    let author = admin.user; // #1764: the team's pin is an admin's own post
    let now = OffsetDateTime::now_utc().replace_nanosecond(0).unwrap();
    let mut conn = pool.acquire().await.unwrap();

    let post = community_post(&pool, author, None).await;
    pin(&pool, admin, post, None, now).await.unwrap();
    let shown = team_pin::shown(&mut conn, now).await.unwrap().expect("the pin");
    assert_eq!(shown.pin.post_id, post);
    assert_eq!(shown.author.map(|a| a.id), Some(author));
    assert_eq!(shown.excerpt.as_deref(), Some("Hello"));

    // removed (Java's moderation sets hidden_at), then restored: the pin stays gone
    sqlx::query("UPDATE community.posts SET hidden_at = now() WHERE id = $1").bind(post).execute(&pool).await.unwrap();
    assert_eq!(team_pin::current(&mut conn, now).await.unwrap(), None, "removed");
    sqlx::query("UPDATE community.posts SET hidden_at = NULL WHERE id = $1").bind(post).execute(&pool).await.unwrap();
    assert_eq!(team_pin::current(&mut conn, now).await.unwrap(), None, "restoring doesn't bring the pin back");
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM community.team_pin").fetch_one(&pool).await.unwrap();
    assert_eq!(left, 0, "the row itself is gone");

    // deleted by its author (deleted_at)
    pin(&pool, admin, post, None, now).await.unwrap();
    sqlx::query("UPDATE community.posts SET deleted_at = now() WHERE id = $1").bind(post).execute(&pool).await.unwrap();
    assert_eq!(team_pin::shown(&mut conn, now).await.unwrap(), None, "deleted");

    // an edit to another column leaves a pin alone
    let other = community_post(&pool, author, None).await;
    pin(&pool, admin, other, None, now).await.unwrap();
    sqlx::query("UPDATE community.posts SET body = 'Edited' WHERE id = $1").bind(other).execute(&pool).await.unwrap();
    assert_eq!(team_pin::current(&mut conn, now).await.unwrap().map(|p| p.post_id), Some(other));
}

/// TP-1, TP-2: the pinned post goes first on Everything's and its own topic's first page, only there, and only for
/// those who can see it; every view of it says until when.
#[tokio::test]
async fn the_pin_goes_first_on_everything_and_its_topic() {
    use platform::storage::PublicFiles;
    use posts::community::{self as c, Files};
    let Some(pool) = platform::testing::database().await else { return };
    let _one = ONE_PIN.lock().await;
    let public = PublicFiles::new("https://club.invalid");
    let files = || Files { public: &public, objects: None };
    let admin = Actor { user: identity::test_person(&pool, "pinadm3", None).await, admin: true };
    let author = admin.user; // #1764: the team's pin is an admin's own post
    let reader = identity::test_person(&pool, "pinread3", None).await;
    let now = OffsetDateTime::now_utc().replace_nanosecond(0).unwrap();

    let pinned = community_post(&pool, author, None).await;
    let newer = community_post(&pool, author, None).await;
    let until = pin(&pool, admin, pinned, None, now).await.unwrap().pin.pinned_until;
    let (own, other): (String, String) = sqlx::query_as(
        "SELECT t.slug, (SELECT o.slug FROM community.topics o WHERE o.id <> t.id AND o.archived_at IS NULL LIMIT 1)
         FROM community.posts p JOIN community.topics t ON t.id = p.topic_id WHERE p.id = $1",
    )
    .bind(pinned)
    .fetch_one(&pool)
    .await
    .unwrap();
    let mut conn = pool.acquire().await.unwrap();
    let ids = |page: &c::Page| page.items.iter().map(|v| v.id).collect::<Vec<_>>();

    for topic in [None, Some(own.as_str())] {
        let first = c::page(files(), &mut conn, reader, topic, None, false).await.unwrap();
        assert_eq!(first.items[0].id, pinned, "first on {topic:?}");
        assert_eq!(first.items[0].team_pinned_until, Some(until));
        assert_eq!(ids(&first).iter().filter(|i| **i == pinned).count(), 1, "once on {topic:?}");
        assert_eq!(first.items[1].team_pinned_until, None);
        let later = c::page(files(), &mut conn, reader, topic, Some(OffsetDateTime::now_utc()), false).await.unwrap();
        assert!(!ids(&later).contains(&pinned), "not in the list on {topic:?}");
    }
    let elsewhere = c::page(files(), &mut conn, reader, Some(&other), None, false).await.unwrap();
    assert!(!ids(&elsewhere).contains(&pinned), "another topic");

    // Following: in its place, unmarked (the pin shows only first on Everything and its topic, and in its thread)
    sqlx::query("INSERT INTO social.follows (follower_id, followee_id, created_at) VALUES ($1, $2, now())")
        .bind(reader)
        .bind(author)
        .execute(&pool)
        .await
        .unwrap();
    let following = c::page(files(), &mut conn, reader, None, None, true).await.unwrap();
    assert_eq!(ids(&following)[..2], [newer, pinned]);
    assert_eq!(following.items[1].team_pinned_until, None);
    let thread = c::thread(files(), &mut conn, reader, pinned).await.unwrap();
    assert_eq!(thread.post.team_pinned_until, Some(until));

    // across a block, not at all
    sqlx::query("INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now())")
        .bind(author)
        .bind(reader)
        .execute(&pool)
        .await
        .unwrap();
    let blocked = c::page(files(), &mut conn, reader, None, None, false).await.unwrap();
    assert!(!ids(&blocked).contains(&pinned) && !ids(&blocked).contains(&newer));

    let mut tx = pool.begin().await.unwrap();
    assert!(team_pin::unpin(&mut tx, admin, pinned, now).await.unwrap());
    tx.commit().await.unwrap();
}
