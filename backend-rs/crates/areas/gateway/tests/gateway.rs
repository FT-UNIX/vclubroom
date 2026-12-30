//! `/ws` end to end, in process: Java's `RealtimeIntegrationTests`, case for case, plus the plan's own (#598 F5).
//! Skipped without `TEST_DATABASE_URL`.

use std::collections::HashSet;
use std::future::Future;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::middleware::from_fn_with_state;
use futures_util::{SinkExt, StreamExt};
use gateway::server::{Config, Gateway, Sessions};
use gateway::stomp::{self, Frame};
use gateway::wire;
use platform::db::PgPool;
use platform::http::edge::{self, Edge, ProxySecret};
use platform::rate_limit::RateLimiter;
use platform::realtime::Push;
use serde_json::{Value, json};
use time::OffsetDateTime;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use uuid::Uuid;

const SECRET: &str = "a-test-proxy-secret";
const ORIGIN: &str = "https://club.invalid";

/// The sessions whoami would name: every handle holds until the test ends it.
#[derive(Default)]
struct FakeSessions {
    gone: Mutex<HashSet<String>>,
}

impl Sessions for FakeSessions {
    fn knows(&self, handle: &str) -> bool {
        handle.starts_with("rs:")
    }

    fn alive<'a>(
        &'a self,
        handles: &'a [String],
    ) -> Pin<Box<dyn Future<Output = Result<Vec<bool>, String>> + Send + 'a>> {
        Box::pin(async move {
            let gone = self.gone.lock().unwrap();
            Ok(handles.iter().map(|h| !gone.contains(h)).collect())
        })
    }
}

struct World {
    pool: PgPool,
    gateway: Gateway,
    sessions: Arc<FakeSessions>,
    addr: SocketAddr,
    founder: Uuid,
    stranger: Uuid,
    club: Uuid,
    /// A forum channel in a PUBLIC space: anyone signed in reads it.
    open_forum: Uuid,
    /// A forum channel in a members-only space.
    minutes: Uuid,
    /// A chat channel in the PUBLIC space.
    lounge: Uuid,
    open_space: Uuid,
}

async fn channel(pool: &PgPool, space: Uuid, kind: &str) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO space.channels (id, space_id, type, name, slug, created_at) VALUES ($1, $2, $3, 'C', $4, now())",
    )
    .bind(id)
    .bind(space)
    .bind(kind)
    .bind(format!("c{}", id.simple()))
    .execute(pool)
    .await
    .unwrap();
    id
}

async fn world() -> Option<World> {
    let pool = platform::testing::database().await?;
    let founder = identity::test_person(&pool, "wsfounder", None).await;
    let stranger = identity::test_person(&pool, "wsstranger", None).await;
    let club = clubs::testing::club(&pool, founder, &[]).await;
    let open_space = clubs::testing::space(&pool, club, "PUBLIC", &[]).await;
    let members_space = clubs::testing::space(&pool, club, "CLUB_MEMBERS", &[]).await;
    let open_forum = channel(&pool, open_space, "FORUM").await;
    let lounge = channel(&pool, open_space, "CHAT").await;
    let minutes = channel(&pool, members_space, "FORUM").await;
    let sessions = Arc::new(FakeSessions::default());
    let config = Config {
        public_url: ORIGIN.into(),
        recheck: Duration::ZERO,
        instance: "test".into(),
        session_check: Duration::ZERO,
    };
    let gateway = Gateway::new(pool.clone(), config, sessions.clone());
    let edge = Edge { secret: ProxySecret::new(SECRET).unwrap(), limiter: RateLimiter::off() };
    let app = gateway.routes::<()>().layer(from_fn_with_state(edge, edge::layer));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await.unwrap();
    });
    Some(World { pool, gateway, sessions, addr, founder, stranger, club, open_forum, minutes, lounge, open_space })
}

/// Who the handshake comes from, as nginx's whoami headers say.
#[derive(Clone, Copy)]
enum As {
    Nobody,
    Session(Uuid),
    /// An administrator's session, as whoami says it at the handshake.
    Admin(Uuid),
    TemporaryPassword(Uuid),
}

fn handle_of(user: Uuid) -> String {
    format!("rs:{}{}", user.simple(), user.simple())
}

type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// One open socket: what a browser tab holds.
struct Tab {
    ws: Socket,
    receipts: u32,
}

/// What came next on a socket.
#[derive(Debug)]
enum Next {
    Frame(Frame),
    Quiet,
    Closed,
}

