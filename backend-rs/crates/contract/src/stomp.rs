//! A minimal STOMP 1.2 client over `/ws`, signed in with a browser's cookies, for the realtime scenarios: subscribe,
//! then wait for `MESSAGE` frames. Push-only, as the app is (SEND is refused).

use std::collections::VecDeque;
use std::fmt::Write as _;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use crate::{Client, SETTINGS};

/// A frame: its command, headers and body.
#[derive(Debug, Clone)]
pub struct Frame {
    pub command: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

impl Frame {
    #[must_use]
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    /// A `MESSAGE`'s body as JSON (the app's envelope: `type`, `payload`, `sentAt`).
    #[must_use]
    pub fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or(Value::Null)
    }

    fn parse(text: &str) -> Option<Self> {
        let text = text.trim_start_matches(['\n', '\r']).trim_end_matches('\0');
        if text.is_empty() {
            return None; // a heartbeat
        }
        let (head, body) = text.split_once("\n\n").unwrap_or((text, ""));
        let mut lines = head.lines();
        let command = lines.next()?.trim().to_owned();
        let headers = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.to_owned(), v.to_owned())).collect();
        Some(Self { command, headers, body: body.to_owned() })
    }
}

/// A connected STOMP session.
pub struct Stomp {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
    subscriptions: usize,
    /// Frames that came while `subscribe` waited for its receipt, for `next` to hand out first.
    pending: VecDeque<Frame>,
    /// The subprotocol the 101 answered with (#1881): a browser drops a socket whose 101 names none.
    pub subprotocol: Option<String>,
}

impl Stomp {
    /// Opens `/ws` as `browser` (its cookies, the app's Origin) and sends CONNECT, asking for no heart-beats.
    ///
    /// # Panics
    /// When the socket or the STOMP session can't be opened.
    pub async fn connect(browser: &Client) -> Self {
        Self::connect_beating(browser, "0,0").await
    }

    /// [`Stomp::connect`] with CONNECT's `heart-beat` header: `"10000,10000"` is what the app's stompjs asks for.
    ///
    /// # Panics
    /// When the socket or the STOMP session can't be opened.
    pub async fn connect_beating(browser: &Client, heart_beat: &str) -> Self {
        let mut url = SETTINGS.base.join("/ws").expect("a URL");
        url.set_scheme(if url.scheme() == "https" { "wss" } else { "ws" }).expect("ws");
        let mut request = url.as_str().into_client_request().expect("a WebSocket request");
        let headers = request.headers_mut();
        if let Some(cookies) = browser.cookie_header() {
            headers.insert("Cookie", HeaderValue::from_str(&cookies).expect("cookies"));
        }
        headers.insert("Origin", HeaderValue::from_str(&SETTINGS.origin).expect("an origin"));
        // what the app's stompjs offers (#1881); tungstenite, as a browser, refuses a 101 that answers none of them
        headers.insert("Sec-WebSocket-Protocol", HeaderValue::from_static("v12.stomp, v11.stomp, v10.stomp"));
        let (socket, response) =
            tokio_tungstenite::connect_async(request).await.unwrap_or_else(|e| panic!("opening /ws: {e}"));
        let subprotocol =
            response.headers().get("Sec-WebSocket-Protocol").and_then(|v| v.to_str().ok()).map(str::to_owned);
        let mut stomp = Self { socket, subscriptions: 0, pending: VecDeque::new(), subprotocol };
        stomp.send("CONNECT", &[("accept-version", "1.2"), ("host", "localhost"), ("heart-beat", heart_beat)]).await;
        let connected = stomp.next(Duration::from_secs(10)).await.expect("an answer to CONNECT");
        assert_eq!(connected.command, "CONNECTED", "STOMP CONNECT: {connected:?}");
        stomp
    }

