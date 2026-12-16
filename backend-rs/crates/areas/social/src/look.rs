//! The profile look (E32-S09, ported in #1320), as Java's `ProfileLookService`: a banner, an accent from a fixed
//! palette and up to 5 links, shown as the link style says (E42-S03), seen by everyone not blocked either way.

use domain::problem::Problem;
use domain::text::{java_len, java_strip};
use platform::storage::PublicFiles;
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Error;

pub const MAX_LINKS: usize = 5;
/// Colours the app shows with enough contrast in both themes (frontend `features/profiles/accents.ts`).
pub const ACCENTS: [&str; 8] = ["duck", "signal", "violet", "pink", "coral", "teal", "green", "slate"];
pub const LINK_STYLES: [&str; 3] = ["ICON_AND_LABEL", "ICONS", "LABELS"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Link {
    pub label: Option<String>,
    pub url: Option<String>,
}

/// Java's `ProfileLook`, both ways: what's shown, and what the app saves (the banner's address is ignored then).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProfileLook {
    pub banner_media_id: Option<Uuid>,
    pub banner_url: Option<String>,
    pub accent: Option<String>,
    pub links: Option<Vec<Link>>,
    pub link_style: Option<String>,
}

impl ProfileLook {
    /// For someone who never chose: all empty.
    #[must_use]
    pub fn empty() -> Self {
        Self { links: Some(Vec::new()), link_style: Some("ICON_AND_LABEL".into()), ..Self::default() }
    }
}

fn invalid(code: &str, detail: &str) -> Error {
    Error::refused(Problem::new(400, code, detail))
}

/// `user`'s look: the same for everyone, across a block too (#677); the viewer no longer matters.
///
/// # Errors
/// The database's.
pub async fn of(
    conn: &mut PgConnection,
    files: &PublicFiles,
    _viewer: Uuid,
    user: Uuid,
) -> Result<ProfileLook, sqlx::Error> {
    // R9V-12 (U-152 A, PF-7): a profile stays as anyone sees it across a block, links and banner included
    let Some(row) = sqlx::query!(
        "SELECT banner_media_id, accent, links::text AS links, link_style FROM social.profile_looks WHERE user_id = $1",
        user
    )
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(ProfileLook::empty());
    };
    let banner_url = match row.banner_media_id {
        Some(id) => media::public_urls(&mut *conn, files, &[id]).await?.remove(&id),
        None => None,
    };
    let links: Vec<Link> = row.links.as_deref().and_then(|l| serde_json::from_str(l).ok()).unwrap_or_default();
    Ok(ProfileLook {
        banner_media_id: row.banner_media_id,
        banner_url,
        accent: row.accent,
        links: Some(links),
        link_style: Some(row.link_style),
    })
}

/// Saves my look; a link style left out keeps what's saved. A new banner is attached (mine, uploaded, a banner); the
/// links' hosts get their icons soon.
///
/// # Errors
/// Java's 400s, in its order; 422 `MEDIA_NOT_ATTACHABLE`; the database's.
pub async fn change(
    conn: &mut PgConnection,
    files: &PublicFiles,
    me: Uuid,
    look: Option<ProfileLook>,
    now: OffsetDateTime,
) -> Result<ProfileLook, Error> {
    let look = look.unwrap_or_default();
    if look.accent.as_deref().is_some_and(|a| !ACCENTS.contains(&a)) {
        return Err(invalid("PROFILE_ACCENT_INVALID", "Pick one of the accent colours."));
    }
    let mut links = Vec::new();
    for link in look.links.unwrap_or_default() {
        links.push(valid_link(&link)?);
    }
    if links.len() > MAX_LINKS {
        return Err(Error::refused(Problem::new(400, "PROFILE_TOO_MANY_LINKS", format!("Up to {MAX_LINKS} links."))));
    }
    if look.link_style.as_deref().is_some_and(|s| !LINK_STYLES.contains(&s)) {
        return Err(invalid(
            "PROFILE_LINK_STYLE_INVALID",
            "Choose how the profile shows its links: ICON_AND_LABEL, ICONS or LABELS.",
        ));
    }
    let current = sqlx::query_scalar!("SELECT banner_media_id FROM social.profile_looks WHERE user_id = $1", me)
        .fetch_optional(&mut *conn)
        .await?
        .flatten();
    if let Some(banner) = look.banner_media_id.filter(|b| Some(*b) != current) {
        media::attach(&mut *conn, &[banner], me, media::Purpose::ProfileBanner, now).await?;
    }
    let json = serde_json::to_string(&links).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
    sqlx::query!(
        "INSERT INTO social.profile_looks (user_id, banner_media_id, accent, links, link_style)
         VALUES ($1, $2, $3, $4::text::jsonb, coalesce($5, 'ICON_AND_LABEL'))
         ON CONFLICT (user_id) DO UPDATE SET banner_media_id = excluded.banner_media_id, accent = excluded.accent,
             links = excluded.links, link_style = coalesce($5, social.profile_looks.link_style)",
        me,
        look.banner_media_id,
        look.accent,
        json,
        look.link_style
    )
    .execute(&mut *conn)
    .await?;
    let hosts: Vec<String> = links.iter().filter_map(|l| l.url.as_deref().and_then(host_of)).collect();
    crate::link_icons::queue(&mut *conn, &hosts, now).await?; // E42-S04: their icons, soon
    Ok(of(conn, files, me, me).await?)
}

