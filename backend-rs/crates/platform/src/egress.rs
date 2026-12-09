//! The way out to the internet (ARCHITECTURE.md §15): only the `media` role's network has one, and only through this
//! client, built for fetching from sites anyone can name (link icons, E42-S04), as Java's `LinkIconFetcher`:
//!
//! - https on port 443 only, a host name (never an IP literal), no user info;
//! - every address the name resolves to must be public ([`is_public`]), and the connection goes to exactly those
//!   addresses: the check and the connect use one lookup, so the answer can't change in between (DNS rebinding);
//! - redirects followed by hand, 3 at most, each checked again;
//! - a deadline for all of it, body included (a server dribbling bytes can't hold the caller), and a cap on what's
//!   read.
//!
//! Areas never hold an HTTP client of their own (`server/tests/roles.rs`); they get this one.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use tokio::time::Instant;
use url::Url;

const MAX_REDIRECTS: usize = 3;

/// A host name as Java's link icons take it: lower case labels of letters, digits and inner hyphens, at least two, the
/// last starting with a letter, 253 characters at most. Never an IP address.
#[must_use]
pub fn valid_host(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 {
        return false;
    }
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2 {
        return false;
    }
    let label_ok = |l: &str| {
        let b = l.as_bytes();
        !b.is_empty()
            && b.len() <= 63
            && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
            && b[0] != b'-'
            && b[b.len() - 1] != b'-'
    };
    let last = labels[labels.len() - 1];
    labels.iter().all(|l| label_ok(l)) && last.len() >= 2 && last.as_bytes()[0].is_ascii_lowercase()
}

/// Whether an address is on the public internet: not loopback, private, link-local, shared (CGNAT), multicast,
/// documentation, benchmarking, reserved, or an IPv6 form that hides an IPv4 address (mapped, NAT64, 6to4, Teredo).
/// For IPv6 only global unicast (`2000::/3`) passes.
#[must_use]
pub fn is_public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(v4) => public_v4(v4),
        IpAddr::V6(v6) => public_v6(v6),
    }
}

fn public_v4(a: Ipv4Addr) -> bool {
    let [a0, a1, a2, _] = a.octets();
    let refused = a0 == 0                                   // 0.0.0.0/8 "this network"
        || a0 == 10                                         // 10/8 private
        || a0 == 127                                        // loopback
        || (a0 == 100 && (64..=127).contains(&a1))          // 100.64/10 shared (CGNAT)
        || (a0 == 169 && a1 == 254)                         // link-local
        || (a0 == 172 && (16..=31).contains(&a1))           // 172.16/12 private
        || (a0 == 192 && a1 == 0 && a2 == 0)                // 192.0.0/24 protocol assignments
        || (a0 == 192 && a1 == 0 && a2 == 2)                // TEST-NET-1
        || (a0 == 192 && a1 == 88 && a2 == 99)              // 6to4 relay anycast
        || (a0 == 192 && a1 == 168)                         // 192.168/16 private
        || (a0 == 198 && (a1 == 18 || a1 == 19))            // 198.18/15 benchmarking
        || (a0 == 198 && a1 == 51 && a2 == 100)             // TEST-NET-2
        || (a0 == 203 && a1 == 0 && a2 == 113)              // TEST-NET-3
        || a0 >= 224; // multicast 224/4, reserved 240/4, broadcast
    !refused
}

fn public_v6(a: Ipv6Addr) -> bool {
    let s = a.segments();
    if let Some(v4) = a.to_ipv4_mapped() {
        return public_v4(v4); // ::ffff:a.b.c.d: judge the IPv4 address
    }
    let refused = (s[0] & 0xe000) != 0x2000                 // only global unicast 2000::/3 (so no ::, ::1, fc00::/7, fe80::/10, ff00::/8)
        || (s[0] == 0x2001 && s[1] == 0x0db8)               // 2001:db8::/32 documentation
        || (s[0] == 0x2001 && s[1] == 0)                    // 2001::/32 Teredo
        || s[0] == 0x2002                                   // 2002::/16 6to4
        || (s[0] == 0x2001 && s[1] < 0x0200); // 2001::/23 IETF protocol assignments
    // NAT64 (64:ff9b::/96, 64:ff9b:1::/48) is outside 2000::/3 already; named for the reader.
    !refused
}

/// The resolver the client connects with: a name whose addresses aren't all public resolves to nothing, so there's
/// no connection at all. IPv6 addresses with a zone (scope) id are refused too.
#[derive(Debug, Clone, Copy, Default)]
pub struct PublicOnly;

impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let host = name.as_str().to_owned();
            let found: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 443)).await?.collect();
            if found.is_empty() || !found.iter().all(public_socket) {
                return Err(format!("{host} isn't (only) on the public internet").into());
            }
            let addrs: Addrs = Box::new(found.into_iter());
            Ok(addrs)
        })
    }
}