impl World {
    async fn open(&self, who: As, origin: Option<&str>) -> Result<Tab, u16> {
        let mut request = format!("ws://{}/ws", self.addr).into_client_request().unwrap();
        let h = request.headers_mut();
        h.insert("x-vc-proxy-secret", SECRET.parse().unwrap());
        if let Some(origin) = origin {
            h.insert("origin", origin.parse().unwrap());
        }
        match who {
            As::Nobody => {
                h.insert("x-vc-auth", "anonymous".parse().unwrap());
            }
            As::Session(user) | As::Admin(user) => {
                let admin = matches!(who, As::Admin(_)).to_string();
                h.insert("x-vc-auth", "session".parse().unwrap());
                h.insert("x-vc-user-id", user.to_string().parse().unwrap());
                h.insert("x-vc-admin", admin.parse().unwrap());
                h.insert("x-vc-admin-held-back", "false".parse().unwrap());
                h.insert("x-vc-session-id", handle_of(user).parse().unwrap());
            }
            As::TemporaryPassword(user) => {
                h.insert("x-vc-auth", "password-change-required".parse().unwrap());
                h.insert("x-vc-user-id", user.to_string().parse().unwrap());
                h.insert("x-vc-session-id", handle_of(user).parse().unwrap());
            }
        }
        match tokio_tungstenite::connect_async(request).await {
            Ok((ws, _)) => Ok(Tab { ws, receipts: 0 }),
            Err(tokio_tungstenite::tungstenite::Error::Http(response)) => Err(response.status().as_u16()),
            Err(e) => panic!("the handshake: {e}"),
        }
    }

    /// A tab whose TCP receive window is tiny: a server writing to it while it doesn't read fills up fast.
    async fn connect_with_small_window(&self, user: Uuid) -> Tab {
        let mut request = format!("ws://{}/ws", self.addr).into_client_request().unwrap();
        let h = request.headers_mut();
        h.insert("x-vc-proxy-secret", SECRET.parse().unwrap());
        h.insert("origin", ORIGIN.parse().unwrap());
        h.insert("x-vc-auth", "session".parse().unwrap());
        h.insert("x-vc-user-id", user.to_string().parse().unwrap());
        h.insert("x-vc-admin", "false".parse().unwrap());
        h.insert("x-vc-admin-held-back", "false".parse().unwrap());
        h.insert("x-vc-session-id", handle_of(user).parse().unwrap());
        let tcp = tokio::net::TcpSocket::new_v4().unwrap();
        tcp.set_recv_buffer_size(4096).unwrap();
        let stream = tcp.connect(self.addr).await.unwrap();
        let (ws, _) =
            tokio_tungstenite::client_async(request, tokio_tungstenite::MaybeTlsStream::Plain(stream)).await.unwrap();
        let mut tab = Tab { ws, receipts: 0 };
        tab.send(Frame::new("CONNECT").header("accept-version", "1.2").header("heart-beat", "0,0")).await;
        assert!(matches!(tab.next().await, Next::Frame(f) if f.command == "CONNECTED"));
        tab
    }

    /// A tab that has said CONNECT and read CONNECTED.
    async fn connect(&self, user: Uuid) -> Tab {
        let mut tab = self.open(As::Session(user), Some(ORIGIN)).await.expect("the handshake");
        tab.send(Frame::new("CONNECT").header("accept-version", "1.2").header("heart-beat", "0,0")).await;
        match tab.next().await {
            Next::Frame(f) if f.command == "CONNECTED" => tab,
            other => panic!("CONNECTED, not {other:?}"),
        }
    }

    async fn deliver(&self, push: &Push, id: Option<Uuid>) {
        // Java's pushes carry no id: without one, the envelope has none either
        let wire = push.wire(id, OffsetDateTime::now_utc());
        let bytes = serde_json::to_vec(&wire).unwrap();
        self.gateway.deliver(wire::parse(&bytes).expect("a push on the wire")).await;
    }
}

impl Tab {
    async fn send(&mut self, frame: Frame) {
        self.ws.send(Message::text(String::from_utf8(frame.encode()).unwrap())).await.unwrap();
    }

    /// The next frame within a second, skipping heart-beats.
    async fn next(&mut self) -> Next {
        self.next_within(Duration::from_secs(1)).await
    }

    async fn next_within(&mut self, wait: Duration) -> Next {
        loop {
            let message = match tokio::time::timeout(wait, self.ws.next()).await {
                Err(_) => return Next::Quiet,
                Ok(None | Some(Err(_) | Ok(Message::Close(_)))) => return Next::Closed,
                Ok(Some(Ok(m))) => m,
            };
            let data = match message {
                Message::Text(t) => t.as_bytes().to_vec(),
                Message::Binary(b) => b.to_vec(),
                _ => continue,
            };
            if let Some(frame) = stomp::decode(&data).expect("a STOMP frame").into_iter().next() {
                return Next::Frame(frame);
            }
        }
    }

