//! Conversations against a real database: Java's `ConversationIntegrationTests`, behaviour for behaviour. Skipped
//! without `TEST_DATABASE_URL`.

use messages::http::NewMessage;
use messages::views::Files;
use messages::{Error, conversations as c, invites, messages as m};
use platform::db::PgPool;
use platform::storage::PublicFiles;
use serde_json::Value;
use time::OffsetDateTime;
use uuid::Uuid;

fn files(public: &PublicFiles) -> Files<'_> {
    Files { public, objects: None }
}

fn refused<T: std::fmt::Debug>(r: Result<T, Error>) -> String {
    match r {
        Err(Error::Refused(r)) => r.problem().code,
        Err(Error::Named(n)) => n.code.to_owned(),
        other => panic!("not a refusal: {other:?}"),
    }
}

fn says(text: &str) -> NewMessage {
    NewMessage { body: Some(text.into()), ..NewMessage::default() }
}

struct World {
    pool: PgPool,
    public: PublicFiles,
}

impl World {
    async fn person(&self, handle: &str) -> Uuid {
        identity::test_person(&self.pool, handle, None).await
    }

    async fn friends(&self, a: Uuid, b: Uuid) {
        sqlx::query(
            "INSERT INTO social.friendships (user_a, user_b, since) VALUES (least($1, $2), greatest($1, $2), now())",
        )
        .bind(a)
        .bind(b)
        .execute(&self.pool)
        .await
        .unwrap();
    }

