//! `/ws` itself: the handshake, one task per socket speaking STOMP, the fan-out of the realtime channel's pushes to
//! this process's sockets, and the session sweep. Java's `WebSocketConfig` with its interceptors and
//! `RedisRealtimeRelay`, in one place.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Router, routing::get};
use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use platform::db::PgPool;
use platform::http::RequestContext;
use platform::http::problem::EdgeError;
use tokio::sync::{Notify, mpsc};
use uuid::Uuid;

use crate::access::{self, Person};
use crate::destinations::{Destination, origin_allowed};
use crate::registry::{Registry, Seen, SocketId, Target};
use crate::stomp::{self, Frame, HeartBeat, SERVER_HEART_BEAT};
use crate::wire::{self, Audience};

/// The longest message Java reads, measured on its /ws: 16,640 UTF-16 units, whatever their bytes (ASCII, 2-, 3- and
/// 4-byte characters all stop there). Java sets no limit; this is Tomcat's decoded-text buffer as Spring's STOMP
/// handler leaves it, and it takes no partial messages, so Tomcat closes a longer one with 1009
/// (`RealtimeIntegrationTests` pins Java's side at 16,640 and 16,641).
pub const MAX_MESSAGE: usize = 16_640;
/// What the transport reads at all. Every message Java reads fits (16,640 units are 49,920 bytes at most), and anything
/// longer is past [`MAX_MESSAGE`] too, so it gets the same 1009 ([`too_long`]).
const TRANSPORT_LIMIT: usize = 64 * 1024;
/// Frames waiting for a slow socket; past them it's closed (Spring closes one whose send buffer or send time runs
/// over: 512 KiB or 10 s).
const QUEUE: usize = 256;
/// Bytes waiting for a socket; past them it's closed (Spring's `sendBufferSizeLimit`, 512 KiB). Spring counts only what
/// waits behind a send in progress; this counts the push itself too, so one push bigger than this would close every
/// socket it's for. Pushes are envelopes of ids and short text, far below it.
const SEND_BUFFER: usize = 512 * 1024;
/// One send to a socket; a client that stops reading is closed past it (Spring's `sendTimeLimit`, 10 s).
const SEND_LIMIT: Duration = Duration::from_secs(10);
/// The last close of a socket that's ending anyway; one that doesn't read isn't waited for.
const CLOSE_WAIT: Duration = Duration::from_secs(1);
/// Access checks a push asks at once, one per person (never per socket).
const CHECKS_AT_ONCE: usize = 16;
/// A push's access checks, all of them together (one deadline, however many people); who isn't answered by then
/// gets no for that push only, and isn't kept. A SUBSCRIBE's one check has the same.
const CHECK_WAIT: Duration = Duration::from_secs(2);
/// A socket that hasn't sent CONNECT by then is closed (Spring's `timeToFirstMessage`).
const FIRST_FRAME: Duration = Duration::from_secs(60);
/// SUBSCRIBEs a socket may send at once ([`crate::registry::MAX_SUBSCRIPTIONS`]: a page opening every screen it can
/// hold), then [`SUBSCRIBES_PER_SECOND`] (#598 F5b, an addition to Java: each asks the database). Past them the
/// socket gets an ERROR and is closed, as for a refused one.
const SUBSCRIBE_BURST: f64 = 100.0;
const SUBSCRIBES_PER_SECOND: f64 = 5.0;
const TOO_MANY_SUBSCRIBES: &str = "Too many subscriptions at once";

/// How often sessions are asked again (Java's #1522: at most every 10 s).
pub const SESSION_CHECK: Duration = Duration::from_secs(10);
/// Envelope ids remembered against repeats.
const SEEN: usize = 10_000;
/// The channel identity's sign-outs are told on (one per signed-out person: `{"userId": …}`).
pub const SESSIONS_CHANNEL: &str = "vclubroom:rt:sessions";

/// Tells every gateway that this person signed out somewhere (the worker, on `identity.signed_out`): each asks that
/// person's sessions at once.
///
/// # Errors
/// Redis's.
pub async fn tell_signed_out(redis: &mut platform::kv::ConnectionManager, user: Uuid) -> redis::RedisResult<()> {
    let notice = serde_json::json!({ "userId": user }).to_string();
    redis::cmd("PUBLISH").arg(SESSIONS_CHANNEL).arg(notice).query_async(redis).await
}

