//! The Community tab against a real database (Java's `CommunityIntegrationTests`, ported). Skipped without
//! `TEST_DATABASE_URL`. Each test makes its own people and posts in the seeded topics, and reads its own pages.

use platform::db::PgPool;
use platform::storage::PublicFiles;
use posts::community::{self as c, Error, Files, NewPost, Refusal};
use time::OffsetDateTime;
use uuid::Uuid;

fn files(public: &PublicFiles) -> Files<'_> {
    Files { public, objects: None }
}

fn refused<T: std::fmt::Debug>(r: Result<T, Error>) -> Refusal {
    match r {
        Err(Error::Refused(r)) => r,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

async fn topic(pool: &PgPool, slug: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM community.topics WHERE slug = $1").bind(slug).fetch_one(pool).await.unwrap()
}

fn text(topic: Uuid, body: &str) -> NewPost {
    NewPost { topic_id: Some(topic), body: Some(body.into()), ..NewPost::default() }
}

async fn publish(pool: &PgPool, public: &PublicFiles, me: Uuid, new: NewPost) -> Result<c::PostView, Error> {
    let mut tx = pool.begin().await.unwrap();
    let made = c::publish(files(public), &mut tx, me, new, OffsetDateTime::now_utc()).await;
    if made.is_ok() {
        tx.commit().await.unwrap();
    }
    made
}

async fn mine(pool: &PgPool, public: &PublicFiles, me: Uuid, topic: Option<&str>, following: bool) -> Vec<c::PostView> {
    let mut conn = pool.acquire().await.unwrap();
    let page = c::page(files(public), &mut conn, me, topic, OffsetDateTime::now_utc(), following).await.unwrap();
    page.items
}

async fn block(pool: &PgPool, blocker: Uuid, blocked: Uuid) {
    sqlx::query("INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now())")
        .bind(blocker)
        .bind(blocked)
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn posts_and_replies_thread_under_their_root() {
    let Some(pool) = platform::testing::database().await else { return };
    let public = PublicFiles::new("https://club.invalid");
    let ana = identity::test_person(&pool, "cana", None).await;
    let rui = identity::test_person(&pool, "crui", None).await;
    let general = topic(&pool, "general").await;

    assert_eq!(refused(publish(&pool, &public, ana, text(general, "  ")).await), Refusal::Empty);
    assert_eq!(refused(publish(&pool, &public, ana, text(general, &"é".repeat(501))).await), Refusal::TooLong);
    assert!(publish(&pool, &public, ana, text(general, &"é".repeat(500))).await.is_ok());
    let no_topic = NewPost { body: Some("hi".into()), ..NewPost::default() };
    assert_eq!(refused(publish(&pool, &public, ana, no_topic).await), Refusal::TopicInvalid);
    let images = NewPost { media_ids: (0..5).map(|_| Uuid::now_v7()).collect(), ..text(general, "five") };
    assert_eq!(refused(publish(&pool, &public, ana, images).await), Refusal::TooManyImages);

    let post = publish(&pool, &public, ana, text(general, " Hello everyone ")).await.unwrap();
    assert_eq!(post.body.as_deref(), Some("Hello everyone"));
    assert!(post.mine);
    assert_eq!(post.topic.as_ref().map(|t| t.slug.as_str()), Some("general"));

    // A reply to a reply lands in the root's thread, in the root's topic whatever was asked.
    let help = topic(&pool, "help").await;
    let reply = NewPost { reply_to: Some(post.id), ..text(help, "Welcome!") };
    let reply = publish(&pool, &public, rui, reply).await.unwrap();
    assert_eq!(reply.root_id, Some(post.id));
    assert_eq!(reply.topic.as_ref().map(|t| t.slug.as_str()), Some("general"));
    let deeper =
        publish(&pool, &public, ana, NewPost { reply_to: Some(reply.id), ..text(help, "Thanks") }).await.unwrap();
    assert_eq!((deeper.root_id, deeper.reply_to_id), (Some(post.id), Some(reply.id)));

    let mut conn = pool.acquire().await.unwrap();
    let thread = c::thread(files(&public), &mut conn, rui, reply.id).await.unwrap();
    assert_eq!(thread.post.id, post.id, "a reply opens its whole thread");
    assert_eq!(thread.post.reply_count, 2);
    assert_eq!(thread.replies.iter().map(|r| r.id).collect::<Vec<_>>(), [reply.id, deeper.id]);

    // Replies aren't posts in the lists; the author deletes, and the thread keeps the reply's place.
    let general_page = mine(&pool, &public, rui, Some("general"), false).await;
    assert!(general_page.iter().any(|p| p.id == post.id));
    assert!(!general_page.iter().any(|p| p.id == reply.id));
    assert_eq!(refused(c::delete(&mut conn, ana, reply.id, OffsetDateTime::now_utc()).await), Refusal::NotYours);
    c::delete(&mut conn, rui, reply.id, OffsetDateTime::now_utc()).await.unwrap();
    c::delete(&mut conn, rui, reply.id, OffsetDateTime::now_utc()).await.unwrap();
    let thread = c::thread(files(&public), &mut conn, ana, post.id).await.unwrap();
    assert_eq!(thread.post.reply_count, 1);
    let gone = &thread.replies[0];
    assert!(gone.deleted && !gone.hidden && gone.body.is_none() && gone.author.is_none());

    c::delete(&mut conn, ana, post.id, OffsetDateTime::now_utc()).await.unwrap();
    assert_eq!(refused(c::thread(files(&public), &mut conn, ana, post.id).await), Refusal::NotFound);
}

#[tokio::test]
async fn nothing_crosses_a_block() {
    let Some(pool) = platform::testing::database().await else { return };
    let public = PublicFiles::new("https://club.invalid");
    let ana = identity::test_person(&pool, "cbana", None).await;
    let rui = identity::test_person(&pool, "cbrui", None).await;
    let general = topic(&pool, "general").await;
    let post = publish(&pool, &public, ana, text(general, "Blocked soon")).await.unwrap();
    block(&pool, ana, rui).await;

    assert!(!mine(&pool, &public, rui, None, false).await.iter().any(|p| p.id == post.id));
    let mut conn = pool.acquire().await.unwrap();
    assert_eq!(refused(c::thread(files(&public), &mut conn, rui, post.id).await), Refusal::NotFound);
    let reply = NewPost { reply_to: Some(post.id), ..text(general, "hey") };
    assert_eq!(refused(publish(&pool, &public, rui, reply).await), Refusal::NotFound);
    let now = OffsetDateTime::now_utc();
    assert_eq!(refused(c::react(files(&public), &mut conn, rui, post.id, "👍", true, now).await), Refusal::NotFound);
    assert_eq!(refused(c::repost(files(&public), &mut conn, rui, post.id, now).await), Refusal::NotFound);

    // A pinned post isn't shown across it either, either way.
    c::pin(&mut conn, ana, Some(post.id)).await.unwrap();
    assert!(c::pinned_of(files(&public), &mut conn, rui, ana).await.unwrap().is_none());
    assert_eq!(c::pinned_of(files(&public), &mut conn, ana, ana).await.unwrap().map(|p| p.id), Some(post.id));
}

#[tokio::test]
async fn reactions_reposts_quotes_and_pins() {
    let Some(pool) = platform::testing::database().await else { return };
    let public = PublicFiles::new("https://club.invalid");
    let ana = identity::test_person(&pool, "crana", None).await;
    let rui = identity::test_person(&pool, "crrui", None).await;
    let eva = identity::test_person(&pool, "creva", None).await;
    let projects = topic(&pool, "projects").await;
    let post = publish(&pool, &public, ana, text(projects, "My robot")).await.unwrap();
    let mut conn = pool.acquire().await.unwrap();
    let now = OffsetDateTime::now_utc();

    assert_eq!(refused(c::react(files(&public), &mut conn, rui, post.id, "hi", true, now).await), Refusal::OneEmoji);
    assert!(matches!(
        c::react(files(&public), &mut conn, rui, post.id, ":no_such_emoji:", true, now).await,
        Err(Error::NoSuchEmoji(_))
    ));
    c::react(files(&public), &mut conn, rui, post.id, "🔥", true, now).await.unwrap();
    let seen = c::react(files(&public), &mut conn, rui, post.id, "🔥", true, now).await.unwrap();
    assert_eq!(seen.reaction_counts.get("🔥"), Some(&1));
    assert_eq!(seen.my_reactions, ["🔥"]);
    let seen = c::react(files(&public), &mut conn, eva, post.id, "🔥", true, now).await.unwrap();
    assert_eq!((seen.reaction_counts.get("🔥"), seen.my_reactions.len()), (Some(&2), 1));
    let seen = c::react(files(&public), &mut conn, rui, post.id, "🔥", false, now).await.unwrap();
    assert_eq!((seen.reaction_counts.get("🔥"), seen.my_reactions.len()), (Some(&1), 0));

    // A repost reaches followers, once, and never Everything; it answers the original.
    sqlx::query("INSERT INTO social.follows (follower_id, followee_id, created_at) VALUES ($1, $2, now())")
        .bind(eva)
        .bind(rui)
        .execute(&pool)
        .await
        .unwrap();
    let original = c::repost(files(&public), &mut conn, rui, post.id, now).await.unwrap();
    assert_eq!((original.id, original.repost_count, original.reposted_by_me), (post.id, 1, true));
    let again = c::repost(files(&public), &mut conn, rui, post.id, now).await.unwrap();
    assert_eq!(again.repost_count, 1);
    let followed = mine(&pool, &public, eva, None, true).await;
    let shared = followed.iter().find(|p| p.repost_of.as_ref().is_some_and(|o| o.id == post.id)).expect("the repost");
    assert_eq!(shared.author.as_ref().map(|a| a.id), Some(rui));
    assert!(!mine(&pool, &public, eva, None, false).await.iter().any(|p| p.id == shared.id));
    // A repost's id opens the post it shares; reposting a repost shares the original.
    assert_eq!(c::thread(files(&public), &mut conn, eva, shared.id).await.unwrap().post.id, post.id);
    assert_eq!(c::repost(files(&public), &mut conn, eva, shared.id, now).await.unwrap().repost_count, 2);
    let back = c::unrepost(files(&public), &mut conn, rui, shared.id, now).await.unwrap();
    assert_eq!((back.id, back.repost_count, back.reposted_by_me), (post.id, 1, false));
    assert_eq!(c::repost(files(&public), &mut conn, rui, post.id, now).await.unwrap().repost_count, 2, "again");

    // A quote embeds its post, in its topic unless another is chosen.
    let quote = publish(
        &pool,
        &public,
        eva,
        NewPost { quote_of: Some(post.id), body: Some("Nice".into()), ..NewPost::default() },
    )
    .await
    .unwrap();
    assert_eq!(quote.topic.as_ref().map(|t| t.slug.as_str()), Some("projects"));
    let embedded = quote.quote_of.as_ref().expect("the quoted post");
    assert_eq!((embedded.id, embedded.body.as_deref()), (post.id, Some("My robot")));
    assert!(embedded.quote_of.is_none() && embedded.repost_of.is_none());

    // Pins: my own posts only, not replies or reposts; None unpins.
    assert_eq!(refused(c::pin(&mut conn, rui, Some(post.id)).await), Refusal::CannotPin);
    assert_eq!(refused(c::pin(&mut conn, rui, Some(shared.id)).await), Refusal::CannotPin);
    c::pin(&mut conn, ana, Some(post.id)).await.unwrap();
    assert_eq!(c::pinned_of(files(&public), &mut conn, rui, ana).await.unwrap().map(|p| p.id), Some(post.id));
    c::pin(&mut conn, ana, None).await.unwrap();
    assert!(c::pinned_of(files(&public), &mut conn, rui, ana).await.unwrap().is_none());
}
