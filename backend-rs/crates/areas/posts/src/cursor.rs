//! Java's `TimeCursor`: base64url, without padding, of `<instant>|<id>`. A Java cursor works here and the other way
//! round, so a page opened before the switch goes on after it.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use time::OffsetDateTime;
use time::macros::datetime;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cursor {
    pub at: OffsetDateTime,
    pub id: Uuid,
}

impl Cursor {
    /// "Newer than any post": where a newest-first page starts (PostgreSQL can't store Java's `Instant.MAX`).
    pub const NEWEST: Self = Self { at: datetime!(9999-12-31 23:59:59 UTC), id: Uuid::max() };
    /// "Older than any comment": where an oldest-first page starts.
    pub const OLDEST: Self = Self { at: OffsetDateTime::UNIX_EPOCH, id: Uuid::nil() };

    #[must_use]
    pub fn encode(self) -> String {
        URL_SAFE_NO_PAD.encode(format!("{}|{}", platform::instant::format(self.at), self.id))
    }

    #[must_use]
    pub fn decode(token: &str) -> Option<Self> {
        let raw = String::from_utf8(URL_SAFE_NO_PAD.decode(token.trim_end_matches('=')).ok()?).ok()?;
        let (at, id) = raw.split_once('|')?;
        Some(Self { at: platform::instant::parse(at)?, id: Uuid::parse_str(id).ok()? })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursors_are_java_s() {
        let id = Uuid::parse_str("0190f0e4-0000-7000-8000-000000000001").unwrap();
        let cursor = Cursor { at: datetime!(2026-12-08 10:00:00.1234 UTC), id };
        let token = cursor.encode();
        assert_eq!(
            String::from_utf8(URL_SAFE_NO_PAD.decode(&token).unwrap()).unwrap(),
            "2026-12-08T10:00:00.123400Z|0190f0e4-0000-7000-8000-000000000001"
        );
        assert_eq!(Cursor::decode(&token), Some(cursor));
        assert_eq!(Cursor::decode("not a cursor"), None);
    }
}
