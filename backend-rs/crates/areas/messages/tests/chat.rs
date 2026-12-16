//! Club chat against a real database: Java's `ChatIntegrationTests`, behaviour for behaviour. Skipped without
//! `TEST_DATABASE_URL`.

use clubs::Actor;
use messages::Error;
use messages::chat::http::{ChatPage, SendRequest};
use messages::chat::{messages as m, reads};
use messages::views::Files;
use platform::db::PgPool;
use platform::storage::PublicFiles;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

struct World {
    pool: PgPool,
    public: PublicFiles,
    owner: Actor,
    member: Actor,
    stranger: Actor,
    club: Uuid,
    lounge: Uuid,
}

impl World {
    fn files(&self) -> Files<'_> {
        Files { public: &self.public, objects: None }
    }

    async fn pushes(&self, kind: &str) -> Vec<Value> {
        sqlx::query_scalar::<_, Value>(
            "SELECT payload FROM outbox.messages WHERE kind = 'realtime.push' AND payload->>'type' = $1
               AND payload->'audience'->>'topic' = $2 ORDER BY id",
        )
        .bind(kind)
        .bind(format!("/topic/channels/{}/messages", self.lounge))
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }
}

fn actor(user: Uuid) -> Actor {
    Actor { user, admin: false }
}

/// A club whose PUBLIC space has a Lounge: anyone signed in reads it, members write.
async fn world() -> Option<World> {
    let pool = platform::testing::database().await?;
    let owner = identity::test_person(&pool, "chato", None).await;
    let member = identity::test_person(&pool, "chatm", None).await;
    let stranger = identity::test_person(&pool, "chats", None).await;
    let club = clubs::testing::club(&pool, owner, &[member]).await;
    let space = clubs::testing::space(&pool, club, "PUBLIC", &[]).await;
    let lounge = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO space.channels (id, space_id, type, name, slug, created_at) VALUES ($1, $2, 'CHAT', 'Lounge', 'lounge', now())",
    )
    .bind(lounge)
    .bind(space)
    .execute(&pool)
    .await
    .unwrap();
    Some(World {
        pool,
        public: PublicFiles::new("https://club.invalid"),
        owner: actor(owner),
        member: actor(member),
        stranger: actor(stranger),
        club,
        lounge,
    })
}

fn code<T: std::fmt::Debug>(r: Result<T, Error>) -> String {
    match r {
        Err(Error::Chat(r)) => r.problem().code,
        Err(Error::Named(n)) => n.code.to_owned(),
        other => panic!("not a refusal: {other:?}"),
    }
}