fn public_socket(address: &SocketAddr) -> bool {
    match address {
        SocketAddr::V4(v4) => public_v4(*v4.ip()),
        SocketAddr::V6(v6) => v6.scope_id() == 0 && public_v6(*v6.ip()),
    }
}

/// The guarded client: no redirects of its own, the public-only resolver, Mozilla's roots (the image has no CA store).
#[derive(Debug, Clone)]
pub struct Egress {
    http: reqwest::Client,
}

impl Egress {
    /// # Errors
    /// The TLS configuration can't be built.
    pub fn new(user_agent: &str) -> Result<Self, String> {
        Ok(Self { http: client(user_agent)? })
    }

    /// GETs `url`, following up to 3 redirects each checked again ([`allowed`]), all within `deadline` and reading at
    /// most `max` bytes. None for anything but a 200 in time and under the cap.
    pub async fn get(&self, url: Url, max: usize, accept: &str, deadline: Instant) -> Option<Page> {
        get(&self.http, url, max, accept, deadline).await
    }
}

fn client(user_agent: &str) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .use_preconfigured_tls(crate::tls::config()?)
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(Arc::new(PublicOnly))
        .connect_timeout(Duration::from_secs(4))
        .user_agent(user_agent)
        .no_proxy()
        .build()
        .map_err(|e| e.to_string())
}

/// Whether a URL may be fetched at all, before any lookup: https, port 443, a valid host name, no user info.
#[must_use]
pub fn allowed(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none_or(|p| p == 443)
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(valid_host)
}

/// The push services a browser's subscription may point at (E46-S01): Google's (Chrome, Android), Mozilla's,
/// Apple's (Safari) and Microsoft's (Edge, `wns2-*.notify.windows.com`). A subscription anywhere else is refused, so
/// push can't be turned into a way to POST to any site.
const PUSH_HOSTS: &[&str] = &["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
const PUSH_HOST_SUFFIXES: &[&str] = &[".notify.windows.com", ".push.apple.com"];

/// Whether a push subscription's endpoint is one we send to: [`allowed`], and a known push service's host.
#[must_use]
pub fn push_allowed(url: &Url) -> bool {
    allowed(url)
        && url.host_str().is_some_and(|host| {
            let host = host.to_ascii_lowercase();
            PUSH_HOSTS.contains(&host.as_str()) || PUSH_HOST_SUFFIXES.iter().any(|s| host.ends_with(s))
        })
}

/// What a push service answered: its status, and `Retry-After` in seconds when it asked for a wait.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PushAnswer {
    pub status: u16,
    pub retry_after: Option<u64>,
}

/// The way out for push (E46-S01): POST only, to [`push_allowed`] endpoints, through the same public-only resolver,
/// no redirects, 10 seconds for all of it. The body is already encrypted for the device.
#[derive(Debug, Clone)]
pub struct PushClient {
    http: reqwest::Client,
}

impl PushClient {
    /// # Errors
    /// The TLS configuration can't be built.
    pub fn new(user_agent: &str) -> Result<Self, String> {
        Ok(Self { http: client(user_agent)? })
    }

    /// Posts an encrypted push.
    ///
    /// # Errors
    /// The endpoint isn't a push service's, or no answer came in time (the step and the reason, never a body).
    pub async fn post(&self, url: &Url, headers: &[(&str, String)], body: Vec<u8>) -> Result<PushAnswer, String> {
        if !push_allowed(url) {
            return Err("not a push service".to_owned());
        }
        let mut request = self.http.post(url.clone()).timeout(Duration::from_secs(10)).body(body);
        for (name, value) in headers {
            request = request.header(*name, value);
        }
        let answer = request.send().await.map_err(|e| {
            if e.is_timeout() {
                "timed out".to_owned()
            } else if e.is_connect() {
                "couldn't connect".to_owned()
            } else {
                "the request failed".to_owned()
            }
        })?;
        let retry_after = answer
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<u64>().ok());
        Ok(PushAnswer { status: answer.status().as_u16(), retry_after })
    }
}

/// A page or an icon: the URL it finally came from, and its bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub url: Url,
    pub body: Vec<u8>,
}

