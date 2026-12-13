//! Personal calendar feeds (Java's `FeedTokenService` and `IcalFeedService`, R-16, calendar.md §9).
//!
//! The secret behind a feed is 32 random bytes, given once in base64url, and kept only as the hex of their SHA-256. A
//! new secret replaces the old one, so a leaked URL stops working; a disabled account's feed answers nothing.
//!
//! The feed is what Java's biweekly 0.6.8 wrote, byte for byte but for `DTSTAMP` (the time it's written): the same
//! properties in the same order, the same escaping, and vinnie's line folding (75 characters, a space to continue,
//! runs of spaces kept on the line, surrogate pairs kept whole).

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use clubs::{Actor, spaces};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::calendars::in_range;
use crate::events::{clubs_by_id, micros};

/// Makes or replaces someone's secret and returns it: the only time it's ever shown.
pub async fn rotate(db: impl sqlx::PgExecutor<'_>, user: Uuid, now: OffsetDateTime) -> Result<String, sqlx::Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| sqlx::Error::Protocol(format!("no randomness: {e}")))?;
    let token = URL_SAFE_NO_PAD.encode(bytes);
    sqlx::query!(
        "INSERT INTO calendar.feed_tokens (user_id, token_hash, created_at) VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_at = EXCLUDED.created_at",
        user,
        hash(&token),
        micros(now)
    )
    .execute(db)
    .await?;
    Ok(token)
}

pub async fn revoke(pool: &PgPool, user: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM calendar.feed_tokens WHERE user_id = $1", user).execute(pool).await?;
    Ok(())
}

/// When someone's current feed was made, if they have one.
pub async fn created_at(pool: &PgPool, user: Uuid) -> Result<Option<OffsetDateTime>, sqlx::Error> {
    sqlx::query_scalar!("SELECT created_at FROM calendar.feed_tokens WHERE user_id = $1", user)
        .fetch_optional(pool)
        .await
}

/// Whose feed a presented secret opens, if it's current and their account is active.
pub async fn resolve(pool: &PgPool, token: &str) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT t.user_id FROM calendar.feed_tokens t JOIN identity.users u ON u.id = t.user_id
         WHERE t.token_hash = $1 AND u.status = 'ACTIVE'",
        hash(token)
    )
    .fetch_optional(pool)
    .await
}

fn hash(token: &str) -> String {
    use std::fmt::Write;
    Sha256::digest(token.as_bytes()).iter().fold(String::with_capacity(64), |mut hex, b| {
        let _ = write!(hex, "{b:02x}");
        hex
    })
}

/// The events of someone's clubs whose space they can read, from 30 days ago to 180 days ahead, cancelled ones marked
/// so. Read as a member (never with an administrator's bypass): the feed shows what they see as one.
pub async fn ics(
    conn: &mut PgConnection,
    user: Uuid,
    public_url: &str,
    now: OffsetDateTime,
) -> Result<String, sqlx::Error> {
    let actor = Actor { user, admin: false };
    let clubs: Vec<Uuid> = clubs::club_ids_of(&mut *conn, user).await?.into_iter().collect();
    let candidates = if clubs.is_empty() {
        Vec::new()
    } else {
        in_range(conn, Some(&clubs), now - Duration::days(30), now + Duration::days(180)).await?
    };
    let space_ids: Vec<Uuid> = candidates.iter().map(|e| e.space_id).collect();
    let readable = spaces::readable(conn, &space_ids, actor).await?;
    let names = clubs_by_id(conn, clubs).await?;
    // #1119 (CE-1): a meeting link goes only to people going, the host and the club's event managers.
    let ids: Vec<Uuid> = candidates.iter().map(|e| e.id).collect();
    let going: std::collections::HashSet<Uuid> = sqlx::query_scalar!(
        "SELECT event_id FROM calendar.rsvps WHERE user_id = $1 AND status = 'GOING' AND event_id = ANY($2)",
        user,
        &ids
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    let mut manages = std::collections::HashSet::new();
    for club in names.keys() {
        if clubs::has_permission(&mut *conn, *club, actor, clubs::Permission::EventManage).await? {
            manages.insert(*club);
        }
    }
    let mut ics = Ics::default();
    ics.line("BEGIN", "VCALENDAR");
    ics.line("VERSION", "2.0");
    ics.text("PRODID", "-//Clubroom//Clubroom App//EN");
    for e in candidates.iter().filter(|e| readable.contains(&e.space_id)) {
        let summary = match names.get(&e.club_id) {
            Some(club) => format!("[{}] {}", club.name, e.title),
            None => e.title.clone(),
        };
        ics.line("BEGIN", "VEVENT");
        ics.line("DTSTAMP", &stamp(now));
        ics.text("UID", &format!("{}@vclubroom", e.id));
        ics.text("SUMMARY", &summary);
        if let Some(d) = &e.description {
            ics.text("DESCRIPTION", d);
        }
        let link = (going.contains(&e.id) || e.created_by == user || manages.contains(&e.club_id))
            .then_some(e.online_url.as_ref())
            .flatten();
        if let Some(place) = e.location.as_ref().or(link) {
            ics.text("LOCATION", place);
        }
        ics.line("DTSTART", &stamp(e.starts_at));
        ics.line("DTEND", &stamp(e.ends_at));
        ics.text("URL", &format!("{public_url}/events/{}", e.id));
        if e.status == "CANCELLED" {
            ics.text("STATUS", "CANCELLED");
        }
        ics.line("END", "VEVENT");
    }
    ics.line("END", "VCALENDAR");
    Ok(ics.out)
}

/// biweekly's date-time in UTC: `20261208T180000Z`, to the second.
fn stamp(t: OffsetDateTime) -> String {
    let t = t.to_offset(time::UtcOffset::UTC);
    format!(
        "{:04}{:02}{:02}T{:02}{:02}{:02}Z",
        t.year(),
        u8::from(t.month()),
        t.day(),
        t.hour(),
        t.minute(),
        t.second()
    )
}

/// biweekly's text escaping (`\`, `,` and `;` get a backslash), then vinnie's newlines (`\r\n`, `\r` and `\n` become
/// `\n`).
fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' | ',' | ';' => {
                out.push('\\');
                out.push(c);
            }
            '\r' => {
                out.push_str("\\n");
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
            }
            '\n' => out.push_str("\\n"),
            _ => out.push(c),
        }
    }
    out
}