const SEND_REFUSED: &str = "Client SEND is not supported; use the REST API";
const FORBIDDEN: &str = "Forbidden";

/// Whether sessions still exist, by whoami's handle (`X-Vc-Session-Id`): identity's `session_alive`.
pub trait Sessions: Send + Sync + 'static {
    /// Whether this is a handle whoami writes (anything else is refused at the handshake).
    fn knows(&self, handle: &str) -> bool;
    /// One answer per handle, in order.
    fn alive<'a>(
        &'a self,
        handles: &'a [String],
    ) -> Pin<Box<dyn Future<Output = Result<Vec<bool>, String>> + Send + 'a>>;
}

/// The gateway's settings.
#[derive(Debug, Clone)]
pub struct Config {
    /// `APP_PUBLIC_URL`: the only Origin a handshake may come from.
    pub public_url: String,
    /// `APP_REALTIME_ACCESS_RECHECK_INTERVAL`: how long a topic's "may read" stands before a push asks again (Java's
    /// 10 s; zero asks on every push).
    pub recheck: Duration,
    /// This process, for the connection log (`HOSTNAME`).
    pub instance: String,
    /// How long a socket's session stands before a push asks again ([`SESSION_CHECK`]; tests use zero).
    pub session_check: Duration,
}

/// What the gateway keeps per socket.
struct Line {
    tx: mpsc::Sender<Vec<u8>>,
    /// Bytes queued and not yet sent ([`SEND_BUFFER`]).
    queued: Arc<AtomicUsize>,
    close: Arc<Notify>,
    person: Person,
    checked: Instant,
}

struct Inner {
    pool: PgPool,
    config: Config,
    sessions: Arc<dyn Sessions>,
    registry: Mutex<Registry<Line>>,
    seen: Mutex<Seen>,
    /// (person, topic) → (may read, when asked): one answer for all of a person's sockets.
    verdicts: Mutex<HashMap<(Person, String), (bool, Instant)>>,
    messages: AtomicU64,
}

/// The gateway: cheap to clone, one per process.
#[derive(Clone)]
pub struct Gateway(Arc<Inner>);

impl Gateway {
    #[must_use]
    pub fn new(pool: PgPool, config: Config, sessions: Arc<dyn Sessions>) -> Self {
        Self(Arc::new(Inner {
            pool,
            config,
            sessions,
            registry: Mutex::new(Registry::default()),
            seen: Mutex::new(Seen::new(SEEN)),
            verdicts: Mutex::new(HashMap::new()),
            messages: AtomicU64::new(0),
        }))
    }

    /// `GET /ws`; the caller puts the edge layer over it (it reads whoami's headers).
    pub fn routes<S: Clone + Send + Sync + 'static>(&self) -> Router<S> {
        Router::new().route("/ws", get(upgrade)).layer(Extension(self.clone()))
    }

    /// Open sockets in this process (the heartbeat's `openConnections`).
    #[must_use]
    pub fn open_connections(&self) -> usize {
        self.registry().len()
    }

    /// Bytes queued for this process's sockets and not sent yet ([`SEND_BUFFER`] is per socket); for tests.
    #[doc(hidden)]
    #[must_use]
    pub fn queued_bytes(&self) -> usize {
        let registry = self.registry();
        registry
            .handles()
            .into_iter()
            .filter_map(|(socket, _)| registry.get(socket))
            .map(|s| s.extra.queued.load(Ordering::Relaxed))
            .sum()
    }

    fn registry(&self) -> std::sync::MutexGuard<'_, Registry<Line>> {
        self.0.registry.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn line(&self, socket: SocketId) -> Option<LineParts> {
        self.registry()
            .get(socket)
            .map(|s| (s.extra.tx.clone(), s.extra.queued.clone(), s.extra.person, s.extra.checked))
    }

    /// Closes a socket from outside its task (a gone session, a slow reader): out of the registry at once, so that
    /// no push is queued for it any more, and its task told to stop.
    fn kill(&self, socket: SocketId) {
        let closed = self.registry().close(socket);
        if let Some(s) = closed {
            s.extra.close.notify_one();
        }
    }
}

/// A socket's sender, its bytes queued, its person and when its session was last checked.
type LineParts = (mpsc::Sender<Vec<u8>>, Arc<AtomicUsize>, Person, Instant);

type Sink = SplitSink<WebSocket, Message>;

