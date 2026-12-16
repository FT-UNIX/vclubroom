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
    // a page before now, not the first: the team's pin, when another test file left one, doesn't go first
    let page = c::page(files(public), &mut conn, me, topic, Some(OffsetDateTime::now_utc()), following).await.unwrap();
    page.items
}

async fn block(pool: &PgPool, who: Uuid, whom: Uuid) {
    sqlx::query("INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now())")
        .bind(who)
        .bind(whom)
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

    // #1096 (CO-3, PT-20): the first post deleted, its thread stays with a blank first post while a reply lives
    c::delete(&mut conn, ana, post.id, OffsetDateTime::now_utc()).await.unwrap();
    let kept = c::thread(files(&public), &mut conn, rui, post.id).await.unwrap();
    assert!(kept.post.deleted && kept.post.body.is_none() && kept.post.author.is_none());
    assert!(kept.replies.iter().any(|r| r.id == deeper.id && !r.deleted));
    let reply = NewPost { reply_to: Some(deeper.id), ..text(general, "still here?") };
    assert_eq!(refused(publish(&pool, &public, rui, reply).await), Refusal::ThreadClosed, "it takes no new replies");
    // a removed first post reads the same (CG-1): the box, the replies, no new ones
    sqlx::query("UPDATE community.posts SET deleted_at = NULL, hidden_at = now(), hidden_by = $2 WHERE id = $1")
        .bind(post.id)
        .bind(rui)
        .execute(&pool)
        .await
        .unwrap();
    let removed = c::thread(files(&public), &mut conn, rui, post.id).await.unwrap();
    assert!(removed.post.hidden && removed.post.body.is_none() && removed.post.author.is_none());
    assert!(removed.replies.iter().any(|r| r.id == deeper.id && !r.deleted));
    let reply = NewPost { reply_to: Some(deeper.id), ..text(general, "still here?") };
    assert_eq!(refused(publish(&pool, &public, rui, reply).await), Refusal::ThreadClosed);
    // and with nothing left under it, it goes
    let deeper_author = deeper.author.as_ref().map(|a| a.id).unwrap();
    c::delete(&mut conn, deeper_author, deeper.id, OffsetDateTime::now_utc()).await.unwrap();
    assert_eq!(refused(c::thread(files(&public), &mut conn, ana, post.id).await), Refusal::NotFound);

    // #1080 (MO-14): but moderators still see it, with what it said and who removed it, when and why
    sqlx::query(
        "UPDATE community.posts SET hidden_reason = 'Rule 1: Be respectful.', hidden_note = 'Repeated.' WHERE id = $1",
    )
    .bind(post.id)
    .execute(&pool)
    .await
    .unwrap();
    let seen = c::thread_as(files(&public), &mut conn, rui, true, post.id).await.unwrap();
    assert!(seen.post.hidden && !seen.post.deleted);
    assert_eq!(seen.post.body.as_deref(), Some("Hello everyone"));
    assert_eq!(seen.post.author.as_ref().map(|a| a.id), Some(ana));
    let removal = seen.post.removal.as_ref().unwrap();
    assert_eq!(removal.removed_by.as_ref().map(|p| p.id), Some(rui));
    assert_eq!(
        (removal.reason.as_deref(), removal.note.as_deref()),
        (Some("Rule 1: Be respectful."), Some("Repeated."))
    );
    assert!(!removal.purged);
    let json = serde_json::to_value(&seen.post).unwrap();
    assert_eq!(json["removal"]["reason"], "Rule 1: Be respectful.");
    // after the 90-day purge, it says so; and nobody else ever gets the banner
    sqlx::query("UPDATE community.posts SET body = '', media_ids = '{}', hidden_reason = NULL, hidden_note = NULL WHERE id = $1")
        .bind(post.id)
        .execute(&pool)
        .await
        .unwrap();
    let purged = c::thread_as(files(&public), &mut conn, rui, true, post.id).await.unwrap();
    assert!(purged.post.body.is_none() && purged.post.removal.as_ref().is_some_and(|r| r.purged));
    assert!(serde_json::to_value(&removed.post).unwrap().get("removal").is_none());
    // R9C-1: a moderator opens it across a block (blocking one doesn't hide posts from moderation); nobody else does
    block(&pool, ana, rui).await;
    let across = c::thread_as(files(&public), &mut conn, rui, true, post.id).await.unwrap();
    assert!(across.post.removal.is_some());
    assert_eq!(refused(c::thread_as(files(&public), &mut conn, rui, false, post.id).await), Refusal::NotFound);
}

/// The notices asked of the worker for this person (the outbox rows [`notify::request`] writes).
async fn notices(pool: &PgPool, to: Uuid) -> Vec<serde_json::Value> {
    sqlx::query_scalar(
        "SELECT payload->'draft' FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'recipients' ? $1
         ORDER BY created_at, id",
    )
    .bind(to.to_string())
    .fetch_all(pool)
    .await
    .unwrap()
}