/// https:// only, up to 300 characters, with a label of up to 30; an address without a scheme gets https://.
///
/// # Errors
/// 400 `PROFILE_LINK_INVALID` or `PROFILE_LINK_LABEL_TOO_LONG`.
pub fn valid_link(link: &Link) -> Result<Link, Error> {
    let url = with_scheme(java_strip(link.url.as_deref().unwrap_or("")));
    let label = link.label.as_deref().map(java_strip).filter(|l| !l.is_empty()).map(str::to_owned);
    if !java_uri_with_https_host(&url) || java_len(&url) > 300 {
        return Err(invalid("PROFILE_LINK_INVALID", "Links must be https:// addresses."));
    }
    if label.as_deref().is_some_and(|l| java_len(l) > 30) {
        return Err(invalid("PROFILE_LINK_LABEL_TOO_LONG", "A link's label has up to 30 characters."));
    }
    Ok(Link { label, url: Some(url) })
}

/// `github.com/ana` → `https://github.com/ana`; anything that already names a scheme stays as typed. "host:443/x" is
/// a host and port, not a scheme (a scheme is never followed by a digit).
#[must_use]
pub fn with_scheme(url: &str) -> String {
    let has_scheme = url.find(':').is_some_and(|colon| {
        let (scheme, rest) = (&url[..colon], &url[colon + 1..]);
        let mut chars = scheme.chars();
        chars.next().is_some_and(|c| c.is_ascii_alphabetic())
            && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
            && !rest.starts_with(|c: char| c.is_ascii_digit())
    });
    if url.is_empty() || has_scheme { url.to_owned() } else { format!("https://{}", url.trim_start_matches('/')) }
}

/// What Java's `URI.create(url)` accepts with scheme `https` and a host: no spaces or characters a URI can't hold,
/// and a host made of letters, digits, dots and hyphens (Java has no host for `my_site.com`), or an IPv6 literal.
fn java_uri_with_https_host(url: &str) -> bool {
    if url.chars().any(|c| c.is_whitespace() || c.is_control() || "\"<>\\^`{|}".contains(c)) {
        return false;
    }
    let Some(rest) = url.strip_prefix("https://") else { return false };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let host = if host_port.starts_with('[') {
        host_port.split_inclusive(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    if host.starts_with('[') {
        return host.ends_with(']') && host.len() > 2;
    }
    !host.is_empty()
        && host.split('.').all(|label| {
            !label.is_empty()
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
}

/// A link's host, lower case (Java's `LinkIcons.hostOf`).
#[must_use]
pub fn host_of(url: &str) -> Option<String> {
    url::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_lowercase))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(url: &str) -> Link {
        Link { label: None, url: Some(url.into()) }
    }

    #[test]
    fn addresses_get_https_as_java_gives_it() {
        assert_eq!(with_scheme("github.com/ana"), "https://github.com/ana");
        assert_eq!(with_scheme("//github.com"), "https://github.com");
        assert_eq!(with_scheme("host:443/x"), "https://host:443/x");
        assert_eq!(with_scheme("http://x.org"), "http://x.org");
        assert_eq!(with_scheme("mailto:a@b.c"), "mailto:a@b.c");
        assert_eq!(with_scheme(""), "");
    }

    #[test]
    fn links_are_checked_as_java_checks_them() {
        assert_eq!(valid_link(&link(" github.com/ana ")).unwrap().url.as_deref(), Some("https://github.com/ana"));
        for bad in ["http://x.org", "mailto:a@b.c", "https://", "https://my_site.com", "https://a b.com", ""] {
            assert!(valid_link(&link(bad)).is_err(), "{bad}");
        }
        assert!(valid_link(&link(&format!("https://x.org/{}", "a".repeat(290)))).is_err(), "over 300");
        let long = Link { label: Some("x".repeat(31)), url: Some("x.org".into()) };
        assert!(valid_link(&long).is_err());
        let blank = Link { label: Some("  ".into()), url: Some("x.org".into()) };
        assert_eq!(valid_link(&blank).unwrap().label, None);
        assert_eq!(host_of("https://GitHub.com/ana").as_deref(), Some("github.com"));
    }
}