/// Sends one message unless the socket is closed from outside first; false: stop (it failed, took over
/// [`SEND_LIMIT`], or the socket was killed meanwhile).
async fn send_or_stop(sink: &mut Sink, close: &Notify, message: Message) -> bool {
    tokio::select! {
        biased;
        () = close.notified() => false,
        sent = tokio::time::timeout(SEND_LIMIT, sink.send(message)) => matches!(sent, Ok(Ok(()))),
    }
}

/// The STOMP versions as WebSocket subprotocols (#1881), best first: axum answers the first of these the client offers
/// (the server's preference; Spring walks the client's order instead). For stompjs's offer (`v12.stomp, v11.stomp,
/// v10.stomp`) both answer `v12.stomp`. A browser that offers some and gets none back in the 101 drops the socket
/// (RFC 6455 4.1), so it must be echoed.
pub const SUBPROTOCOLS: [&str; 3] = ["v12.stomp", "v11.stomp", "v10.stomp"];

async fn upgrade(
    Extension(gateway): Extension<Gateway>,
    Extension(context): Extension<RequestContext>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let person = match &context.caller {
        Ok(caller) => match access::admit(caller) {
            Ok(person) => person,
            Err(e) => return e.into_response(),
        },
        Err(fault) => return EdgeError::BridgeBroken(*fault).into_response(),
    };
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    if !origin_allowed(origin, &gateway.0.config.public_url) {
        return StatusCode::FORBIDDEN.into_response(); // Spring's OriginHandshakeInterceptor: 403, no body
    }
    // Without whoami's session handle the session can't be watched: no socket (fail closed).
    let Some(handle) = context.session.id.clone().filter(|h| gateway.0.sessions.knows(h)) else {
        return EdgeError::Unauthenticated.into_response();
    };
    ws.protocols(SUBPROTOCOLS)
        .max_message_size(TRANSPORT_LIMIT)
        .max_frame_size(TRANSPORT_LIMIT)
        .on_upgrade(move |socket| gateway.run(socket, person, handle))
}

/// What a socket's frames ask for: frames to send back, and whether to close after them (with 1002, a protocol error,
/// for a frame before CONNECT, as Spring closes it).
struct Answer {
    frames: Vec<Frame>,
    close: bool,
    protocol_error: bool,
}

impl Answer {
    fn then_close(frames: Vec<Frame>) -> Self {
        Self { frames, close: true, protocol_error: false }
    }
}

/// Tomcat's close for a message past [`MAX_MESSAGE`]: 1009, with its words.
fn too_big() -> Message {
    let reason =
        "The decoded text message was too big for the output buffer and the endpoint does not support partial messages";
    Message::Close(Some(CloseFrame { code: 1009, reason: reason.into() }))
}

/// The transport refused a message past [`TRANSPORT_LIMIT`]. axum hides tungstenite's error type (and its version
/// isn't ours to name), so this reads its words: "Space limit exceeded: Message too long: …"; a test sends 70,000
/// characters, so a change of words fails there.
fn too_long(e: &axum::Error) -> bool {
    e.to_string().contains("Message too long")
}

fn error(message: &str) -> Frame {
    Frame::new("ERROR").header("message", message)
}

struct Conn {
    connected: bool,
    beat: HeartBeat,
    subscribes: Bucket,
}

/// A token bucket: `burst` at once, refilled at `rate` a second.
struct Bucket {
    tokens: f64,
    burst: f64,
    rate: f64,
    at: Instant,
}

impl Bucket {
    fn new(burst: f64, rate: f64) -> Self {
        Self { tokens: burst, burst, rate, at: Instant::now() }
    }