/// #1096 (CO-2, CG-1): a reply, a quote and a repost each tell the post's author, never yourself; a repost once.
#[tokio::test]
async fn replies_quotes_and_reposts_tell_the_author() {
    let Some(pool) = platform::testing::database().await else { return };
    let public = PublicFiles::new("https://club.invalid");
    let ana = identity::test_person(&pool, "nana", None).await;
    let rui = identity::test_person(&pool, "nrui", None).await;
    let general = topic(&pool, "general").await;
    let topic_name: String = sqlx::query_scalar("SELECT name FROM community.topics WHERE id = $1")
        .bind(general)
        .fetch_one(&pool)
        .await
        .unwrap();
    let rui_name: String = sqlx::query_scalar("SELECT display_name FROM identity.users WHERE id = $1")
        .bind(rui)
        .fetch_one(&pool)
        .await
        .unwrap();

    let post = publish(&pool, &public, ana, text(general, "Robot night?")).await.unwrap();
    publish(&pool, &public, ana, NewPost { reply_to: Some(post.id), ..text(general, "me first") }).await.unwrap();
    assert!(notices(&pool, ana).await.is_empty(), "never about yourself");

    let reply = publish(
        &pool,
        &public,
        rui,
        NewPost { reply_to: Some(post.id), ..text(general, "\n  Count me in\nsecond line") },
    )
    .await
    .unwrap();
    let quote = publish(&pool, &public, rui, NewPost { quote_of: Some(post.id), ..text(general, "Look at this") })
        .await
        .unwrap();
    let mut conn = pool.acquire().await.unwrap();
    for _ in 0..2 {
        c::repost(files(&public), &mut conn, rui, post.id, OffsetDateTime::now_utc()).await.unwrap();
        c::unrepost(files(&public), &mut conn, rui, post.id, OffsetDateTime::now_utc()).await.unwrap();
    }
    let told = notices(&pool, ana).await;
    let said: Vec<(&str, &str, Option<&str>, &str)> = told
        .iter()
        .map(|d| {
            (
                d["type"].as_str().unwrap(),
                d["title"].as_str().unwrap(),
                d["body"].as_str(),
                d["dedupKey"].as_str().unwrap(),
            )
        })
        .collect();
    let reply_key = format!("COMMUNITY_REPLY:{}", reply.id);
    let quote_key = format!("COMMUNITY_QUOTE:{}", quote.id);
    let repost_key = format!("COMMUNITY_REPOST:{}:{rui}", post.id);
    let (who, place) = (domain::text::isolate(&rui_name), domain::text::isolate(&topic_name)); // #1233
    let replied = format!("{who} replied to your post in {place}");
    let quoted = format!("{who} quoted your post in {place}");
    let reposted = format!("{who} reposted your post in {place}");
    assert_eq!(
        said[..3],
        [
            ("COMMUNITY_REPLY", replied.as_str(), Some("Count me in"), reply_key.as_str()),
            ("COMMUNITY_REPLY", quoted.as_str(), Some("Look at this"), quote_key.as_str()),
            ("COMMUNITY_REPOST", reposted.as_str(), None, repost_key.as_str()),
        ]
    );
    // the second repost asks again under the same key: the inbox keeps one (the dedup key), so asking twice is fine
    assert!(said[3..].iter().all(|s| s.3 == repost_key));
    // CE-4 (#1869): a reply to Rui's reply tells him Ana replied to his comment, as clubs say it
    let ana_name: String = sqlx::query_scalar("SELECT display_name FROM identity.users WHERE id = $1")
        .bind(ana)
        .fetch_one(&pool)
        .await
        .unwrap();
    publish(&pool, &public, ana, NewPost { reply_to: Some(reply.id), ..text(general, "See you there") }).await.unwrap();
    let to_rui = notices(&pool, rui).await;
    let comment = format!("{} replied to your comment in {place}", domain::text::isolate(&ana_name));
    assert_eq!(to_rui.last().and_then(|d| d["title"].as_str()), Some(comment.as_str()));
    assert_eq!(told[0]["data"]["postId"], post.id.to_string(), "one push per post of mine (PU-5's tag)");

    // the code review on S09c: once the reply is deleted, its notice keeps its place but stops quoting it
    let request: notify::Request = serde_json::from_value(
        sqlx::query_scalar::<_, serde_json::Value>(
            "SELECT payload FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'draft'->>'dedupKey' = $1",
        )
        .bind(&reply_key)
        .fetch_one(&pool)
        .await
        .unwrap(),
    )
    .unwrap();
    notify::dispatch::handle(&pool, &request, OffsetDateTime::now_utc()).await.unwrap();
    c::delete(&mut conn, rui, reply.id, OffsetDateTime::now_utc()).await.unwrap();
    let body: Option<String> = sqlx::query_scalar("SELECT body FROM notification.notifications WHERE dedup_key = $1")
        .bind(&reply_key)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(body.as_deref(), Some(c::GONE));

    // a reply that also quotes the same person's post tells them once
    let before = notices(&pool, ana).await.len();
    let both = NewPost { reply_to: Some(post.id), quote_of: Some(post.id), ..text(general, "both at once") };
    publish(&pool, &public, rui, both).await.unwrap();
    assert_eq!(notices(&pool, ana).await.len(), before + 1);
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
    assert_eq!(seen.reaction_counts.get("🔥"), Some(1));
    assert_eq!(seen.my_reactions, ["🔥"]);
    let seen = c::react(files(&public), &mut conn, eva, post.id, "🔥", true, now).await.unwrap();
    assert_eq!((seen.reaction_counts.get("🔥"), seen.my_reactions.len()), (Some(2), 1));
    let seen = c::react(files(&public), &mut conn, rui, post.id, "🔥", false, now).await.unwrap();
    assert_eq!((seen.reaction_counts.get("🔥"), seen.my_reactions.len()), (Some(1), 0));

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

/// #1531: a closed (archived) topic takes no replies, reposts, quotes or new reactions (taking one back still
/// works); a reply needs its thread's root too; a removed reply deleted afterwards isn't counted down twice; and
/// reactions show in the order they were first given.
#[tokio::test]
async fn closed_topics_roots_counts_and_reaction_order() {
    let Some(pool) = platform::testing::database().await else { return };
    let public = PublicFiles::new("https://club.invalid");
    let ana = identity::test_person(&pool, "c31ana", None).await;
    let rui = identity::test_person(&pool, "c31rui", None).await;
    let eva = identity::test_person(&pool, "c31eva", None).await;
    let closing = Uuid::now_v7();
    sqlx::query("INSERT INTO community.topics (id, slug, name, created_at) VALUES ($1, $2, 'Closing', now())")
        .bind(closing)
        .bind(format!("closing-{}", &closing.to_string()[..8]))
        .execute(&pool)
        .await
        .unwrap();
    let post = publish(&pool, &public, ana, text(closing, "Last call")).await.unwrap();
    let now = OffsetDateTime::now_utc();
    let mut conn = pool.acquire().await.unwrap();
    c::react(files(&public), &mut conn, rui, post.id, "🔥", true, now).await.unwrap();
    c::react(files(&public), &mut conn, eva, post.id, "👍", true, now + time::Duration::seconds(1)).await.unwrap();
    let seen =
        c::react(files(&public), &mut conn, ana, post.id, "👍", true, now + time::Duration::seconds(2)).await.unwrap();
    assert_eq!(serde_json::to_string(&seen.reaction_counts).unwrap(), r#"{"🔥":1,"👍":2}"#, "first given, first shown");

    sqlx::query("UPDATE community.topics SET archived_at = now() WHERE id = $1")
        .bind(closing)
        .execute(&pool)
        .await
        .unwrap();
    let reply = NewPost { reply_to: Some(post.id), body: Some("me too".into()), ..NewPost::default() };
    assert_eq!(refused(publish(&pool, &public, rui, reply).await), Refusal::TopicArchived);
    let general = topic(&pool, "general").await;
    let quote = NewPost { quote_of: Some(post.id), ..text(general, "look") };
    assert_eq!(refused(publish(&pool, &public, rui, quote).await), Refusal::TopicArchived);
    assert_eq!(refused(c::repost(files(&public), &mut conn, rui, post.id, now).await), Refusal::TopicArchived);
    assert_eq!(
        refused(c::react(files(&public), &mut conn, rui, post.id, "🎉", true, now).await),
        Refusal::TopicArchived
    );
    c::react(files(&public), &mut conn, rui, post.id, "🔥", false, now).await.unwrap();

    // A reply under a root that's gone, or across a block, is refused; a removed reply counts down once.
    let open = publish(&pool, &public, ana, text(general, "Root")).await.unwrap();
    let first = NewPost { reply_to: Some(open.id), body: Some("first".into()), ..NewPost::default() };
    let first = publish(&pool, &public, rui, first).await.unwrap();
    sqlx::query("UPDATE community.posts SET hidden_at = now() WHERE id = $1")
        .bind(first.id)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE community.posts SET reply_count = 0 WHERE id = $1").bind(open.id).execute(&pool).await.unwrap();
    c::delete(&mut conn, rui, first.id, now).await.unwrap();
    let count: i32 = sqlx::query_scalar("SELECT reply_count FROM community.posts WHERE id = $1")
        .bind(open.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0, "the removal already took it off");
    let second = NewPost { reply_to: Some(open.id), body: Some("second".into()), ..NewPost::default() };
    let second = publish(&pool, &public, rui, second).await.unwrap();
    block(&pool, ana, eva).await;
    let under = NewPost { reply_to: Some(second.id), body: Some("under".into()), ..NewPost::default() };
    assert_eq!(refused(publish(&pool, &public, eva, under).await), Refusal::NotFound, "the root's author blocked me");
}
