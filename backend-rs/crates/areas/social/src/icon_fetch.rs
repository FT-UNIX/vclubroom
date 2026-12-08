//! Fetching a site's icon for profile links (E42-S04), as Java's `LinkIconFetcher`. Only the `media` role runs this
//! (ARCHITECTURE.md §15), through [`platform::egress`], which keeps the requests to public https sites, follows
//! redirects by hand and caps time and size: one 8 s deadline per site, 512 KiB of page, 256 KiB of icon.
//!
//! It tries the page's apple-touch-icon and icon links, then `/favicon.ico`; SVG is skipped. The bytes are only ever
//! decoded as an image ([`crate::icon_images`]), under limits.

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use platform::egress::{Egress, valid_host};
use tokio::time::Instant;
use url::Url;

pub const MAX_PAGE: usize = 512 * 1024;
pub const MAX_ICON: usize = 256 * 1024;
pub const DEADLINE: Duration = Duration::from_secs(8);
/// What the requests say they are.
pub const USER_AGENT: &str = "VirtualClubroom-LinkIcons/1.0";

/// The icon's bytes from a `data:` URL (base64 only), or None.
#[must_use]
pub fn data_url(url: &str) -> Option<Vec<u8>> {
    let (head, data) = url.split_once(',')?;
    if !head.to_ascii_lowercase().ends_with(";base64") || url.len() > MAX_ICON * 2 {
        return None;
    }
    STANDARD.decode(data.trim()).ok()
}

/// The page's icon links, best first (at most 4): apple-touch-icon (bigger, PNG), then icons by their largest size.
/// SVG is skipped.
#[must_use]
pub fn icon_links(html: &str, base: &Url) -> Vec<String> {
    let html = &html[..floor_char_boundary(html, MAX_PAGE)];
    let lower = html.to_ascii_lowercase();
    let mut found: Vec<(String, u32)> = Vec::new();
    let mut from = 0;
    while let Some(i) = lower[from..].find("<link") {
        let start = from + i;
        let after = start + "<link".len();
        from = after;
        if !lower[after..].starts_with(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/') {
            continue;
        }
        let Some(end) = html[after..].find('>') else { break };
        let tag = &html[after..after + end];
        from = after + end;
        if let Some(link) = icon_link(tag, base) {
            found.push(link);
        }
    }
    found.sort_by_key(|a| std::cmp::Reverse(a.1)); // stable: the page's order among equals
    found.into_iter().take(4).map(|(url, _)| url).collect()
}

fn floor_char_boundary(s: &str, at: usize) -> usize {
    if at >= s.len() {
        return s.len();
    }
    (0..=at).rev().find(|&i| s.is_char_boundary(i)).unwrap_or(0)
}

/// One `<link …>`'s icon URL and rank, if it's an icon worth trying.
fn icon_link(tag: &str, base: &Url) -> Option<(String, u32)> {
    let (mut rel, mut href, mut kind, mut sizes) = (String::new(), None::<String>, String::new(), String::new());
    for (name, value) in attributes(tag) {
        match name.to_ascii_lowercase().as_str() {
            "rel" => rel = value.to_ascii_lowercase(),
            "href" => href = Some(value.trim().replace("&amp;", "&")),
            "type" => kind = value.to_ascii_lowercase(),
            "sizes" => sizes = value.to_ascii_lowercase(),
            _ => {}
        }
    }
    let href = href.filter(|h| !h.is_empty())?;
    let rels: Vec<&str> = rel.split_ascii_whitespace().collect();
    let apple = rels.contains(&"apple-touch-icon") || rels.contains(&"apple-touch-icon-precomposed");
    if !(apple || rels.contains(&"icon")) || kind.contains("svg") || href.to_ascii_lowercase().ends_with(".svg") {
        return None;
    }
    let url = if href.starts_with("data:") { href } else { base.join(&href).ok()?.to_string() };
    let size = sizes
        .split_ascii_whitespace()
        .filter_map(|s| {
            let (w, h) = s.split_once('x')?;
            let digits = |t: &str| (1..=4).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_digit());
            (digits(w) && digits(h)).then(|| w.parse::<u32>().ok()).flatten()
        })
        .max()
        .unwrap_or(0);
    Some((url, if apple { 10_000 } else { 0 } + size.min(512)))
}