/// Java's `Character.isWhitespace` for one UTF-16 unit.
fn java_whitespace(unit: u16) -> bool {
    char::from_u32(u32::from(unit)).is_some_and(|c| {
        (c.is_whitespace() && !matches!(c, '\u{a0}' | '\u{2007}' | '\u{202f}' | '\u{85}'))
            || ('\u{1c}'..='\u{1f}').contains(&c)
    })
}

fn low_surrogate(unit: u16) -> bool {
    (0xDC00..=0xDFFF).contains(&unit)
}

/// The feed as vinnie's `FoldedLineWriter` writes it: each property in the chunks vinnie writes it in (its name, `:`,
/// its value, the line's end), folded with the same counts.
#[derive(Default)]
struct Ics {
    out: String,
    /// vinnie's `curLineLength`: after a fold it's 2 (the indent and the character that went to the new line).
    current: usize,
}

const LINE: usize = 75;

impl Ics {
    fn text(&mut self, name: &str, value: &str) {
        self.line(name, &escape(value));
    }

    fn line(&mut self, name: &str, value: &str) {
        self.write(name);
        self.write(":");
        self.write(value);
        self.write("\r\n");
    }

    fn write(&mut self, chunk: &str) {
        let units: Vec<u16> = chunk.encode_utf16().collect();
        let end = units.len();
        let mut start = 0;
        let mut i = 0;
        while i < end {
            let mut c = units[i];
            if c == u16::from(b'\n') {
                self.push(&units[start..=i]);
                self.current = 0;
                start = i + 1;
                i += 1;
                continue;
            }
            if c == u16::from(b'\r') {
                if i == end - 1 || units[i + 1] != u16::from(b'\n') {
                    self.push(&units[start..=i]);
                    self.current = 0;
                    start = i + 1;
                } else {
                    self.current += 1;
                }
                i += 1;
                continue;
            }
            if self.current >= LINE {
                if java_whitespace(c) {
                    while java_whitespace(c) && i < end - 1 {
                        i += 1;
                        c = units[i];
                    }
                    if i >= end - 1 {
                        break;
                    }
                }
                if low_surrogate(c) {
                    i += 1;
                    if i >= end - 1 {
                        break;
                    }
                }
                self.push(&units[start..i]);
                self.out.push_str("\r\n ");
                self.current = 2;
                start = i;
                i += 1;
                continue;
            }
            self.current += 1;
            i += 1;
        }
        self.push(&units[start..end]);
    }

    fn push(&mut self, units: &[u16]) {
        self.out.push_str(&String::from_utf16_lossy(units));
    }
}

#[cfg(test)]
mod tests {
    use time::macros::datetime;

    use super::*;

    fn folded(name: &str, value: &str) -> String {
        let mut ics = Ics::default();
        ics.text(name, value);
        ics.out
    }

    #[test]
    fn secrets_are_kept_as_the_hex_of_their_sha_256() {
        assert_eq!(hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn text_is_escaped_as_biweekly_does() {
        assert_eq!(escape("a,b;c\\d\r\ne\rf\ng"), "a\\,b\\;c\\\\d\\ne\\nf\\ng");
    }

    #[test]
    fn instants_are_utc_to_the_second() {
        assert_eq!(stamp(datetime!(2026-12-08 19:05:06.789 +01:00)), "20261208T180506Z");
    }

    #[test]
    fn short_lines_stay_whole() {
        assert_eq!(folded("SUMMARY", "Board games"), "SUMMARY:Board games\r\n");
    }

    #[test]
    fn long_lines_fold_at_75_with_a_space() {
        let value = "x".repeat(200);
        let out = folded("DESCRIPTION", &value);
        let lines: Vec<&str> = out.trim_end_matches("\r\n").split("\r\n").collect();
        assert_eq!(lines[0].len(), 75, "{lines:?}");
        assert!(lines[1..].iter().all(|l| l.starts_with(' ') && l.len() <= 75), "{lines:?}");
        assert_eq!(lines[1].len(), 75);
        assert_eq!(lines.concat().replace(' ', ""), format!("DESCRIPTION:{value}"));
    }

    #[test]
    fn spaces_at_the_fold_stay_on_the_line() {
        // "DESCRIPTION:" is 12 characters: 63 more fill the line, then three spaces, then the rest.
        let value = format!("{}   tail", "y".repeat(63));
        let out = folded("DESCRIPTION", &value);
        assert_eq!(out, format!("DESCRIPTION:{}   \r\n tail\r\n", "y".repeat(63)));
    }

    #[test]
    fn surrogate_pairs_stay_whole() {
        // The fold comes between the pair's halves: the low half stays on the first line.
        let value = format!("{}😀and more", "z".repeat(62));
        let out = folded("DESCRIPTION", &value);
        assert_eq!(out, format!("DESCRIPTION:{}😀\r\n and more\r\n", "z".repeat(62)));
    }
}
