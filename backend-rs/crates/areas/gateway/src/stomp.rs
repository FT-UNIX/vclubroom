//! STOMP 1.2 frames, as Java's Spring broker reads and writes them on `/ws`: a command line, `name:value` headers
//! (escaped, except in CONNECT and CONNECTED), an empty line, the body and a NUL. One WebSocket message may carry
//! several frames, and end-of-lines between frames are heart-beats.

use std::fmt;

/// What the gateway sends without being asked: the server's heart-beat offer, as Java's `{10000, 10000}`.
pub const SERVER_HEART_BEAT: (u64, u64) = (10_000, 10_000);

/// Spring closes a socket silent for this many of its read intervals (`SimpleBrokerMessageHandler`'s
/// `HEARTBEAT_MULTIPLIER`; pinned against Java before the gateway relies on it).
pub const SILENCE_MULTIPLIER: u64 = 3;

/// A frame: its command, headers in the order given (the first of a repeated name counts) and body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub command: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// Why a frame couldn't be read.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("the frame has no NUL at its end")]
    Unterminated,
    #[error("a header has no colon")]
    BadHeader,
    #[error("a header has an unknown escape")]
    BadEscape,
    #[error("the content-length is not a number")]
    BadLength,
    #[error("the frame is not UTF-8 where it must be")]
    NotText,
}

impl Frame {
    #[must_use]
    pub fn new(command: &str) -> Self {
        Self { command: command.to_owned(), headers: Vec::new(), body: Vec::new() }
    }

    #[must_use]
    pub fn header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_owned(), value.to_owned()));
        self
    }

    #[must_use]
    pub fn body(mut self, body: Vec<u8>) -> Self {
        self.body = body;
        self
    }

    /// The value of the first header with this name (STOMP 1.2: the first one counts).
    #[must_use]
    pub fn get(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    /// The frame on the wire: escaped headers (not for CONNECT and CONNECTED), a content-length when there is a body,
    /// and the NUL.
    #[must_use]
    pub fn encode(&self) -> Vec<u8> {
        let escaped = !matches!(self.command.as_str(), "CONNECT" | "CONNECTED");
        let mut out = Vec::with_capacity(self.command.len() + 64 + self.body.len());
        out.extend_from_slice(self.command.as_bytes());
        out.push(b'\n');
        for (name, value) in &self.headers {
            push_header_part(&mut out, name, escaped);
            out.push(b':');
            push_header_part(&mut out, value, escaped);
            out.push(b'\n');
        }
        if !self.body.is_empty() && self.get("content-length").is_none() {
            out.extend_from_slice(format!("content-length:{}\n", self.body.len()).as_bytes());
        }
        out.push(b'\n');
        out.extend_from_slice(&self.body);
        out.push(0);
        out
    }
}

impl fmt::Display for Frame {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.command)
    }
}

fn push_header_part(out: &mut Vec<u8>, text: &str, escaped: bool) {
    if !escaped {
        out.extend_from_slice(text.as_bytes());
        return;
    }
    for c in text.chars() {
        match c {
            '\\' => out.extend_from_slice(b"\\\\"),
            '\n' => out.extend_from_slice(b"\\n"),
            '\r' => out.extend_from_slice(b"\\r"),
            ':' => out.extend_from_slice(b"\\c"),
            c => {
                let mut buf = [0; 4];
                out.extend_from_slice(c.encode_utf8(&mut buf).as_bytes());
            }
        }
    }
}

fn unescape(text: &str) -> Result<String, Error> {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        out.push(match chars.next() {
            Some('\\') => '\\',
            Some('n') => '\n',
            Some('r') => '\r',
            Some('c') => ':',
            _ => return Err(Error::BadEscape),
        });
    }
    Ok(out)
}

/// Every frame in one WebSocket message. A message of end-of-lines only is a heart-beat: no frames.
///
/// # Errors
/// A frame that isn't STOMP 1.2 (see [`Error`]); the socket is closed with an ERROR, as Spring does.
pub fn decode(mut data: &[u8]) -> Result<Vec<Frame>, Error> {
    let mut frames = Vec::new();
    loop {
        while let Some(rest) = data.strip_prefix(b"\r\n").or_else(|| data.strip_prefix(b"\n")) {
            data = rest;
        }
        if data.is_empty() {
            return Ok(frames);
        }
        let (frame, rest) = decode_one(data)?;
        frames.push(frame);
        data = rest;
    }
}

