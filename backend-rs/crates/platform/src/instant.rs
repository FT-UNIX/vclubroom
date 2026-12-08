//! Instants on the wire as the Java backend writes them (ARCHITECTURE.md W11): ISO-8601 in UTC with `Z`, and the
//! fraction of a second in groups of three digits, as many groups as the value needs (`…:00Z`, `….120Z`,
//! `….123400Z`). Java's `Instant.toString` and Jackson both do this.

use std::fmt::Write as _;

use serde::{Deserialize, Deserializer, Serializer};
use time::format_description::well_known::Rfc3339;
use time::{OffsetDateTime, UtcOffset};

/// `t` as Java writes it.
#[must_use]
pub fn format(t: OffsetDateTime) -> String {
    let t = t.to_offset(UtcOffset::UTC);
    let mut out = format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
        t.year(),
        u8::from(t.month()),
        t.day(),
        t.hour(),
        t.minute(),
        t.second()
    );
    let nanos = t.nanosecond();
    if nanos != 0 {
        let _ = if nanos.is_multiple_of(1_000_000) {
            write!(out, ".{:03}", nanos / 1_000_000)
        } else if nanos.is_multiple_of(1_000) {
            write!(out, ".{:06}", nanos / 1_000)
        } else {
            write!(out, ".{nanos:09}")
        };
    }
    out.push('Z');
    out
}

/// An instant a client sent: RFC 3339, with any offset.
#[must_use]
pub fn parse(text: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(text, &Rfc3339).ok()
}

/// For `#[serde(with = "platform::instant")]`.
pub fn serialize<S: Serializer>(t: &OffsetDateTime, s: S) -> Result<S::Ok, S::Error> {
    s.serialize_str(&format(*t))
}

/// For `#[serde(with = "platform::instant")]`.
pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<OffsetDateTime, D::Error> {
    let text = String::deserialize(d)?;
    parse(&text).ok_or_else(|| serde::de::Error::custom(format!("not an instant: {text:?}")))
}

/// For `#[serde(with = "platform::instant::option")]`: `null` both ways.
pub mod option {
    use super::{Deserialize, Deserializer, OffsetDateTime, Serializer, format, parse};

    #[allow(clippy::ref_option)] // serde's signature
    pub fn serialize<S: Serializer>(t: &Option<OffsetDateTime>, s: S) -> Result<S::Ok, S::Error> {
        match t {
            Some(t) => s.serialize_str(&format(*t)),
            None => s.serialize_none(),
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<OffsetDateTime>, D::Error> {
        match Option::<String>::deserialize(d)? {
            None => Ok(None),
            Some(text) => {
                parse(&text).map(Some).ok_or_else(|| serde::de::Error::custom(format!("not an instant: {text:?}")))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(nanos: i128) -> OffsetDateTime {
        OffsetDateTime::from_unix_timestamp_nanos(1_796_030_100_000_000_000 + nanos).unwrap()
    }

    #[test]
    fn digits_in_groups_of_three_as_java_writes_them() {
        assert_eq!(format(at(0)), "2026-11-30T09:15:00Z");
        assert_eq!(format(at(120_000_000)), "2026-11-30T09:15:00.120Z");
        assert_eq!(format(at(123_400_000)), "2026-11-30T09:15:00.123400Z");
        assert_eq!(format(at(123_456_000)), "2026-11-30T09:15:00.123456Z");
        assert_eq!(format(at(1)), "2026-11-30T09:15:00.000000001Z");
    }

    #[test]
    fn any_offset_reads_and_writes_as_utc() {
        assert_eq!(parse("2026-11-30T10:15:00.5+01:00").map(format).as_deref(), Some("2026-11-30T09:15:00.500Z"));
        assert_eq!(parse("tomorrow"), None);
    }
}