    /// SUBSCRIBE with a receipt; true when the RECEIPT came (an ERROR or silence is false).
    async fn subscribe(&mut self, destination: &str) -> bool {
        self.receipts += 1;
        let receipt = format!("r{}", self.receipts);
        self.send(
            Frame::new("SUBSCRIBE")
                .header("id", &format!("s{}", self.receipts))
                .header("destination", destination)
                .header("receipt", &receipt),
        )
        .await;
        matches!(self.next().await, Next::Frame(f) if f.command == "RECEIPT" && f.get("receipt-id") == Some(&receipt))
    }

    /// The next MESSAGE's envelope, or None when nothing came.
    async fn message(&mut self) -> Option<Value> {
        match self.next().await {
            Next::Frame(f) if f.command == "MESSAGE" => Some(serde_json::from_slice(&f.body).unwrap()),
            Next::Frame(f) => panic!("a MESSAGE, not {f:?}"),
            Next::Quiet | Next::Closed => None,
        }
    }

    async fn error(&mut self) -> Option<Frame> {
        match self.next().await {
            Next::Frame(f) if f.command == "ERROR" => Some(f),
            _ => None,
        }
    }
}

fn posts_of(channel: Uuid) -> String {
    format!("/topic/channels/{channel}/posts")
}

async fn join(w: &World, user: Uuid) {
    sqlx::query(
        "INSERT INTO membership.memberships (id, club_id, user_id, status, joined_at) VALUES ($1, $2, $3, 'ACTIVE', now())",
    )
    .bind(Uuid::now_v7())
    .bind(w.club)
    .bind(user)
    .execute(&w.pool)
    .await
    .unwrap();
}