fn says(text: &str) -> messages::chat::http::Send {
    SendRequest { body: Some(text.into()), client_nonce: Some(Uuid::new_v4()), ..SendRequest::default() }
        .validate()
        .unwrap()
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

#[tokio::test]
async fn members_write_anyone_reads_and_history_pages_back() {
    let Some(w) = world().await else { return };
    let mut c = w.pool.acquire().await.unwrap();
    for text in ["hi", "hello", "ready?"] {
        m::send(&mut c, w.files(), w.member, w.lounge, says(text), now()).await.unwrap();
    }
    assert_eq!(code(m::send(&mut c, w.files(), w.stranger, w.lounge, says("x"), now()).await), "CHANNEL_WRITE_DENIED");
    let first: ChatPage =
        m::history(&mut c, w.files(), w.stranger, w.lounge, None, None, Some(2), now()).await.unwrap();
    let bodies: Vec<_> = first.items.iter().filter_map(|i| i.body.clone()).collect();
    assert_eq!(bodies, ["hello", "ready?"]);
    let rest =
        m::history(&mut c, w.files(), w.stranger, w.lounge, first.next_before, None, Some(2), now()).await.unwrap();
    assert_eq!((rest.items.len(), rest.next_before), (1, None));
    assert_eq!(w.pushes("message.created").await.len(), 3);
    assert_eq!(code(m::send(&mut c, w.files(), w.member, w.lounge, says("  "), now()).await), "EMPTY_MESSAGE");
}

#[tokio::test]
async fn a_retry_finds_the_first_send_and_tells_nobody_again() {
    let Some(w) = world().await else { return };
    let mut c = w.pool.acquire().await.unwrap();
    let send = says("once");
    let nonce = send.client_nonce;
    let first = m::send(&mut c, w.files(), w.member, w.lounge, send, now()).await.unwrap();
    let again = SendRequest { body: Some("other".into()), client_nonce: Some(nonce), ..SendRequest::default() };
    let second = m::send(&mut c, w.files(), w.member, w.lounge, again.validate().unwrap(), now()).await.unwrap();
    assert_eq!((second.id, second.body.as_deref()), (first.id, Some("once")));
    assert_eq!(w.pushes("message.created").await.len(), 1);
}

#[tokio::test]
async fn edits_deletes_and_reactions_follow_javas_rules() {
    let Some(w) = world().await else { return };
    let mut c = w.pool.acquire().await.unwrap();
    let mine = m::send(&mut c, w.files(), w.member, w.lounge, says("first"), now()).await.unwrap();
    let theirs = m::send(&mut c, w.files(), w.owner, w.lounge, says("owner's"), now()).await.unwrap();
    assert_eq!(code(m::edit(&mut c, w.files(), w.member, theirs.id, "x", now()).await), "CANNOT_EDIT");
    let edited = m::edit(&mut c, w.files(), w.member, mine.id, " changed ", now()).await.unwrap();
    assert_eq!((edited.body.as_deref(), edited.edited_at.is_some()), (Some("changed"), true));
    assert_eq!(code(m::edit(&mut c, w.files(), w.member, mine.id, "\u{2003}", now()).await), "EMPTY_MESSAGE");
    assert_eq!(code(m::delete(&mut c, w.files(), w.member, theirs.id, now()).await), "CANNOT_DELETE");

    let one = m::react(&mut c, w.files(), w.member, mine.id, "🎉", true, now()).await.unwrap();
    assert_eq!((one.reaction_counts.get("🎉"), one.my_reactions.len()), (Some(&1), 1));
    m::react(&mut c, w.files(), w.owner, mine.id, "🎉", true, now()).await.unwrap();
    m::react(&mut c, w.files(), w.owner, mine.id, "🎉", true, now()).await.unwrap(); // idempotent
    // #1688: the channel hears the shared copy (as message.updated has it), never what differs by reader
    let pushed = w.pushes("message.reactions").await;
    let last = &pushed.last().unwrap()["payload"];
    assert_eq!(
        (&last["id"], &last["channelId"], &last["body"]),
        (&json!(mine.id), &json!(w.lounge), &json!("changed"))
    );
    assert!(last.get("reactionCounts").is_none() && last.get("myReactions").is_none(), "{last}");
    assert!(
        w.pushes("message.updated")
            .await
            .iter()
            .all(|p| { p["payload"].get("reactionCounts").is_none() && p["payload"].get("myReactions").is_none() })
    );
    let created = w.pushes("message.created").await;
    assert!(created.iter().all(|p| p["payload"].get("reactionCounts").is_none() && p["payload"]["body"].is_string()));
    // the refetch: my own reaction stays mine (68-3)
    let fetched = m::one(&mut c, w.files(), w.owner, mine.id, now()).await.unwrap();
    assert_eq!((fetched.reaction_counts.get("🎉"), fetched.my_reactions.clone()), (Some(&2), vec!["🎉".to_owned()]));
    // Someone the viewer blocked isn't counted in the viewer's answer; everyone else still sees both.
    sqlx::query("INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now())")
        .bind(w.member.user)
        .bind(w.owner.user)
        .execute(&w.pool)
        .await
        .unwrap();
    let page = m::history(&mut c, w.files(), w.member, w.lounge, None, None, None, now()).await.unwrap();
    let seen = page.items.iter().find(|i| i.id == mine.id).unwrap();
    assert_eq!(seen.reaction_counts.get("🎉"), Some(&1), "the blocked owner's reaction isn't counted");
    // #1688: the refetch counts as history does, across the block both ways
    let as_member = m::one(&mut c, w.files(), w.member, mine.id, now()).await.unwrap();
    assert_eq!(as_member.reaction_counts.get("🎉"), Some(&1), "the blocker doesn't count the blocked owner's");
    let as_owner = m::one(&mut c, w.files(), w.owner, mine.id, now()).await.unwrap();
    assert_eq!(as_owner.reaction_counts.get("🎉"), Some(&1), "nor the blocked owner the blocker's");
    assert_eq!(code(m::one(&mut c, w.files(), w.owner, i64::MAX, now()).await), "MESSAGE_NOT_FOUND");
    assert_eq!(
        code(m::react(&mut c, w.files(), w.member, mine.id, "not an emoji", true, now()).await),
        "REACTION_INVALID"
    );
    assert_eq!(
        code(m::react(&mut c, w.files(), w.member, mine.id, ":no_such_emoji:", true, now()).await),
        "REACTION_INVALID"
    );

    // The owner moderates; a deleted message keeps its place, without text or files.
    let gone = m::delete(&mut c, w.files(), w.owner, mine.id, now()).await.unwrap();
    assert!(gone.deleted && gone.body.is_none() && gone.media.is_empty());
    assert_eq!(code(m::react(&mut c, w.files(), w.owner, mine.id, "🎉", true, now()).await), "CANNOT_REACT");
}

#[tokio::test]
async fn earlier_eras_are_read_only() {
    let Some(w) = world().await else { return };
    let mut c = w.pool.acquire().await.unwrap();
    let old = m::send(&mut c, w.files(), w.member, w.lounge, says("before"), now()).await.unwrap();
    sqlx::query("UPDATE club.clubs SET current_era = current_era + 1 WHERE id = $1")
        .bind(w.club)
        .execute(&w.pool)
        .await
        .unwrap();
    assert_eq!(code(m::edit(&mut c, w.files(), w.member, old.id, "x", now()).await), "HISTORY_READ_ONLY");
    assert_eq!(code(m::react(&mut c, w.files(), w.member, old.id, "🎉", true, now()).await), "HISTORY_READ_ONLY");
    let era1 = m::history(&mut c, w.files(), w.member, w.lounge, None, Some(old.era), None, now()).await.unwrap();
    assert_eq!(era1.items.len(), 1);
}

#[tokio::test]
async fn unread_counts_this_era_from_others_and_reading_moves_forward_only() {
    let Some(w) = world().await else { return };
    let mut c = w.pool.acquire().await.unwrap();
    let a = m::send(&mut c, w.files(), w.owner, w.lounge, says("one"), now()).await.unwrap();
    m::send(&mut c, w.files(), w.owner, w.lounge, says("two"), now()).await.unwrap();
    m::send(&mut c, w.files(), w.member, w.lounge, says("mine"), now()).await.unwrap();
    let before = reads::unread(&mut c, w.member, w.club).await.unwrap();
    assert_eq!((before.len(), before[0].unread, before[0].last_read_message_id), (1, 2, None));
    reads::mark(&mut c, w.member, w.lounge, Some(a.id)).await.unwrap();
    assert_eq!(reads::unread(&mut c, w.member, w.club).await.unwrap()[0].unread, 1);
    reads::mark(&mut c, w.member, w.lounge, Some(1)).await.unwrap(); // never backwards
    assert_eq!(reads::unread(&mut c, w.member, w.club).await.unwrap()[0].last_read_message_id, Some(a.id));
    reads::mark(&mut c, w.member, w.lounge, None).await.unwrap();
    assert_eq!(reads::unread(&mut c, w.member, w.club).await.unwrap()[0].unread, 0);
}

/// #1825: a system line ("finished Robot arm") in the club's main chat, as Java's `ChatService.announce` wrote it:
/// once per nonce name, which names the nonce as Java's `UUID.nameUUIDFromBytes` does; nothing for a club with no chat.
#[tokio::test]
async fn an_announcement_is_said_once_with_java_s_nonce() {
    let Some(w) = world().await else { return };
    let name = "goal-finished:00000000-0000-0000-0000-000000000001:00000000-0000-0000-0000-000000000002";
    let line = m::Announcement {
        club: w.club,
        about: w.member.user,
        kind: "GOAL_FINISHED",
        body: "finished Robot arm".into(),
        nonce_name: name.into(),
    };
    let mut c = w.pool.acquire().await.unwrap();
    m::announce(&mut c, w.files(), &line, now()).await.unwrap();
    m::announce(&mut c, w.files(), &line, now()).await.unwrap(); // a redelivery
    let said: Vec<(Uuid, String, Option<String>, Uuid)> = sqlx::query_as(
        "SELECT channel_id, body, system_kind, client_nonce FROM chat.messages WHERE club_id = $1 AND author_id = $2",
    )
    .bind(w.club)
    .bind(w.member.user)
    .fetch_all(&w.pool)
    .await
    .unwrap();
    let java = Uuid::parse_str("2a494462-abd4-3602-a90b-0a9ba6c0095c").unwrap(); // UUID.nameUUIDFromBytes(name)
    assert_eq!(said, [(w.lounge, "finished Robot arm".to_owned(), Some("GOAL_FINISHED".to_owned()), java)]);
    assert_eq!(w.pushes("message.created").await.len(), 1);

    let quiet = clubs::testing::club(&w.pool, w.owner.user, &[]).await;
    m::announce(&mut c, w.files(), &m::Announcement { club: quiet, ..line }, now()).await.unwrap();
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM chat.messages WHERE club_id = $1")
        .bind(quiet)
        .fetch_one(&w.pool)
        .await
        .unwrap();
    assert_eq!(none, 0, "no chat room, no line");
}