    fn take(&mut self) -> bool {
        let now = Instant::now();
        self.tokens = (self.tokens + now.duration_since(self.at).as_secs_f64() * self.rate).min(self.burst);
        self.at = now;
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

impl Gateway {
    async fn run(self, socket: WebSocket, person: Person, handle: String) {
        let (tx, mut rx) = mpsc::channel::<Vec<u8>>(QUEUE);
        let close = Arc::new(Notify::new());
        let queued = Arc::new(AtomicUsize::new(0));
        let line = Line { tx, queued: queued.clone(), close: close.clone(), person, checked: Instant::now() };
        let (mut sink, mut stream) = socket.split();
        let opened = self.registry().open(person.user, handle, line); // the guard goes before any await
        let Ok(id) = opened else {
            // past the cap: the handshake is done, so say it on the socket (policy violation)
            let full = Message::Close(Some(CloseFrame { code: 1008, reason: "Too many open connections".into() }));
            let _ = tokio::time::timeout(CLOSE_WAIT, sink.send(full)).await;
            return;
        };
        let instance = &self.0.config.instance;
        tracing::info!(%instance, user = %person.user, socket = id, "live connection opened");
        let mut conn = Conn {
            connected: false,
            beat: HeartBeat { write_every: 0, silent_after: 0 },
            subscribes: Bucket::new(SUBSCRIBE_BURST, SUBSCRIBES_PER_SECOND),
        };
        let (opened, mut last_in, mut last_out) = (Instant::now(), Instant::now(), Instant::now());
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        loop {
            tokio::select! {
                biased; // a close goes first: nothing more for a gone session
                () = close.notified() => break,
                incoming = stream.next() => {
                    let data = match incoming {
                        Some(Ok(Message::Text(text))) if text.encode_utf16().count() > MAX_MESSAGE => {
                            send_or_stop(&mut sink, &close, too_big()).await;
                            break;
                        }
                        Some(Ok(Message::Binary(bytes))) if bytes.len() > MAX_MESSAGE => {
                            send_or_stop(&mut sink, &close, too_big()).await;
                            break;
                        }
                        Some(Ok(Message::Text(text))) => text.as_bytes().to_vec(),
                        Some(Ok(Message::Binary(bytes))) => bytes.to_vec(),
                        Some(Ok(Message::Ping(_) | Message::Pong(_))) => { last_in = Instant::now(); continue; }
                        Some(Err(e)) if too_long(&e) => {
                            send_or_stop(&mut sink, &close, too_big()).await;
                            break;
                        }
                        Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                    };
                    last_in = Instant::now();
                    let answer = self.on_frames(id, person, &mut conn, &data).await;
                    // #1886: only a frame that went out counts as a write. A client's bare heart-beat answers nothing,
                    // and counting it held the server's own heart-beats off for as long as the client kept beating:
                    // stompjs, hearing nothing for 20 s, closed every socket 30 s in.
                    if !answer.frames.is_empty() {
                        last_out = Instant::now();
                    }
                    let mut failed = false;
                    for frame in answer.frames {
                        failed = failed || !send_or_stop(&mut sink, &close, text(frame.encode())).await;
                    }
                    if answer.protocol_error && !failed {
                        let closing = Message::Close(Some(CloseFrame { code: 1002, reason: "".into() }));
                        send_or_stop(&mut sink, &close, closing).await;
                    }
                    if answer.close || failed {
                        break;
                    }
                }
                out = rx.recv() => match out {
                    Some(bytes) => {
                        queued.fetch_sub(bytes.len(), Ordering::Relaxed);
                        if !send_or_stop(&mut sink, &close, text(bytes)).await { break; }
                        last_out = Instant::now();
                    }
                    None => break, // taken out of the registry: its sender is gone
                },
                _ = tick.tick() => {
                    if !conn.connected && opened.elapsed() > FIRST_FRAME { break; }
                    let beat = conn.beat;
                    if beat.write_every > 0 && last_out.elapsed() >= Duration::from_millis(beat.write_every) {
                        if !send_or_stop(&mut sink, &close, Message::Text("\n".into())).await { break; }
                        last_out = Instant::now();
                    }
                    if beat.silent_after > 0 && last_in.elapsed() > Duration::from_millis(beat.silent_after) { break; }
                }
            }
        }
        let _ = tokio::time::timeout(CLOSE_WAIT, sink.close()).await;
        let last = {
            let mut registry = self.registry();
            registry.close(id);
            registry.sockets_of(person.user).is_empty()
        };
        if last {
            // the person's last socket here: their answers go with it
            self.0
                .verdicts
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .retain(|(p, _), _| p.user != person.user);
        }
        tracing::info!(%instance, user = %person.user, socket = id, "live connection closed");
    }

    async fn on_frames(&self, id: SocketId, person: Person, conn: &mut Conn, data: &[u8]) -> Answer {
        let frames = match stomp::decode(data) {
            Ok(frames) => frames,
            Err(e) => return Answer::then_close(vec![error(&e.to_string())]),
        };
        let mut out = Vec::new();
        for frame in frames {
            if !conn.connected && !matches!(frame.command.as_str(), "CONNECT" | "STOMP") {
                // Spring's answer to any frame before CONNECT (pinned in `RealtimeIntegrationTests`): it names the
                // socket's own session id, a random one here, and closes with 1002
                out.push(error(&format!("Unknown session: {}", Uuid::new_v4())));
                return Answer { frames: out, close: true, protocol_error: true };
            }
            match frame.command.as_str() {
                "CONNECT" | "STOMP" => {
                    let accepted: Vec<&str> =
                        frame.get("accept-version").unwrap_or_default().split(',').map(str::trim).collect();
                    let Some(version) = ["1.2", "1.1", "1.0"].into_iter().find(|v| accepted.contains(v)) else {
                        out.push(error(&format!(
                            "Unsupported STOMP version '{}'",
                            frame.get("accept-version").unwrap_or("")
                        )));
                        return Answer::then_close(out);
                    };
                    conn.beat = HeartBeat::negotiate(frame.get("heart-beat"), SERVER_HEART_BEAT);
                    conn.connected = true;
                    out.push(
                        Frame::new("CONNECTED")
                            .header("version", version)
                            .header("heart-beat", &format!("{},{}", SERVER_HEART_BEAT.0, SERVER_HEART_BEAT.1))
                            .header("user-name", &person.user.to_string()),
                    );
                }
                "SUBSCRIBE" => {
                    if !conn.subscribes.take() {
                        out.push(error(TOO_MANY_SUBSCRIBES));
                        return Answer::then_close(out);
                    }
                    if !self.subscribe(id, person, &frame).await {
                        out.push(error(FORBIDDEN));
                        return Answer::then_close(out);
                    }
                    out.extend(receipt(&frame));
                }
                "UNSUBSCRIBE" => {
                    if let Some(sub) = frame.get("id") {
                        self.registry().unsubscribe(id, sub);
                    }
                    out.extend(receipt(&frame));
                }
                "DISCONNECT" => {
                    out.extend(receipt(&frame));
                    return Answer::then_close(out);
                }
                "SEND" => {
                    out.push(error(SEND_REFUSED));
                    return Answer::then_close(out);
                }
                // ACK, NACK and transactions: the simple broker ignores them, and so does this one
                _ => {}
            }
        }
        Answer { frames: out, close: false, protocol_error: false }
    }

    /// Java's `SubscriptionAuthorizationInterceptor`: a known destination the person may read, within the cap.
    async fn subscribe(&self, id: SocketId, person: Person, frame: &Frame) -> bool {
        let (Some(sub), Some(destination)) = (frame.get("id"), frame.get("destination")) else { return false };
        let Some(parsed) = Destination::parse(destination) else { return false };
        let deadline = tokio::time::Instant::now() + CHECK_WAIT;
        if self.reads(person, &parsed, deadline).await != Some(true) {
            return false;
        }
        if self.registry().subscribe(id, sub, destination).is_err() {
            return false;
        }
        if destination.starts_with("/topic/") {
            self.0
                .verdicts
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .insert((person, destination.to_owned()), (true, Instant::now()));
        }
        true
    }

    /// Whether this person may read it now; none when the database didn't answer by the deadline (callers take it as
    /// a no: fail closed). Own queues, Community rooms and the probe are answered without a connection.
    async fn reads(&self, person: Person, destination: &Destination, deadline: tokio::time::Instant) -> Option<bool> {
        if let Some(known) = access::known_without_asking(person, destination) {
            return Some(known);
        }
        let ask = async {
            let mut conn = self.0.pool.acquire().await.ok()?;
            access::may_read(&mut conn, person, destination).await.ok()
        };
        tokio::time::timeout_at(deadline, ask).await.ok().flatten()
    }

    /// Java's `LiveAccessInterceptor`: a topic's verdict for this person, asked again once older than the recheck
    /// interval. No answer is a no, and isn't kept: the next push asks again.
    async fn still_reads(&self, person: Person, topic: &str, deadline: tokio::time::Instant) -> bool {
        let key = (person, topic.to_owned());
        let cached = self.0.verdicts.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(&key).copied();
        if let Some((verdict, at)) = cached
            && at.elapsed() < self.0.config.recheck
        {
            return verdict;
        }
        let verdict = match Destination::parse(topic) {
            Some(d) => match self.reads(person, &d, deadline).await {
                Some(verdict) => verdict,
                None => return false,
            },
            None => false,
        };
        self.0
            .verdicts
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(key, (verdict, Instant::now()));
        verdict
    }

    /// Each of these people's verdict on a topic, [`CHECKS_AT_ONCE`] asked at a time, all by one deadline
    /// ([`CHECK_WAIT`] from now): a push waits [`CHECK_WAIT`] at most, however many people it reaches; who's still
    /// unanswered then (a slow database) gets no for this push only.
    async fn verdicts_of(&self, people: HashSet<Person>, topic: &str) -> HashMap<Person, bool> {
        let deadline = tokio::time::Instant::now() + CHECK_WAIT;
        futures_util::stream::iter(people)
            .map(|p| async move { (p, self.still_reads(p, topic, deadline).await) })
            .buffer_unordered(CHECKS_AT_ONCE)
            .collect()
            .await
    }

    /// Hands one push to this process's sockets, as Java's `RedisRealtimeRelay`.
    pub async fn deliver(&self, push: wire::Push) {
        if let Some(id) = &push.id
            && !self.0.seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner).first(id)
        {
            return; // RT-5: an outbox retry reaches nobody twice
        }
        let body = push.envelope.get().as_bytes();
        let mut sends: Vec<(Target, String)> = Vec::new();
        match &push.audience {
            Audience::Topic { destination } => {
                let on = self.registry().on(destination); // the guard goes before `line` locks again
                let targets: Vec<(Target, Person)> =
                    on.into_iter().filter_map(|t| self.line(t.socket).map(|(.., person, _)| (t, person))).collect();
                let verdicts = self.verdicts_of(targets.iter().map(|(_, p)| *p).collect(), destination).await;
                // the registry's order, whatever order the checks finished in
                for (t, person) in targets {
                    if verdicts.get(&person) == Some(&true) {
                        sends.push((t, destination.clone()));
                    }
                }
            }
            Audience::User { user, destination } => {
                let own = format!("/user{destination}");
                sends.extend(self.registry().of_user_on(*user, &own).into_iter().map(|t| (t, own.clone())));
            }
            Audience::Subscribers { topic, except, destination } => {
                let own = format!("/user{destination}");
                let on = self.registry().people_on(topic);
                let people: Vec<(Uuid, Person)> = on
                    .into_iter()
                    .filter(|(user, _)| !except.contains(user))
                    .filter_map(|(user, socket)| self.line(socket).map(|(.., person, _)| (user, person)))
                    .collect();
                let verdicts = self.verdicts_of(people.iter().map(|(_, p)| *p).collect(), topic).await;
                for (user, person) in people {
                    if verdicts.get(&person) == Some(&true) {
                        sends.extend(self.registry().of_user_on(user, &own).into_iter().map(|t| (t, own.clone())));
                    }
                }
            }
        }
        self.check_sessions_of(sends.iter().map(|(t, _)| t.socket)).await;
        for (target, destination) in sends {
            let Some((tx, queued, ..)) = self.line(target.socket) else { continue }; // closed by the session check
            let n = self.0.messages.fetch_add(1, Ordering::Relaxed);
            let frame = Frame::new("MESSAGE")
                .header("destination", &destination)
                .header("content-type", "application/json")
                .header("subscription", &target.subscription)
                .header("message-id", &format!("{}-{n}", target.socket))
                .body(body.to_vec());
            let bytes = frame.encode();
            let len = bytes.len();
            // a slow reader: closed, as Spring closes one past its send limits (512 KiB waiting, or the queue full)
            if queued.fetch_add(len, Ordering::Relaxed) + len > SEND_BUFFER || tx.try_send(bytes).is_err() {
                self.kill(target.socket);
            }
        }
    }

    /// Java's #1522 order: before a push, a socket whose session was last asked more than `session_check` ago is
    /// asked again, and closed if it's gone.
    async fn check_sessions_of(&self, sockets: impl Iterator<Item = SocketId>) {
        let mut due: Vec<SocketId> = sockets
            .filter(|s| self.line(*s).is_some_and(|(.., checked)| checked.elapsed() >= self.0.config.session_check))
            .collect();
        due.sort_unstable();
        due.dedup();
        self.check(&due).await;
    }

    /// Asks the sessions of these sockets in one batch; closes those gone. An error leaves them open until the next
    /// sweep (Redis down closes nobody's socket).
    async fn check(&self, sockets: &[SocketId]) {
        if sockets.is_empty() {
            return;
        }
        let handles: Vec<String> =
            sockets.iter().filter_map(|s| self.registry().get(*s).map(|l| l.handle.clone())).collect();
        if handles.len() != sockets.len() {
            return; // one closed meanwhile: the next sweep asks again
        }
        match self.0.sessions.alive(&handles).await {
            Ok(alive) => {
                let mut registry = self.registry();
                for (socket, alive) in sockets.iter().zip(alive) {
                    if alive {
                        if let Some(s) = registry.get_mut(*socket) {
                            s.extra.checked = Instant::now();
                        }
                    } else if let Some(s) = registry.close(*socket) {
                        s.extra.close.notify_one();
                    }
                }
            }
            Err(e) => tracing::warn!(error = %e, "couldn't ask whether sessions still exist"),
        }
    }

    /// Every [`SESSION_CHECK`]: the sessions of all open sockets, in one batch (idle and absolute expiry, and any
    /// sign-out a notice missed), then the open sockets for the heartbeat (`openConnections`, as Java's).
    pub async fn sweep_periodically(self, signals: platform::heartbeat::Signals, stop: impl Future<Output = ()>) {
        let mut every = tokio::time::interval(SESSION_CHECK);
        tokio::pin!(stop);
        loop {
            tokio::select! {
                () = &mut stop => return,
                _ = every.tick() => {
                    let sockets: Vec<SocketId> = self.registry().handles().into_iter().map(|(s, _)| s).collect();
                    self.check(&sockets).await;
                    signals.set("openConnections", self.open_connections());
                }
            }
        }
    }

    /// A sign-out notice: that person's sockets are asked at once.
    pub async fn signed_out(&self, user: Uuid) {
        let sockets = self.registry().sockets_of(user);
        self.check(&sockets).await;
    }

    /// Listens to the realtime channel and the sessions channel until stopped, reconnecting after a second when
    /// Redis drops.
    ///
    /// # Errors
    /// A Redis URL that isn't one (`platform::kv::RedisConfig::url` always is).
    pub fn listen(
        self,
        redis_url: &str,
        channel: String,
        stop: impl Future<Output = ()> + Send + 'static,
    ) -> Result<impl Future<Output = ()> + Send + 'static, redis::RedisError> {
        let client = redis::Client::open(redis_url)?;
        Ok(self.listen_with(client, channel, stop))
    }