fn line(data: &[u8]) -> Result<(&str, &[u8]), Error> {
    let end = data.iter().position(|&b| b == b'\n').ok_or(Error::Unterminated)?;
    let text = std::str::from_utf8(&data[..end]).map_err(|_| Error::NotText)?;
    Ok((text.strip_suffix('\r').unwrap_or(text), &data[end + 1..]))
}

fn decode_one(data: &[u8]) -> Result<(Frame, &[u8]), Error> {
    let (command, mut rest) = line(data)?;
    let escaped = !matches!(command, "CONNECT" | "CONNECTED");
    let mut headers = Vec::new();
    loop {
        let (text, after) = line(rest)?;
        rest = after;
        if text.is_empty() {
            break;
        }
        let (name, value) = text.split_once(':').ok_or(Error::BadHeader)?;
        if escaped {
            headers.push((unescape(name)?, unescape(value)?));
        } else {
            headers.push((name.to_owned(), value.to_owned()));
        }
    }
    let frame = Frame { command: command.to_owned(), headers, body: Vec::new() };
    let length = match frame.get("content-length") {
        Some(n) => Some(n.trim().parse::<usize>().map_err(|_| Error::BadLength)?),
        None => None,
    };
    let (body, after) = match length {
        Some(n) if rest.len() > n && rest[n] == 0 => (&rest[..n], &rest[n + 1..]),
        Some(_) => return Err(Error::Unterminated),
        None => {
            let end = rest.iter().position(|&b| b == 0).ok_or(Error::Unterminated)?;
            (&rest[..end], &rest[end + 1..])
        }
    };
    Ok((Frame { body: body.to_vec(), ..frame }, after))
}

/// The heart-beat intervals of one socket in ms, from the client's `heart-beat` header and the server's offer, as
/// Spring's broker works them out: the server writes every `max(client wants, server can)` when both are non-zero,
/// and closes a socket silent for [`SILENCE_MULTIPLIER`] × `max(client can, server wants)`. 0 means never.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HeartBeat {
    pub write_every: u64,
    pub silent_after: u64,
}