    async fn pushes(&self, to: Uuid, kind: &str) -> Vec<Value> {
        sqlx::query_scalar::<_, Value>(
            "SELECT payload FROM outbox.messages WHERE kind = 'realtime.push'
               AND payload->'audience'->'user'->>'user_id' = $1::text AND payload->>'type' = $2 ORDER BY id",
        )
        .bind(to)
        .bind(kind)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    async fn notices(&self, to: Uuid, kind: &str) -> Vec<Value> {
        sqlx::query_scalar::<_, Value>(
            "SELECT payload FROM outbox.messages WHERE kind = 'notify.requested'
               AND payload->'draft'->>'type' = $2 AND payload->'recipients' ? $1::text ORDER BY id",
        )
        .bind(to)
        .bind(kind)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }
}

async fn world() -> Option<World> {
    let pool = platform::testing::database().await?;
    Some(World { pool, public: PublicFiles::new("https://club.invalid") })
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

#[tokio::test]
async fn one_conversation_per_pair_and_strangers_only_through_a_shared_club() {
    let Some(w) = world().await else { return };
    let f = files(&w.public);
    let (ada, bob, cy) = (w.person("cada").await, w.person("cbob").await, w.person("ccy").await);
    let mut conn = w.pool.acquire().await.unwrap();
    assert_eq!(refused(c::start(&mut conn, f, ada, Some(vec![Some(bob)]), None, now()).await), "MESSAGE_NOT_ALLOWED");
    let why = messages::access::may_message_why(&mut conn, ada, bob).await.unwrap();
    assert_eq!((why.allowed, why.reason), (false, Some("FRIENDS_ONLY")));

    clubs::testing::club(&w.pool, cy, &[ada, bob]).await;
    let open = messages::http::MessagingSettings { from_club_members: true };
    messages::access::save_settings(&mut *conn, bob, open).await.unwrap();
    messages::access::save_settings(&mut *conn, ada, open).await.unwrap(); // both ways, so either may start it
    let first =
        c::start(&mut conn, f, ada, Some(vec![Some(bob), Some(bob), Some(ada), None]), None, now()).await.unwrap();
    let again = c::start(&mut conn, f, bob, Some(vec![Some(ada)]), None, now()).await.unwrap();
    assert_eq!(first.id, again.id, "one per pair, whoever starts");
    assert_eq!((first.kind, first.can_write), ("DIRECT", true));

    let sent = m::send(&mut conn, f, ada, first.id, says("hello"), now()).await.unwrap();
    assert_eq!(sent.body.as_deref(), Some("hello"));
    assert_eq!(w.pushes(bob, "message.created").await.len(), 1, "bob is told");
    assert_eq!(w.pushes(ada, "message.created").await.len(), 1, "and ada's own screens");
    assert_eq!(w.pushes(cy, "message.created").await.len(), 0);
    let notice = w.notices(bob, "NEW_DIRECT_MESSAGE").await;
    assert_eq!(notice.len(), 1);
    assert_eq!(notice[0]["draft"]["body"], "Open the conversation to read it.");
    assert_eq!(notice[0]["draft"]["link"], format!("/messages/{}", first.id));

    let theirs = c::get(&mut conn, f, bob, first.id, now()).await.unwrap();
    assert_eq!(theirs.unread, 1);
    m::read(&mut conn, bob, first.id, Some(sent.id + 1000), now()).await.unwrap();
    assert_eq!(c::get(&mut conn, f, bob, first.id, now()).await.unwrap().unread, 0);

    // Turning club members off: no more writing, history stays.
    let closed = messages::http::MessagingSettings { from_club_members: false };
    messages::access::save_settings(&mut *conn, bob, closed).await.unwrap();
    assert_eq!(refused(m::send(&mut conn, f, ada, first.id, says("again"), now()).await), "MESSAGE_NOT_ALLOWED");
    assert!(!c::get(&mut conn, f, ada, first.id, now()).await.unwrap().can_write);
    assert_eq!(m::page(&mut conn, f, ada, first.id, None, now()).await.unwrap().len(), 1);
    assert_eq!(refused(m::page(&mut conn, f, cy, first.id, None, now()).await), "CONVERSATION_NOT_FOUND");
}

#[tokio::test]
async fn groups_say_who_came_and_went_and_invitations_back_pause_after_two_declines() {
    let Some(w) = world().await else { return };
    let f = files(&w.public);
    let (ada, bob, cy, dan) =
        (w.person("gada").await, w.person("gbob").await, w.person("gcy").await, w.person("gdan").await);
    for o in [bob, cy, dan] {
        w.friends(ada, o).await;
    }
    let mut conn = w.pool.acquire().await.unwrap();
    let g = c::start(&mut conn, f, ada, Some(vec![Some(bob), Some(cy)]), Some(" Trip "), now()).await.unwrap();
    assert_eq!((g.kind, g.title.as_deref()), ("GROUP", Some("Trip")));
    c::add(&mut conn, f, ada, g.id, Some(dan), now()).await.unwrap();
    c::remove(&mut conn, f, bob, g.id, bob, now()).await.unwrap();
    c::remove(&mut conn, f, ada, g.id, cy, now()).await.unwrap();
    c::rename(&mut conn, f, ada, g.id, Some("Weekend trip"), now()).await.unwrap();
    let lines: Vec<String> = m::page(&mut conn, f, ada, g.id, None, now())
        .await
        .unwrap()
        .into_iter()
        .filter(|l| l.system)
        .filter_map(|l| l.body)
        .collect();
    let ada_name = c::name(&mut conn, ada).await.unwrap();
    assert!(lines.iter().any(|l| l.ends_with("can see messages from now on.") && l.starts_with(&ada_name)));
    assert!(lines.iter().any(|l| l.ends_with(" left")));
    assert!(lines.iter().any(|l| l.ends_with("named the conversation \u{201c}Weekend trip\u{201d}")));
    assert_eq!(refused(c::remove(&mut conn, f, dan, g.id, ada, now()).await), "NOT_GROUP_CREATOR");
    assert_eq!(w.notices(cy, "GROUP_REMOVED").await.len(), 1);

    // Cy comes back only by invitation; two declines pause the next one.
    for _ in 0..2 {
        c::add(&mut conn, f, ada, g.id, Some(cy), now()).await.unwrap();
        let mine = invites::mine(&mut conn, cy).await.unwrap();
        assert_eq!(mine.len(), 1);
        invites::decline(&mut conn, cy, mine[0].id, now()).await.unwrap();
        assert_eq!(refused(invites::decline(&mut conn, cy, mine[0].id, now()).await), "GROUP_INVITE_NOT_FOUND");
    }
    assert_eq!(refused(c::add(&mut conn, f, ada, g.id, Some(cy), now()).await), "GROUP_INVITE_PAUSED");
    let later = now() + time::Duration::days(31);
    c::add(&mut conn, f, ada, g.id, Some(cy), later).await.unwrap();
    let invite = invites::mine(&mut conn, cy).await.unwrap().remove(0);
    let back = invites::join(&mut conn, f, cy, invite.id, later).await.unwrap();
    assert_eq!(back.invited.len(), 0);
    let seen = m::page(&mut conn, f, cy, g.id, None, later + time::Duration::seconds(1)).await.unwrap();
    assert_eq!(seen.len(), 1, "only from when they came back");
    assert!(seen[0].body.as_deref().is_some_and(|b| b.ends_with("joined and can see messages from now on.")));
}

/// #1539: a rejoin counts as one of the group's twenty people: the twentieth comes back, the twenty-first can't.
#[tokio::test]
async fn the_twentieth_person_rejoins_by_invitation() {
    let Some(w) = world().await else { return };
    let f = files(&w.public);
    let ada = w.person("tw-ada").await;
    let mut others = Vec::new();
    for i in 0..19 {
        let o = w.person(&format!("tw-{i}")).await;
        w.friends(ada, o).await;
        others.push(o);
    }
    let newcomer = w.person("tw-new").await;
    w.friends(ada, newcomer).await;
    let mut conn = w.pool.acquire().await.unwrap();
    let g = c::start(&mut conn, f, ada, Some(others.iter().map(|o| Some(*o)).collect()), Some("Twenty"), now())
        .await
        .unwrap(); // 20 people
    let (last, before) = (others[18], others[17]);
    for o in [last, before] {
        c::remove(&mut conn, f, o, g.id, o, now()).await.unwrap(); // they leave: 18
        c::add(&mut conn, f, ada, g.id, Some(o), now()).await.unwrap(); // invited back
    }
    c::add(&mut conn, f, ada, g.id, Some(newcomer), now()).await.unwrap(); // straight in: 19
    let invite = |who| {
        let pool = w.pool.clone();
        async move { invites::mine(&mut pool.acquire().await.unwrap(), who).await.unwrap().remove(0).id }
    };
    let twentieth = invite(last).await;
    invites::join(&mut conn, f, last, twentieth, now()).await.unwrap(); // 20: the twentieth is back
    let twenty_first = invite(before).await;
    assert_eq!(refused(invites::join(&mut conn, f, before, twenty_first, now()).await), "GROUP_FULL");
}

#[tokio::test]
async fn messages_edit_delete_react_reply_and_retry_as_java_does() {
    let Some(w) = world().await else { return };
    let f = files(&w.public);
    let (ada, bob) = (w.person("mada").await, w.person("mbob").await);
    w.friends(ada, bob).await;
    let mut conn = w.pool.acquire().await.unwrap();
    let dm = c::start(&mut conn, f, ada, Some(vec![Some(bob)]), None, now()).await.unwrap();
    let nonce = Uuid::new_v4();
    let first =
        m::send(&mut conn, f, ada, dm.id, NewMessage { client_nonce: Some(nonce), ..says("hi") }, now()).await.unwrap();
    let retry = m::send(&mut conn, f, ada, dm.id, NewMessage { client_nonce: Some(nonce), ..says("other") }, now())
        .await
        .unwrap();
    assert_eq!((retry.id, retry.body.as_deref()), (first.id, Some("hi")), "a retry finds the first send");
    assert_eq!(w.pushes(bob, "message.created").await.len(), 1);

    assert_eq!(refused(m::edit(&mut conn, f, bob, first.id, Some("x"), now()).await), "NOT_YOUR_MESSAGE");
    assert_eq!(refused(m::edit(&mut conn, f, ada, first.id, Some(" "), now()).await), "MESSAGE_BODY_INVALID");
    let mention = format!("hey <@{}>", Uuid::new_v4());
    assert_eq!(refused(m::send(&mut conn, f, ada, dm.id, says(&mention), now()).await), "MENTION_NOT_IN_CONVERSATION");
    assert_eq!(
        refused(
            m::send(
                &mut conn,
                f,
                ada,
                dm.id,
                NewMessage { media_ids: Some((0..11).map(|_| Uuid::new_v4()).collect()), ..says("x") },
                now()
            )
            .await
        ),
        "TOO_MANY_ATTACHMENTS"
    );

    let reacted = m::react(&mut conn, f, bob, first.id, "👍", true, now()).await.unwrap();
    assert_eq!((reacted.reaction_counts.get("👍"), reacted.my_reactions.len()), (Some(&1), 1));
    assert_eq!(refused(m::react(&mut conn, f, bob, first.id, "not an emoji", true, now()).await), "REACTION_INVALID");
    let reply = m::send(&mut conn, f, bob, dm.id, NewMessage { reply_to_id: Some(first.id), ..says("yo") }, now())
        .await
        .unwrap();
    assert_eq!(reply.reply_to.as_ref().map(|q| q.body.as_deref()), Some(Some("hi")));
    m::delete(&mut conn, f, ada, first.id, now()).await.unwrap();
    assert_eq!(refused(m::delete(&mut conn, f, ada, first.id, now()).await), "NOT_YOUR_MESSAGE");
    let page = m::page(&mut conn, f, bob, dm.id, None, now()).await.unwrap();
    let gone = page.iter().find(|x| x.id == first.id).unwrap();
    assert!(gone.deleted && gone.body.is_none() && gone.media.is_empty());
    assert!(page.iter().find(|x| x.id == reply.id).unwrap().reply_to.as_ref().unwrap().deleted);
    assert_eq!(refused(m::react(&mut conn, f, bob, first.id, "👍", true, now()).await), "CANNOT_REACT");
}

/// #1378 (NT-10): reading past a message clears its notices, set-based; the bell is told.
#[tokio::test]
async fn reading_clears_the_notices_of_what_was_read() {
    let Some(w) = world().await else { return };
    let f = files(&w.public);
    let (ada, bob) = (w.person("rada").await, w.person("rbob").await);
    w.friends(ada, bob).await;
    let mut conn = w.pool.acquire().await.unwrap();
    let dm = c::start(&mut conn, f, ada, Some(vec![Some(bob)]), None, now()).await.unwrap();
    let sent = m::send(&mut conn, f, ada, dm.id, says("one"), now()).await.unwrap();
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO notification.notifications (id, recipient_id, type, title, body, link, data, dedup_key, in_app,
                                                 email_requested, created_at)
         VALUES ($1, $2, 'NEW_DIRECT_MESSAGE', 't', 'b', 'l', jsonb_build_object('conversationId', $3::text), $4, true, true, now())",
    )
    .bind(id)
    .bind(bob)
    .bind(dm.id)
    .bind(format!("NEW_DIRECT_MESSAGE:{}:0", dm.id))
    .execute(&w.pool)
    .await
    .unwrap();
    m::read(&mut conn, bob, dm.id, Some(sent.id), now() + time::Duration::seconds(1)).await.unwrap();
    let (read, email): (bool, bool) =
        sqlx::query_as("SELECT read_at IS NOT NULL, email_requested FROM notification.notifications WHERE id = $1")
            .bind(id)
            .fetch_one(&w.pool)
            .await
            .unwrap();
    assert!(read && !email, "read, and its email no longer goes out");
    assert_eq!(w.pushes(bob, "notifications.read").await.len(), 1);
}

/// #1405 (the review): leaving and coming back starts what you may read again. A quote of a message from your first
/// stay, or from while you were away, shows nothing, not even that it was deleted.
#[tokio::test]
async fn after_leaving_and_rejoining_a_reply_shows_nothing_from_before() {
    let Some(w) = world().await else { return };
    let f = files(&w.public);
    let (ada, bob, cat) = (w.person("lrada").await, w.person("lrbob").await, w.person("lrcat").await);
    for o in [bob, cat] {
        w.friends(ada, o).await;
    }
    let mut conn = w.pool.acquire().await.unwrap();
    let t = now();
    let at = |s: i64| t + time::Duration::seconds(s);
    let g = c::start(&mut conn, f, ada, Some(vec![Some(bob), Some(cat)]), Some("Rejoin"), t).await.unwrap();
    let seen_then = m::send(&mut conn, f, ada, g.id, says("Cat saw this one"), at(1)).await.unwrap();
    c::remove(&mut conn, f, cat, g.id, cat, at(2)).await.unwrap(); // Cat leaves
    let while_away = m::send(&mut conn, f, ada, g.id, says("Said while Cat was away"), at(3)).await.unwrap();
    m::delete(&mut conn, f, ada, while_away.id, at(4)).await.unwrap();
    c::add(&mut conn, f, ada, g.id, Some(cat), at(5)).await.unwrap(); // invited back
    let invite = invites::mine(&mut conn, cat).await.unwrap().remove(0).id;
    invites::join(&mut conn, f, cat, invite, at(6)).await.unwrap();
    let mut replies = Vec::new();
    for quoted in [seen_then.id, while_away.id] {
        let reply = NewMessage { reply_to_id: Some(quoted), ..says("About that") };
        replies.push(m::send(&mut conn, f, bob, g.id, reply, at(7)).await.unwrap().id);
    }

    let page = m::page(&mut conn, f, cat, g.id, None, at(8)).await.unwrap();
    for id in &replies {
        let quoted = page.iter().find(|x| x.id == *id).unwrap().reply_to.clone().unwrap();
        assert!(quoted.before_you_joined, "{quoted:?}");
        assert!(quoted.body.is_none() && quoted.author.is_none() && !quoted.deleted, "{quoted:?}");
    }
    let live = w.pushes(cat, "message.created").await;
    for id in &replies {
        let pushed = live.iter().find(|p| p["payload"]["id"] == *id).expect("pushed to Cat");
        assert_eq!(pushed["payload"]["replyTo"]["beforeYouJoined"], true);
        assert_eq!(pushed["payload"]["replyTo"]["deleted"], false);
        assert!(pushed["payload"]["replyTo"]["body"].is_null());
    }
    // Bob, there all along, sees the first one and that the second was deleted
    let page = m::page(&mut conn, f, bob, g.id, None, at(8)).await.unwrap();
    let quotes: Vec<_> =
        replies.iter().map(|id| page.iter().find(|x| x.id == *id).unwrap().reply_to.clone().unwrap()).collect();
    assert_eq!(quotes[0].body.as_deref(), Some("Cat saw this one"));
    assert!(quotes[1].deleted && !quotes[1].before_you_joined);
}

/// #1405: someone added later doesn't read an earlier message through a reply to it, on the page or live.
#[tokio::test]
async fn a_reply_doesn_t_show_what_came_before_you_joined() {
    let Some(w) = world().await else { return };
    let f = files(&w.public);
    let (ada, bob, cat) = (w.person("rada").await, w.person("rbob").await, w.person("rcat").await);
    let dan = w.person("rdan").await;
    for o in [bob, cat, dan] {
        w.friends(ada, o).await;
    }
    let mut conn = w.pool.acquire().await.unwrap();
    let t = now();
    // A group (three people at the start): a conversation of two takes nobody new (NOT_A_GROUP).
    let g = c::start(&mut conn, f, ada, Some(vec![Some(bob), Some(cat)]), Some("Surprise"), t).await.unwrap();
    let secret = m::send(&mut conn, f, ada, g.id, says("Dan's gift: a bike"), t).await.unwrap();
    c::add(&mut conn, f, ada, g.id, Some(dan), t + time::Duration::seconds(1)).await.unwrap();
    let reply = NewMessage { reply_to_id: Some(secret.id), ..says("Shh, he's here") };
    let reply = m::send(&mut conn, f, ada, g.id, reply, t + time::Duration::seconds(2)).await.unwrap();

    let later = t + time::Duration::seconds(3);
    let seen = m::page(&mut conn, f, dan, g.id, None, later).await.unwrap();
    let quoted = seen.iter().find(|x| x.id == reply.id).unwrap().reply_to.clone().unwrap();
    assert!(quoted.before_you_joined && quoted.body.is_none() && quoted.author.is_none());
    let seen = m::page(&mut conn, f, bob, g.id, None, later).await.unwrap();
    let quoted = seen.iter().find(|x| x.id == reply.id).unwrap().reply_to.clone().unwrap();
    assert!(
        !quoted.before_you_joined && quoted.body.as_deref() == Some("Dan's gift: a bike") && quoted.author.is_some()
    );

    let live = w.pushes(dan, "message.created").await;
    let pushed = live.iter().find(|p| p["payload"]["id"] == reply.id).expect("pushed to Dan");
    assert_eq!(pushed["payload"]["replyTo"]["beforeYouJoined"], true);
    assert!(pushed["payload"]["replyTo"]["body"].is_null() && pushed["payload"]["replyTo"]["author"].is_null());

    // Deleted since: still nothing of it, not even that it was deleted.
    m::delete(&mut conn, f, ada, secret.id, later).await.unwrap();
    let seen = m::page(&mut conn, f, dan, g.id, None, later).await.unwrap();
    let quoted = seen.iter().find(|x| x.id == reply.id).unwrap().reply_to.clone().unwrap();
    assert!(quoted.before_you_joined && !quoted.deleted);

    // Left and added again: what they read starts again then, so a reply to something said meanwhile hides it too.
    let meanwhile =
        m::send(&mut conn, f, ada, g.id, says("Dan's cake: chocolate"), t + time::Duration::seconds(4)).await.unwrap();
    c::remove(&mut conn, f, dan, g.id, dan, t + time::Duration::seconds(5)).await.unwrap();
    c::add(&mut conn, f, ada, g.id, Some(dan), t + time::Duration::seconds(6)).await.unwrap(); // invited back
    let invite = invites::mine(&mut conn, dan).await.unwrap().remove(0);
    invites::join(&mut conn, f, dan, invite.id, t + time::Duration::seconds(6)).await.unwrap();
    let again = NewMessage { reply_to_id: Some(meanwhile.id), ..says("Back to the cake") };
    let again = m::send(&mut conn, f, ada, g.id, again, t + time::Duration::seconds(7)).await.unwrap();
    let seen = m::page(&mut conn, f, dan, g.id, None, t + time::Duration::seconds(8)).await.unwrap();
    let quoted = seen.iter().find(|x| x.id == again.id).unwrap().reply_to.clone().unwrap();
    assert!(quoted.before_you_joined && quoted.body.is_none() && quoted.author.is_none());
}