    async fn listen_with(self, client: redis::Client, channel: String, stop: impl Future<Output = ()>) {
        tokio::pin!(stop);
        loop {
            match client.get_async_pubsub().await {
                Ok(mut pubsub) => {
                    if let Err(e) = pubsub.subscribe(&[channel.as_str(), SESSIONS_CHANNEL]).await {
                        tracing::warn!(error = %e, "couldn't subscribe to the realtime channel");
                    } else {
                        let mut messages = pubsub.on_message();
                        loop {
                            tokio::select! {
                                () = &mut stop => return,
                                message = messages.next() => {
                                    let Some(message) = message else { break };
                                    self.on_channel(message.get_channel_name(), message.get_payload_bytes(), &channel).await;
                                }
                            }
                        }
                    }
                }
                Err(e) => tracing::warn!(error = %e, "couldn't reach Redis for the realtime channel"),
            }
            tokio::select! {
                () = &mut stop => return,
                () = tokio::time::sleep(Duration::from_secs(1)) => {}
            }
        }
    }

    async fn on_channel(&self, name: &str, payload: &[u8], channel: &str) {
        if name == channel {
            match wire::parse(payload) {
                Ok(push) => self.deliver(push).await,
                Err(e) => tracing::warn!(error = %e, "dropped a malformed realtime push"),
            }
        } else if name == SESSIONS_CHANNEL {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct SignedOut {
                user_id: Uuid,
            }
            match serde_json::from_slice::<SignedOut>(payload) {
                Ok(s) => self.signed_out(s.user_id).await,
                Err(e) => tracing::warn!(error = %e, "dropped a malformed sign-out notice"),
            }
        }
    }
}

fn receipt(frame: &Frame) -> Option<Frame> {
    frame.get("receipt").map(|r| Frame::new("RECEIPT").header("receipt-id", r))
}

fn text(bytes: Vec<u8>) -> Message {
    Message::Text(
        String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()).into(),
    )
}