impl HeartBeat {
    /// From the CONNECT frame's `heart-beat` header (`cx,cy`; missing or malformed means `0,0`).
    #[must_use]
    pub fn negotiate(client: Option<&str>, server: (u64, u64)) -> Self {
        let (cx, cy) = client
            .and_then(|h| h.split_once(','))
            .and_then(|(x, y)| Some((x.trim().parse::<u64>().ok()?, y.trim().parse::<u64>().ok()?)))
            .unwrap_or((0, 0));
        let (sx, sy) = server;
        let write_every = if cy > 0 && sx > 0 { cy.max(sx) } else { 0 };
        let silent_after = if cx > 0 && sy > 0 { cx.max(sy) * SILENCE_MULTIPLIER } else { 0 };
        Self { write_every, silent_after }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_subscribe_reads_with_its_headers_and_no_body() {
        let frames = decode(b"SUBSCRIBE\nid:sub-0\ndestination:/topic/probe\nreceipt:r-1\n\n\0").unwrap();
        assert_eq!(frames.len(), 1);
        let f = &frames[0];
        assert_eq!(f.command, "SUBSCRIBE");
        assert_eq!(
            (f.get("id"), f.get("destination"), f.get("receipt")),
            (Some("sub-0"), Some("/topic/probe"), Some("r-1"))
        );
        assert_eq!(f.body.len(), 0);
    }

    #[test]
    fn heart_beats_and_several_frames_share_a_message() {
        assert_eq!(decode(b"\n").unwrap(), Vec::new());
        assert_eq!(decode(b"\r\n\n").unwrap(), Vec::new());
        let frames = decode(b"\nUNSUBSCRIBE\nid:a\n\n\0\nDISCONNECT\r\nreceipt:x\r\n\r\n\0\n").unwrap();
        let commands: Vec<&str> = frames.iter().map(|f| f.command.as_str()).collect();
        assert_eq!(commands, ["UNSUBSCRIBE", "DISCONNECT"]);
        assert_eq!(frames[1].get("receipt"), Some("x"));
    }

    #[test]
    fn the_first_of_a_repeated_header_counts() {
        let f = &decode(b"SUBSCRIBE\nid:first\nid:second\n\n\0").unwrap()[0];
        assert_eq!(f.get("id"), Some("first"));
    }

    #[test]
    fn escapes_read_and_write_back_except_in_connect() {
        let f = &decode(b"SEND\ndestination:/a\\cb\\n\\\\\n\n\0").unwrap()[0];
        assert_eq!(f.get("destination"), Some("/a:b\n\\"));
        assert_eq!(decode(b"SEND\nx:\\t\n\n\0"), Err(Error::BadEscape));
        let c = &decode(b"CONNECT\nlogin:a\\cb\n\n\0").unwrap()[0];
        assert_eq!(c.get("login"), Some("a\\cb"), "CONNECT headers are never escaped");
        let out = Frame::new("ERROR").header("message", "a:b\nc").encode();
        assert_eq!(out, b"ERROR\nmessage:a\\cb\\nc\n\n\0");
        let connected = Frame::new("CONNECTED").header("version", "1.2").header("heart-beat", "10000,10000").encode();
        assert_eq!(connected, b"CONNECTED\nversion:1.2\nheart-beat:10000,10000\n\n\0");
    }

    #[test]
    fn a_body_reads_to_its_length_or_its_nul() {
        let f = &decode(b"SEND\ncontent-length:3\n\na\0b\0").unwrap()[0];
        assert_eq!(f.body, b"a\0b");
        let f = &decode(b"SEND\n\nhello\0").unwrap()[0];
        assert_eq!(f.body, b"hello");
        assert_eq!(decode(b"SEND\ncontent-length:9\n\nab\0"), Err(Error::Unterminated));
        assert_eq!(decode(b"SEND\ncontent-length:x\n\n\0"), Err(Error::BadLength));
        assert_eq!(decode(b"SEND\n\nno end"), Err(Error::Unterminated));
        assert_eq!(decode(b"SEND\nno colon\n\n\0"), Err(Error::BadHeader));
    }

    #[test]
    fn a_message_carries_its_length_and_round_trips() {
        let body = br#"{"type":"probe.ping","payload":{"nonce":"n"},"sentAt":"2026-12-15T10:00:00Z"}"#.to_vec();
        let out = Frame::new("MESSAGE")
            .header("destination", "/topic/probe")
            .header("content-type", "application/json")
            .header("subscription", "sub-0")
            .header("message-id", "m-1")
            .body(body.clone())
            .encode();
        let back = &decode(&out).unwrap()[0];
        assert_eq!(back.get("content-length"), Some(body.len().to_string().as_str()));
        assert_eq!(back.body, body);
        assert_eq!(back.get("subscription"), Some("sub-0"));
    }

    #[test]
    fn heart_beats_negotiate_as_springs_broker() {
        let server = SERVER_HEART_BEAT;
        // the app's client: 10 s both ways
        assert_eq!(
            HeartBeat::negotiate(Some("10000,10000"), server),
            HeartBeat { write_every: 10_000, silent_after: 30_000 }
        );
        // the contract client asks for none
        assert_eq!(HeartBeat::negotiate(Some("0,0"), server), HeartBeat { write_every: 0, silent_after: 0 });
        assert_eq!(HeartBeat::negotiate(None, server), HeartBeat { write_every: 0, silent_after: 0 });
        assert_eq!(HeartBeat::negotiate(Some("garbage"), server), HeartBeat { write_every: 0, silent_after: 0 });
        // the slower side wins
        assert_eq!(
            HeartBeat::negotiate(Some("25000,4000"), server),
            HeartBeat { write_every: 10_000, silent_after: 75_000 }
        );
    }
}