/// `name=value` pairs as Java's pattern finds them: a name of letters and hyphens, `=`, and a value in double or
/// single quotes or bare.
fn attributes(tag: &str) -> Vec<(String, String)> {
    let b = tag.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if !(b[i].is_ascii_alphabetic() || b[i] == b'-') {
            i += 1;
            continue;
        }
        let name_start = i;
        while i < b.len() && (b[i].is_ascii_alphabetic() || b[i] == b'-') {
            i += 1;
        }
        let name = &tag[name_start..i];
        let mut j = i;
        while j < b.len() && b[j].is_ascii_whitespace() {
            j += 1;
        }
        if j >= b.len() || b[j] != b'=' {
            continue;
        }
        j += 1;
        while j < b.len() && b[j].is_ascii_whitespace() {
            j += 1;
        }
        if j >= b.len() {
            break;
        }
        let (value, next) = if let q @ (b'"' | b'\'') = b[j] {
            let Some(end) = tag[j + 1..].find(char::from(q)) else {
                i = j + 1;
                continue;
            };
            (&tag[j + 1..j + 1 + end], j + end + 2)
        } else {
            let end = tag[j..].find(|c: char| c.is_ascii_whitespace() || c == '>').map_or(tag.len(), |e| j + e);
            (&tag[j..end], end)
        };
        out.push((name.to_owned(), value.to_owned()));
        i = next;
    }
    out
}

/// The site's icon as 32 and 64 px PNGs, or None: never an error, failures stay quiet (the app shows its generic
/// link icon).
pub async fn fetch(egress: &Egress, host: &str) -> Option<(Vec<u8>, Vec<u8>)> {
    if !valid_host(host) {
        return None;
    }
    let deadline = Instant::now() + DEADLINE;
    let root = Url::parse(&format!("https://{host}/")).ok()?;
    let mut candidates = Vec::new();
    if let Some(page) = egress.get(root.clone(), MAX_PAGE, "text/html", deadline).await {
        candidates.extend(icon_links(&String::from_utf8_lossy(&page.body), &page.url));
    }
    candidates.push(root.join("/favicon.ico").ok()?.to_string());
    let mut seen = std::collections::HashSet::new();
    for candidate in candidates.into_iter().filter(|c| seen.insert(c.clone())) {
        let bytes = if candidate.starts_with("data:") {
            data_url(&candidate)
        } else {
            let url = Url::parse(&candidate).ok()?;
            egress.get(url, MAX_ICON, "image/*", deadline).await.map(|p| p.body)
        };
        if let Some(icon) = bytes.as_deref().and_then(crate::icon_images::normalise) {
            return Some(icon);
        }
        if Instant::now() >= deadline {
            break;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icon_links_are_ranked_as_java_does() {
        let base = Url::parse("https://example.com/blog/").unwrap();
        let html = r#"<html><head>
            <LINK rel="icon" href="/small.png" sizes="16x16">
            <link rel='shortcut icon' href=favicon.png sizes="32x32 64x64">
            <link rel="icon" type="image/svg+xml" href="/icon.svg">
            <link rel="icon" href="/vector.SVG">
            <link rel="apple-touch-icon" href="/apple.png?a=1&amp;b=2">
            <link rel="stylesheet" href="/site.css">
            <linkx rel="icon" href="/not-a-link.png">
            <link rel="icon" href="data:image/png;base64,iVBORw0KGgo=">
        </head></html>"#;
        assert_eq!(
            icon_links(html, &base),
            [
                "https://example.com/apple.png?a=1&b=2",
                "https://example.com/blog/favicon.png",
                "https://example.com/small.png",
                "data:image/png;base64,iVBORw0KGgo=",
            ]
        );
    }

    #[test]
    fn data_urls_are_base64_only() {
        assert_eq!(data_url("data:image/png;base64,AQID"), Some(vec![1, 2, 3]));
        assert_eq!(data_url("data:image/png,raw"), None);
        assert_eq!(data_url("data:image/png;base64,***"), None);
    }
}
