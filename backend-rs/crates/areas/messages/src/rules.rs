//! The rules that need no database: what a message, a name or a description may be, mentions, and the key of a
//! two-person conversation. Lengths and blanks are Java's (UTF-16 units; `Character.isWhitespace`), because clients and
//! stored rows were made under them.

use std::collections::HashMap;

use domain::text::{java_len, java_strip};
use uuid::Uuid;

use crate::Refusal;

/// A message's longest body (`conversation.messages.body varchar(4000)`).
pub const MAX_BODY: usize = 4000;
/// A group's longest name.
pub const MAX_TITLE: usize = 80;
/// A group's longest description.
pub const MAX_DESCRIPTION: usize = 200;
/// A quoted message's preview length, with the ellipsis.
pub const REPLY_PREVIEW: usize = 140;

/// A message's text: stripped, 1 to [`MAX_BODY`] units.
pub fn body(text: Option<&str>) -> Result<String, Refusal> {
    let clean = java_strip(text.unwrap_or(""));
    if clean.is_empty() || java_len(clean) > MAX_BODY {
        return Err(Refusal::BodyInvalid);
    }
    Ok(clean.to_owned())
}

/// A group's name: blank is none; at most [`MAX_TITLE`] units.
pub fn title(text: Option<&str>) -> Result<Option<String>, Refusal> {
    optional(text, MAX_TITLE, Refusal::TitleInvalid)
}

/// A group's description: blank is none; at most [`MAX_DESCRIPTION`] units.
pub fn description(text: Option<&str>) -> Result<Option<String>, Refusal> {
    optional(text, MAX_DESCRIPTION, Refusal::DescriptionInvalid)
}

fn optional(text: Option<&str>, max: usize, too_long: Refusal) -> Result<Option<String>, Refusal> {
    let clean = java_strip(text.unwrap_or(""));
    if clean.is_empty() {
        return Ok(None);
    }
    if java_len(clean) > max {
        return Err(too_long);
    }
    Ok(Some(clean.to_owned()))
}

/// The key of the one conversation between two people: their ids in order, `smaller:larger`.
#[must_use]
pub fn direct_key(a: Uuid, b: Uuid) -> String {
    let (a, b) = (a.to_string(), b.to_string());
    if a <= b { format!("{a}:{b}") } else { format!("{b}:{a}") }
}

/// The people a text mentions (`<@uuid>`, lowercase hex), in order, each once.
#[must_use]
pub fn mentions(text: &str) -> Vec<Uuid> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("<@") {
        let after = &rest[start + 2..];
        if let Some(id) = after.get(..36).filter(|s| after[36..].starts_with('>') && is_lower_uuid(s)) {
            if let Ok(id) = Uuid::parse_str(id)
                && !found.contains(&id)
            {
                found.push(id);
            }
            rest = &after[37..];
        } else {
            rest = after;
        }
    }
    found
}

fn is_lower_uuid(s: &str) -> bool {
    s.len() == 36
        && s.char_indices().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => matches!(c, '0'..='9' | 'a'..='f'),
        })
}

/// A text with its mentions as `@login` (`@someone` for anyone unknown), for previews.
#[must_use]
pub fn plain<S: std::hash::BuildHasher>(text: &str, logins: &HashMap<Uuid, String, S>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("<@") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        if let Some(id) = after.get(..36).filter(|s| after[36..].starts_with('>') && is_lower_uuid(s)) {
            let login = Uuid::parse_str(id).ok().and_then(|id| logins.get(&id));
            out.push('@');
            out.push_str(login.map_or("someone", String::as_str));
            rest = &after[37..];
        } else {
            out.push_str("<@");
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

/// At most `max` UTF-16 units: the first `max - 1` and an ellipsis when longer (as Java cuts it).
#[must_use]
pub fn preview(text: &str, max: usize) -> String {
    if java_len(text) <= max {
        return text.to_owned();
    }
    let mut out = String::new();
    let mut units = 0;
    for c in text.chars() {
        if units + c.len_utf16() > max - 1 {
            break;
        }
        units += c.len_utf16();
        out.push(c);
    }
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const ADA: &str = "0e2bd9f0-1c2f-4a3d-9b1e-1234567890ab";

    #[test]
    fn bodies_names_and_descriptions_are_measured_as_java_does() {
        assert_eq!(body(Some("  hi  ")).unwrap(), "hi");
        assert_eq!(body(Some(" ")), Err(Refusal::BodyInvalid));
        assert_eq!(body(None), Err(Refusal::BodyInvalid));
        assert_eq!(body(Some(&"😀".repeat(2000))).unwrap().chars().count(), 2000, "4000 units");
        assert_eq!(body(Some(&"😀".repeat(2001))), Err(Refusal::BodyInvalid));
        assert_eq!(title(Some("  ")), Ok(None));
        assert_eq!(title(Some(&"x".repeat(81))), Err(Refusal::TitleInvalid));
        assert_eq!(description(Some(&"x".repeat(201))), Err(Refusal::DescriptionInvalid));
        assert_eq!(description(Some(" Trips ")), Ok(Some("Trips".into())));
    }

    #[test]
    fn a_pair_has_one_key_whichever_starts() {
        let (a, b) = (Uuid::from_u128(1), Uuid::from_u128(2));
        assert_eq!(direct_key(a, b), direct_key(b, a));
        assert!(direct_key(a, b).starts_with(&a.to_string()));
    }

    #[test]
    fn mentions_are_lowercase_tokens_in_order_once() {
        let ada = Uuid::parse_str(ADA).unwrap();
        let text = format!("hi <@{ADA}> and <@{ADA}> and <@{}>", ADA.to_uppercase());
        assert_eq!(mentions(&text), vec![ada]);
        assert_eq!(mentions("<@not-a-uuid> <@"), Vec::<Uuid>::new());
        let logins = HashMap::from([(ada, "ada".to_owned())]);
        let other = "11111111-1111-1111-1111-111111111111";
        assert_eq!(plain(&format!("hi <@{ADA}>, <@{other}>!"), &logins), "hi @ada, @someone!");
        assert_eq!(plain("a <@ b", &logins), "a <@ b");
    }

    #[test]
    fn previews_cut_with_an_ellipsis_in_utf16_units() {
        assert_eq!(preview("short", 140), "short");
        let long = "x".repeat(141);
        assert_eq!(java_len(&preview(&long, 140)), 140);
        assert!(preview(&long, 140).ends_with('…'));
        assert_eq!(preview(&"😀".repeat(100), 140).chars().filter(|c| *c == '😀').count(), 69, "never half a pair");
    }
}