    /// Subscribes to a destination and waits for its `RECEIPT` (#766): once it arrives, the server has registered the
    /// subscription, so every push to the destination from then on reaches this session.
    ///
    /// # Errors
    /// The frame the server answered with: `ERROR` for a refusal (after which the server closes the session),
    /// `CLOSED` when the socket closed, `NO RECEIPT` when nothing came within ten seconds.
    pub async fn subscribe(&mut self, destination: &str) -> Result<(), Frame> {
        let id = format!("sub-{}", self.subscriptions);
        let receipt = format!("r-{}", self.subscriptions);
        self.subscriptions += 1;
        self.send("SUBSCRIBE", &[("id", &id), ("destination", destination), ("receipt", &receipt)]).await;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            match tokio::time::timeout(left, self.socket.next()).await {
                Err(_) => return Err(Self::bare("NO RECEIPT")),
                Ok(Some(Ok(Message::Text(text)))) => match Frame::parse(text.as_str()) {
                    Some(frame) if frame.command == "RECEIPT" && frame.header("receipt-id") == Some(&receipt) => {
                        return Ok(());
                    }
                    Some(frame) if frame.command == "ERROR" => return Err(frame),
                    Some(frame) => self.pending.push_back(frame), // a push to an earlier subscription
                    None => {}                                    // a heartbeat
                },
                Ok(Some(Ok(Message::Close(_)) | Err(_)) | None) => return Err(Self::bare("CLOSED")),
                Ok(Some(Ok(_))) => {}
            }
        }
    }

    fn bare(command: &str) -> Frame {
        Frame { command: command.to_owned(), headers: Vec::new(), body: String::new() }
    }

    /// Holds the socket for `total`, sending a heart-beat (`\n`) every `every` as stompjs does. When the server's
    /// heart-beats came (from the start), and whether the socket was still open at the end.
    pub async fn keep_alive(&mut self, total: Duration, every: Duration) -> (Vec<Duration>, bool) {
        let start = tokio::time::Instant::now();
        let end = start + total;
        let mut beat = start + every;
        let mut heard = Vec::new();
        loop {
            let now = tokio::time::Instant::now();
            if now >= end {
                return (heard, true);
            }
            if now >= beat {
                if self.socket.send(Message::text("\n")).await.is_err() {
                    return (heard, false);
                }
                beat += every;
            }
            match tokio::time::timeout_at(beat.min(end), self.socket.next()).await {
                Ok(Some(Ok(Message::Text(text)))) if matches!(text.as_str(), "\n" | "\r\n") => {
                    heard.push(start.elapsed());
                }
                Ok(Some(Ok(Message::Close(_)) | Err(_)) | None) => return (heard, false),
                Err(_) | Ok(Some(Ok(_))) => {} // time to beat, or another frame
            }
        }
    }

    /// The next frame within `wait`, skipping heartbeats; `None` when none came or the socket closed.
    pub async fn next(&mut self, wait: Duration) -> Option<Frame> {
        if let Some(frame) = self.pending.pop_front() {
            return Some(frame);
        }
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let message = tokio::time::timeout_at(deadline, self.socket.next()).await.ok()??.ok()?;
            match message {
                Message::Text(text) => {
                    if let Some(frame) = Frame::parse(text.as_str()) {
                        return Some(frame);
                    }
                }
                Message::Close(_) => return None,
                _ => {}
            }
        }
    }

    /// `MESSAGE` frames until `wait` passes or `enough` is satisfied by what came; whatever arrived.
    pub async fn messages_until(&mut self, wait: Duration, enough: impl Fn(&[Frame]) -> bool) -> Vec<Frame> {
        let deadline = tokio::time::Instant::now() + wait;
        let mut frames = Vec::new();
        while !enough(&frames) {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            match self.next(left).await {
                Some(frame) if frame.command == "MESSAGE" => frames.push(frame),
                Some(_) => {}
                None => break,
            }
        }
        frames
    }

    async fn send(&mut self, command: &str, headers: &[(&str, &str)]) {
        let mut frame = format!("{command}\n");
        for (k, v) in headers {
            let _ = writeln!(frame, "{k}:{v}");
        }
        frame.push_str("\n\0");
        self.socket.send(Message::text(frame)).await.unwrap_or_else(|e| panic!("STOMP {command}: {e}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_parse_and_heartbeats_are_skipped() {
        let f = Frame::parse("MESSAGE\ndestination:/topic/probe\nsubscription:sub-0\n\n{\"type\":\"probe.pong\"}\0")
            .unwrap();
        assert_eq!((f.command.as_str(), f.header("destination")), ("MESSAGE", Some("/topic/probe")));
        assert_eq!(f.json()["type"], "probe.pong");
        assert!(Frame::parse("\n").is_none());
        assert_eq!(Frame::parse("\nCONNECTED\nversion:1.2\n\n\0").unwrap().command, "CONNECTED");
    }
}