async fn remove(w: &World, user: Uuid) {
    sqlx::query("UPDATE membership.memberships SET status = 'REMOVED' WHERE club_id = $1 AND user_id = $2")
        .bind(w.club)
        .bind(user)
        .execute(&w.pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn the_handshake_needs_a_session_and_an_allowed_origin() {
    let Some(w) = world().await else { return };
    assert_eq!(w.open(As::Nobody, Some(ORIGIN)).await.err(), Some(401));
    assert_eq!(w.open(As::Session(w.founder), Some("https://evil.example")).await.err(), Some(403), "CSWSH");
    assert!(w.open(As::Session(w.founder), None).await.is_ok(), "Spring lets a handshake without an Origin pass");
}

/// #1881: the 101 names the best STOMP subprotocol the client offers (a browser drops the socket otherwise), and none
/// when it offers none, as Spring.
#[tokio::test]
async fn the_handshake_answers_the_stomp_subprotocol_offered() {
    let Some(w) = world().await else { return };
    for (offered, answered) in [
        (Some("v10.stomp, v11.stomp, v12.stomp"), Some("v12.stomp")),
        (Some("v11.stomp"), Some("v11.stomp")),
        (None, None),
    ] {
        let mut request = format!("ws://{}/ws", w.addr).into_client_request().unwrap();
        let h = request.headers_mut();
        h.insert("x-vc-proxy-secret", SECRET.parse().unwrap());
        h.insert("origin", ORIGIN.parse().unwrap());
        h.insert("x-vc-auth", "session".parse().unwrap());
        h.insert("x-vc-user-id", w.founder.to_string().parse().unwrap());
        h.insert("x-vc-admin", "false".parse().unwrap());
        h.insert("x-vc-admin-held-back", "false".parse().unwrap());
        h.insert("x-vc-session-id", handle_of(w.founder).parse().unwrap());
        if let Some(offered) = offered {
            h.insert("sec-websocket-protocol", offered.parse().unwrap());
        }
        let (_, response) = tokio_tungstenite::connect_async(request).await.expect("the handshake");
        let got = response.headers().get("sec-websocket-protocol").and_then(|v| v.to_str().ok());
        assert_eq!(got, answered, "offered {offered:?}");
    }
}

/// A deliberate difference from Java (#598 F5): a temporary password, set by an administrator and known to others,
/// opens no socket until it's changed.
#[tokio::test]
async fn a_temporary_password_opens_no_socket() {
    let Some(w) = world().await else { return };
    assert_eq!(w.open(As::TemporaryPassword(w.founder), Some(ORIGIN)).await.err(), Some(403));
}

#[tokio::test]
async fn connected_says_the_version_the_servers_heart_beats_and_the_user() {
    let Some(w) = world().await else { return };
    let mut tab = w.open(As::Session(w.founder), Some(ORIGIN)).await.unwrap();
    tab.send(Frame::new("CONNECT").header("accept-version", "1.1,1.2").header("heart-beat", "0,0")).await;
    let Next::Frame(connected) = tab.next().await else { panic!("CONNECTED") };
    assert_eq!(connected.command, "CONNECTED");
    assert_eq!(connected.get("version"), Some("1.2"));
    assert_eq!(connected.get("heart-beat"), Some("10000,10000"));
    assert_eq!(connected.get("user-name"), Some(w.founder.to_string().as_str()));
}

#[tokio::test]
async fn a_reader_gets_pushes_on_a_topic_they_may_read() {
    let Some(w) = world().await else { return };
    let topic = posts_of(w.open_forum);
    let mut tab = w.connect(w.stranger).await; // a PUBLIC space: readable
    assert!(tab.subscribe(&topic).await);
    w.deliver(&Push::to_topic(&topic, "post.created", json!({"postId": "p"})), None).await;
    let message = tab.message().await.expect("the push");
    assert_eq!(message["type"], "post.created");
    assert_eq!(message["payload"], json!({"postId": "p"}));
    assert!(message.get("sentAt").is_some());
}

#[tokio::test]
async fn unknown_and_unreadable_destinations_are_refused_and_so_is_send() {
    let Some(w) = world().await else { return };
    let mut unknown = w.connect(w.stranger).await;
    assert!(!unknown.subscribe("/topic/everything").await);

    let mut members_only = w.connect(w.stranger).await;
    members_only
        .send(
            Frame::new("SUBSCRIBE")
                .header("id", "s")
                .header("destination", &posts_of(w.minutes))
                .header("receipt", "r"),
        )
        .await;
    let error = members_only.error().await.expect("an ERROR, and no RECEIPT");
    assert_eq!(error.get("message"), Some("Forbidden"));
    assert!(matches!(members_only.next().await, Next::Closed));

    let mut wrong_kind = w.connect(w.founder).await;
    assert!(!wrong_kind.subscribe(&posts_of(w.lounge)).await, "a chat channel has no posts topic");

    let mut sender = w.connect(w.stranger).await;
    sender.send(Frame::new("SEND").header("destination", "/app/anything")).await;
    assert!(sender.error().await.is_some(), "push-only (R-03)");
}

/// RT-3: someone who never joined can't hear a members-only channel.
#[tokio::test]
async fn a_non_member_never_hears_a_members_only_channel() {
    let Some(w) = world().await else { return };
    let mut tab = w.connect(w.stranger).await;
    assert!(!tab.subscribe(&posts_of(w.minutes)).await);
    let mut member = w.connect(w.founder).await;
    assert!(member.subscribe(&posts_of(w.minutes)).await);
}

#[tokio::test]
async fn someone_removed_from_the_club_stops_receiving_its_members_only_pushes() {
    let Some(w) = world().await else { return };
    join(&w, w.stranger).await;
    let topic = posts_of(w.minutes);
    let mut tab = w.connect(w.stranger).await;
    assert!(tab.subscribe(&topic).await);

    remove(&w, w.stranger).await;
    w.deliver(&Push::to_topic(&topic, "post.created", json!({"postId": "after-removal"})), None).await;

    assert_eq!(tab.message().await, None, "a push after being removed from the club");
}

#[tokio::test]
async fn a_space_made_members_only_stops_pushing_to_non_members() {
    let Some(w) = world().await else { return };
    let topic = posts_of(w.open_forum);
    let mut tab = w.connect(w.stranger).await;
    assert!(tab.subscribe(&topic).await);

    sqlx::query("UPDATE space.spaces SET read_level = 'CLUB_MEMBERS' WHERE id = $1")
        .bind(w.open_space)
        .execute(&w.pool)
        .await
        .unwrap();
    w.deliver(&Push::to_topic(&topic, "post.created", json!({"postId": "after-rule-change"})), None).await;

    assert_eq!(tab.message().await, None, "a push after the space became members-only");
}

/// #1522: someone removed since opening the channel no longer gets its subscribers' pushes (who's typing).
#[tokio::test]
async fn a_subscribers_push_skips_who_can_no_longer_read_the_topic() {
    let Some(w) = world().await else { return };
    join(&w, w.stranger).await;
    let topic = posts_of(w.minutes);
    let mut tab = w.connect(w.stranger).await;
    assert!(tab.subscribe("/user/queue/chat").await);
    assert!(tab.subscribe(&topic).await);

    remove(&w, w.stranger).await;
    w.deliver(
        &Push::to_subscribers_of(&topic, HashSet::<Uuid>::new(), "/queue/chat", "chat.typing", json!({"x": 1})),
        None,
    )
    .await;

    assert_eq!(tab.message().await, None, "who's typing, after being removed from the club");
}

/// #1334: only who has the topic open gets it, on their own queue, and never the excepted.
#[tokio::test]
async fn a_subscribers_push_reaches_open_screens_except_the_excepted() {
    let Some(w) = world().await else { return };
    let topic = posts_of(w.open_forum);
    let mut mine = w.connect(w.founder).await;
    let mut theirs = w.connect(w.stranger).await;
    let mut elsewhere = w.connect(w.founder).await; // the founder's other tab, without the topic open
    for tab in [&mut mine, &mut theirs] {
        assert!(tab.subscribe("/user/queue/chat").await);
        assert!(tab.subscribe(&topic).await);
    }
    assert!(elsewhere.subscribe("/user/queue/chat").await);

    let except = HashSet::from([w.stranger]);
    w.deliver(&Push::to_subscribers_of(&topic, except, "/queue/chat", "chat.typing", json!({"x": 1})), None).await;

    assert_eq!(mine.message().await.expect("the push")["type"], "chat.typing");
    assert_eq!(theirs.message().await, None, "the excepted");
    assert_eq!(
        elsewhere.message().await.expect("Java sends to each of the person's sockets on the queue")["type"],
        "chat.typing"
    );
}

#[tokio::test]
async fn a_push_from_the_channel_arrives() {
    let Some(w) = world().await else { return };
    let Some(mut redis) = platform::testing::redis().await else { return };
    let topic = posts_of(w.open_forum);
    let mut tab = w.connect(w.founder).await;
    assert!(tab.subscribe(&topic).await);
    let channel = format!("vclubroom:rt:test:{}", Uuid::now_v7().simple());
    let url = std::env::var("TEST_REDIS_URL").unwrap();
    tokio::spawn(w.gateway.clone().listen(&url, channel.clone(), std::future::pending()).unwrap());
    tokio::time::sleep(Duration::from_millis(300)).await; // subscribed to the channel

    let message = format!(
        r#"{{"kind":"TOPIC","destination":"{topic}","envelope":{{"type":"post.created","payload":{{"postId":"x"}},"sentAt":"2026-10-19T10:00:00Z"}}}}"#
    );
    let _: () = redis::cmd("PUBLISH").arg(&channel).arg(message).query_async(&mut redis).await.unwrap();

    assert_eq!(tab.message().await.expect("Java's push")["type"], "post.created");
}

#[tokio::test]
async fn a_session_gone_closes_its_sockets_at_the_next_push() {
    let Some(w) = world().await else { return };
    let mut tab = w.connect(w.founder).await;
    assert!(tab.subscribe("/user/queue/notifications").await);

    w.sessions.gone.lock().unwrap().insert(handle_of(w.founder));
    w.deliver(&Push::to_user(w.founder, "/queue/notifications", "notification.created", json!({"n": 1})), None).await;

    assert!(matches!(tab.next().await, Next::Closed), "no push, and the socket closes");
}

/// A sign-out notice (`identity.signed_out`, republished) asks that person's sockets at once, with no push needed.
#[tokio::test]
async fn revoked_sessions_close_on_the_sign_out_notice() {
    let Some(w) = world().await else { return };
    let mut tab = w.connect(w.founder).await;
    let mut other = w.connect(w.stranger).await;

    w.sessions.gone.lock().unwrap().insert(handle_of(w.founder));
    w.gateway.signed_out(w.founder).await;

    assert!(matches!(tab.next().await, Next::Closed));
    assert!(matches!(other.next_within(Duration::from_millis(300)).await, Next::Quiet), "someone else's stays open");
}

#[tokio::test]
async fn a_receipt_means_the_pushes_right_after_it_arrive() {
    let Some(w) = world().await else { return };
    let topic = posts_of(w.open_forum);
    let mut tab = w.connect(w.stranger).await;
    assert!(tab.subscribe(&topic).await, "RECEIPT for a topic");
    w.deliver(&Push::to_topic(&topic, "post.created", json!({"postId": "right-after"})), None).await;
    assert_eq!(tab.message().await.expect("the push")["type"], "post.created");

    let mut mine = w.connect(w.founder).await;
    assert!(mine.subscribe("/user/queue/notifications").await, "RECEIPT for my own queue");
    w.deliver(&Push::to_user(w.founder, "/queue/notifications", "notification.created", json!({"n": 1})), None).await;
    assert_eq!(mine.message().await.expect("the push")["type"], "notification.created");
}

#[tokio::test]
async fn my_own_queue_reaches_only_me() {
    let Some(w) = world().await else { return };
    let mut mine = w.connect(w.founder).await;
    let mut theirs = w.connect(w.stranger).await;
    assert!(mine.subscribe("/user/queue/notifications").await);
    assert!(theirs.subscribe("/user/queue/notifications").await);
    w.deliver(&Push::to_user(w.founder, "/queue/notifications", "notification.created", json!({"n": 1})), None).await;
    assert!(mine.message().await.is_some());
    assert_eq!(theirs.message().await, None);
}

/// RT-5: an outbox retry publishes the same envelope id again; nobody gets it twice.
#[tokio::test]
async fn a_repeated_envelope_is_delivered_once() {
    let Some(w) = world().await else { return };
    let mut mine = w.connect(w.founder).await;
    assert!(mine.subscribe("/user/queue/notifications").await);
    let push = Push::to_user(w.founder, "/queue/notifications", "notification.created", json!({"n": 1}));
    let id = Uuid::now_v7();
    w.deliver(&push, Some(id)).await;
    w.deliver(&push, Some(id)).await;
    assert!(mine.message().await.is_some());
    assert_eq!(mine.message().await, None, "the retry");
}

/// A SUBSCRIBE of exactly `units` UTF-16 units, padded with `pad` (Java's measure: units, not bytes).
fn subscribe_of(units: usize, pad: char) -> String {
    let head = "SUBSCRIBE\nid:p\ndestination:/user/queue/notifications\nreceipt:r\nx:";
    let fixed = head.encode_utf16().count() + "\n\n\0".len();
    let n = (units - fixed) / pad.len_utf16();
    let frame = format!("{head}{}\n\n\0", pad.to_string().repeat(n));
    assert_eq!(frame.encode_utf16().count(), units, "pad fits");
    frame
}

/// Java reads 16,640 UTF-16 units at most, whatever their bytes; one more closes the socket with Tomcat's 1009
/// (`RealtimeIntegrationTests` pins Java's side), and so does a message past the transport's own limit.
#[tokio::test]
async fn a_message_past_16640_units_closes_the_socket_with_1009() {
    let Some(w) = world().await else { return };
    for pad in ['a', '\u{20ac}'] {
        let mut tab = w.connect(w.founder).await;
        tab.ws.send(Message::text(subscribe_of(gateway::server::MAX_MESSAGE, pad))).await.unwrap();
        assert!(matches!(tab.next().await, Next::Frame(f) if f.command == "RECEIPT"), "16,640 of {pad:?} are read");
    }
    for long in [subscribe_of(gateway::server::MAX_MESSAGE + 1, 'a'), "a".repeat(70_000)] {
        let mut tab = w.connect(w.founder).await;
        tab.ws.send(Message::text(long)).await.unwrap();
        closed_too_big(&mut tab).await;
    }
}

async fn closed_too_big(tab: &mut Tab) {
    loop {
        match tokio::time::timeout(Duration::from_secs(1), tab.ws.next()).await.expect("an answer") {
            Some(Ok(Message::Close(Some(frame)))) => {
                assert_eq!(u16::from(frame.code), 1009);
                break;
            }
            Some(Ok(Message::Text(beat))) if beat.as_str() == "\n" => {}
            other => panic!("a 1009 close, not {other:?}"),
        }
    }
}

/// Review must-fix 1: a push asks each person once, all at the same time, and every tab still gets the pushes in order.
#[tokio::test]
async fn pushes_reach_every_tab_of_every_reader_in_order() {
    let Some(w) = world().await else { return };
    let topic = posts_of(w.open_forum);
    let mut tabs = vec![w.connect(w.stranger).await, w.connect(w.stranger).await, w.connect(w.founder).await];
    for tab in &mut tabs {
        assert!(tab.subscribe(&topic).await);
    }
    for i in 0..5 {
        w.deliver(&Push::to_topic(&topic, "post.created", json!({"postId": i})), None).await;
    }
    for tab in &mut tabs {
        for i in 0..5 {
            assert_eq!(tab.message().await.expect("the push")["payload"]["postId"], i);
        }
    }
}

/// Review must-fix 2: a client that stops reading is closed (Spring's 512 KiB send buffer and 10 s send limit) and
/// leaves the registry at once, so it stops counting against the 20 sockets per person.
#[tokio::test]
async fn a_client_that_never_reads_is_closed_and_leaves_the_registry() {
    let Some(w) = world().await else { return };
    let topic = posts_of(w.open_forum);
    let mut tab = w.connect(w.stranger).await;
    assert!(tab.subscribe(&topic).await);
    assert_eq!(w.gateway.open_connections(), 1);
    // enough to fill the sockets' buffers between us: 30 MB, never read
    let pad = "x".repeat(100 * 1024);
    for i in 0..300 {
        w.deliver(&Push::to_topic(&topic, "post.created", json!({"postId": i, "pad": pad})), None).await;
    }
    let started = std::time::Instant::now();
    while w.gateway.open_connections() > 0 {
        assert!(started.elapsed() < Duration::from_secs(10), "closed within 10 s");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    drop(tab); // held, unread, until now
}

/// Review should-fix (b): a client that stops reading with little queued (far under the 512 KiB budget) is closed by
/// the 10 s send limit alone (Spring's `sendTimeLimit`): its socket's send waits, then gives up, and leaves.
#[tokio::test]
async fn a_send_that_waits_10_seconds_closes_the_socket() {
    let Some(w) = world().await else { return };
    let topic = posts_of(w.open_forum);
    let mut tab = w.connect_with_small_window(w.stranger).await;
    assert!(tab.subscribe(&topic).await);
    // pushes one at a time until the socket's send is stuck (something still queued a moment later): the kernel
    // buffers between us are full, and at most a push or two waits
    let pad = "x".repeat(32 * 1024);
    let mut stuck = None;
    for i in 0..2000 {
        w.deliver(&Push::to_topic(&topic, "post.created", json!({"postId": i, "pad": pad})), None).await;
        tokio::time::sleep(Duration::from_millis(20)).await;
        if w.gateway.queued_bytes() > 0 {
            stuck = Some(std::time::Instant::now());
            break;
        }
    }
    let stuck = stuck.expect("the buffers fill");
    assert!(w.gateway.queued_bytes() < 128 * 1024, "far under the budget: only the time limit can close it");
    while w.gateway.open_connections() > 0 {
        // the send limit counts from the send's start (just before `stuck`), then the last close waits its full 1 s
        assert!(stuck.elapsed() < Duration::from_millis(12_500), "closed by the 10 s send limit + 1 s close wait");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(stuck.elapsed() > Duration::from_secs(8), "not before the limit: {:?}", stuck.elapsed());
    drop(tab); // held, unread, until now
}

#[tokio::test]
async fn a_twenty_first_socket_is_closed_at_once() {
    let Some(w) = world().await else { return };
    let mut tabs = Vec::new();
    for _ in 0..gateway::registry::MAX_SOCKETS_PER_USER {
        tabs.push(w.connect(w.founder).await);
    }
    let mut one_more = w.open(As::Session(w.founder), Some(ORIGIN)).await.expect("the handshake itself");
    assert!(matches!(one_more.next().await, Next::Closed));
    assert_eq!(w.gateway.open_connections(), gateway::registry::MAX_SOCKETS_PER_USER);
}

#[tokio::test]
async fn subscriptions_past_the_cap_are_refused() {
    let Some(w) = world().await else { return };
    let mut tab = w.connect(w.founder).await;
    for n in 0..gateway::registry::MAX_SUBSCRIPTIONS {
        assert!(tab.subscribe(&format!("/user/queue/q{n}")).await);
    }
    assert!(!tab.subscribe("/user/queue/one-more").await);
}

/// #598 F5b, an addition to Java: SUBSCRIBEs past the burst, faster than the refill, close the socket (each asks the
/// database). Subscribing and unsubscribing keeps under the cap of 100, so only the rate stops it.
#[tokio::test]
async fn a_flood_of_subscribes_closes_the_socket() {
    let Some(w) = world().await else { return };
    let mut tab = w.connect(w.founder).await;
    let mut flood = Vec::new();
    for n in 0..110 {
        let id = format!("s{n}");
        flood.extend(Frame::new("SUBSCRIBE").header("id", &id).header("destination", "/user/queue/x").encode());
        flood.extend(Frame::new("UNSUBSCRIBE").header("id", &id).encode());
    }
    tab.ws.send(Message::text(String::from_utf8(flood).unwrap())).await.unwrap();
    let refused = tab.error().await.expect("an ERROR");
    assert_eq!(refused.get("message"), Some("Too many subscriptions at once"));
    assert!(matches!(tab.next().await, Next::Closed));
}

/// #598 F5b: the handshake's administrator flag is checked again with each access check, so an administrator who
/// loses the role stops hearing the probe at the next push, and can't subscribe to it again, on the same socket.
#[tokio::test]
async fn a_demoted_administrator_loses_the_probe_on_the_same_socket() {
    let Some(w) = world().await else { return };
    let role = |r: &'static str| {
        sqlx::query("UPDATE identity.users SET platform_role = $2 WHERE id = $1")
            .bind(w.stranger)
            .bind(r)
            .execute(&w.pool)
    };
    role("ADMIN").await.unwrap();
    let mut tab = w.open(As::Admin(w.stranger), Some(ORIGIN)).await.expect("the handshake");
    tab.send(Frame::new("CONNECT").header("accept-version", "1.2").header("heart-beat", "0,0")).await;
    assert!(matches!(tab.next().await, Next::Frame(f) if f.command == "CONNECTED"));
    assert!(tab.subscribe("/topic/probe").await);
    assert!(tab.subscribe(&posts_of(w.minutes)).await, "administrators read members-only channels");
    w.deliver(&Push::to_topic("/topic/probe", "probe", json!({})), None).await;
    assert!(tab.message().await.is_some(), "an administrator hears the probe");

    role("USER").await.unwrap();
    w.deliver(&Push::to_topic("/topic/probe", "probe", json!({})), None).await;
    w.deliver(&Push::to_topic(posts_of(w.minutes), "post.created", json!({})), None).await;
    assert_eq!(tab.message().await, None, "nothing once demoted (recheck: zero in tests)");
    assert!(!tab.subscribe("/topic/probe").await, "and the probe is refused");
}

/// Java's answer to a frame before CONNECT (`aFrameBeforeConnectGetsAnErrorAndCloses`): ERROR "Unknown session: …",
/// then a close with 1002; nothing it asked for is done.
#[tokio::test]
async fn a_frame_before_connect_gets_an_error_and_closes() {
    let Some(w) = world().await else { return };
    let subscribe =
        Frame::new("SUBSCRIBE").header("id", "p").header("destination", "/user/queue/x").header("receipt", "r");
    let send = Frame::new("SEND").header("destination", "/app/x").body(b"hi".to_vec());
    for frame in [subscribe, send] {
        let mut tab = w.open(As::Session(w.founder), Some(ORIGIN)).await.expect("the handshake");
        tab.send(frame).await;
        let refused = tab.error().await.expect("an ERROR");
        assert!(refused.get("message").is_some_and(|m| m.starts_with("Unknown session: ")), "{refused:?}");
        match tokio::time::timeout(Duration::from_secs(2), tab.ws.next()).await {
            Ok(Some(Ok(Message::Close(Some(c))))) => assert_eq!(u16::from(c.code), 1002),
            other => panic!("a close with 1002, not {other:?}"),
        }
    }
}

/// #1886: the app's stompjs beats every 10 s and closes a socket it hasn't heard from in 20 s. A client's beat answers
/// nothing, so it mustn't count as the server's write: a client beating faster than the server (every 3 s here) still
/// hears the server's heart-beat at least every 10 s plus the 1 s tick.
#[tokio::test]
async fn a_client_that_beats_still_hears_the_servers_heart_beats() {
    let Some(w) = world().await else { return };
    let mut tab = w.open(As::Session(w.founder), Some(ORIGIN)).await.expect("the handshake");
    tab.send(Frame::new("CONNECT").header("accept-version", "1.2").header("heart-beat", "10000,10000")).await;
    assert!(matches!(tab.next().await, Next::Frame(f) if f.command == "CONNECTED"));
    let start = tokio::time::Instant::now();
    let end = start + Duration::from_secs(25);
    let mut beat = tokio::time::interval_at(start + Duration::from_secs(3), Duration::from_secs(3));
    let mut heard = Vec::new();
    loop {
        tokio::select! {
            () = tokio::time::sleep_until(end) => break,
            _ = beat.tick() => tab.ws.send(Message::text("\n")).await.expect("a heart-beat out"),
            message = tab.ws.next() => match message {
                Some(Ok(Message::Text(t))) if t.as_str() == "\n" => heard.push(start.elapsed()),
                Some(Ok(Message::Close(_)) | Err(_)) | None => {
                    panic!("closed after {:?}; the server's heart-beats came at {heard:?}", start.elapsed())
                }
                Some(Ok(_)) => {}
            },
        }
    }
    let mut gaps = heard.iter().scan(Duration::ZERO, |last, &t| Some(t.saturating_sub(std::mem::replace(last, t))));
    assert!(heard.len() >= 2 && gaps.all(|gap| gap <= Duration::from_secs(12)), "heart-beats at {heard:?}");
}