async fn get(client: &reqwest::Client, url: Url, max: usize, accept: &str, deadline: Instant) -> Option<Page> {
    tokio::time::timeout_at(deadline, async {
        let mut current = url;
        for _ in 0..=MAX_REDIRECTS {
            if !allowed(&current) {
                return None;
            }
            let mut answer = client
                .get(current.clone())
                .header("accept", accept)
                .timeout(Duration::from_secs(6))
                .send()
                .await
                .ok()?;
            let status = answer.status().as_u16();
            if (300..400).contains(&status) {
                let location = answer.headers().get("location")?.to_str().ok()?.trim().to_owned();
                current = current.join(&location).ok()?;
                continue;
            }
            if status != 200 {
                return None;
            }
            if answer.content_length().is_some_and(|l| l > max as u64) {
                return None;
            }
            let mut body = Vec::new();
            while let Some(chunk) = answer.chunk().await.ok()? {
                if body.len() + chunk.len() > max {
                    return None;
                }
                body.extend_from_slice(&chunk);
            }
            return Some(Page { url: current, body });
        }
        None
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_push_services_receive_pushes() {
        for (url, ok) in [
            ("https://fcm.googleapis.com/fcm/send/abc", true),
            ("https://updates.push.services.mozilla.com/wpush/v2/abc", true),
            ("https://web.push.apple.com/QGv", true),
            ("https://wns2-par02p.notify.windows.com/w/?token=x", true),
            ("https://FCM.googleapis.com/fcm/send/abc", true),
            ("http://fcm.googleapis.com/fcm/send/abc", false),
            ("https://fcm.googleapis.com:8443/x", false),
            ("https://evilnotify.windows.com/x", false),
            ("https://notify.windows.com.evil.example/x", false),
            ("https://example.com/x", false),
            ("https://user@fcm.googleapis.com/x", false),
            ("https://10.0.0.1/x", false),
        ] {
            assert_eq!(push_allowed(&Url::parse(url).unwrap()), ok, "{url}");
        }
    }

    #[test]
    fn only_public_addresses_pass() {
        let cases: &[(&str, bool)] = &[
            ("8.8.8.8", true),
            ("1.1.1.1", true),
            ("0.0.0.0", false),
            ("0.1.2.3", false),
            ("10.1.2.3", false),
            ("100.64.0.1", false),
            ("100.127.255.254", false),
            ("100.128.0.1", true),
            ("127.0.0.1", false),
            ("169.254.169.254", false),
            ("172.16.0.1", false),
            ("172.31.255.255", false),
            ("172.32.0.1", true),
            ("192.0.0.8", false),
            ("192.0.2.1", false),
            ("192.88.99.1", false),
            ("192.168.1.1", false),
            ("198.18.0.1", false),
            ("198.19.255.255", false),
            ("198.51.100.7", false),
            ("203.0.113.9", false),
            ("224.0.0.1", false),
            ("240.0.0.1", false),
            ("255.255.255.255", false),
            ("2606:4700:4700::1111", true),
            ("2a00:1450:4001:80b::200e", true),
            ("::", false),
            ("::1", false),
            ("::ffff:127.0.0.1", false),
            ("::ffff:10.0.0.1", false),
            ("::ffff:8.8.8.8", true),
            ("64:ff9b::a00:1", false),
            ("64:ff9b:1::1", false),
            ("2001:db8::1", false),
            ("2001::1", false),
            ("2001:0:4136:e378::1", false),
            ("2002:c0a8:101::1", false),
            ("fc00::1", false),
            ("fd12:3456::1", false),
            ("fe80::1", false),
            ("ff02::1", false),
        ];
        for (text, public) in cases {
            let address: IpAddr = text.parse().unwrap();
            assert_eq!(is_public(address), *public, "{text}");
        }
    }

    #[test]
    fn scoped_ipv6_addresses_are_refused() {
        let global: Ipv6Addr = "2606:4700:4700::1111".parse().unwrap();
        assert!(public_socket(&SocketAddr::V6(std::net::SocketAddrV6::new(global, 443, 0, 0))));
        assert!(!public_socket(&SocketAddr::V6(std::net::SocketAddrV6::new(global, 443, 0, 3))), "a zone id");
    }

    #[test]
    fn only_https_on_443_to_a_host_name() {
        let cases: &[(&str, bool)] = &[
            ("https://github.com/", true),
            ("https://github.com:443/x", true),
            ("http://github.com/", false),
            ("https://github.com:8443/", false),
            ("https://user:pw@github.com/", false),
            ("https://127.0.0.1/", false),
            ("https://[::1]/", false),
            ("https://[fe80::1%25eth0]/", false),
            ("https://localhost/", false),
            ("https://intranet/", false),
            ("https://example.123/", false),
            ("ftp://github.com/", false),
            ("file:///etc/passwd", false),
        ];
        for (text, ok) in cases {
            let url = Url::parse(text);
            assert_eq!(url.is_ok_and(|u| allowed(&u)), *ok, "{text}");
        }
    }

    #[test]
    fn host_names_are_java_s() {
        for good in ["github.com", "a.b.c.example", "xn--bcher-kva.example", "42.fr", "sr.ht"] {
            assert!(valid_host(good), "{good}");
        }
        for bad in
            ["", "com", "GitHub.com", "-a.com", "a-.com", "a..com", "a.c", "a.1com", "a_b.com", &"a.".repeat(130)]
        {
            assert!(!valid_host(bad), "{bad}");
        }
    }

    #[tokio::test]
    async fn a_name_that_resolves_to_a_private_address_resolves_to_nothing() {
        let name: Name = "localhost".parse().unwrap();
        assert!(PublicOnly.resolve(name).await.is_err());
    }
}
