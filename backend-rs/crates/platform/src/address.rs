//! A request's address as it's kept for counting limits (#1546; Java's `AddressHasher` and `ClientAddress`): an HMAC
//! under a key derived from the server's secret (`APP_TWO_FACTOR_KEY`), never the address itself. IPv6 is taken by
//! its /64, the block one subscriber gets, so one client can't step around a per-address limit by changing the last
//! 64 bits. The derivation is Java's to the byte, so rows either backend wrote count together.

use std::net::IpAddr;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

/// What the secret is turned into the hashing key with (Java's, unchanged: changing it resets every count).
const PURPOSE: &[u8] = b"clubroom request-address v1";

/// Hashes addresses under one key.
#[derive(Clone)]
pub struct AddressHasher {
    key: [u8; 32],
}

impl std::fmt::Debug for AddressHasher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AddressHasher(…)")
    }
}

impl AddressHasher {
    /// From the server's secret (`APP_TWO_FACTOR_KEY`, trimmed). Without one (development), a key made now: counts
    /// then reset with each restart, as in Java.
    #[must_use]
    pub fn new(secret: Option<&str>) -> Self {
        let base: Vec<u8> = if let Some(secret) = secret.map(str::trim).filter(|s| !s.is_empty()) {
            secret.as_bytes().to_vec()
        } else {
            tracing::warn!(
                "APP_TWO_FACTOR_KEY is not set: request addresses are hashed with a key that changes at each start"
            );
            uuid::Uuid::new_v4().as_bytes().iter().chain(uuid::Uuid::new_v4().as_bytes()).copied().collect()
        };
        Self { key: hmac(&base, PURPOSE) }
    }

    /// The kept form of an address: base64url without padding, 43 characters.
    #[must_use]
    pub fn hash(&self, address: IpAddr) -> String {
        URL_SAFE_NO_PAD.encode(hmac(&self.key, key(address).as_bytes()))
    }
}

/// Java's `ClientAddress.key`: IPv4 as it's written (an IPv4-mapped IPv6 address too, as Java reads it), IPv6 as its
/// /64 in Java's lower-case hexadecimal groups without leading zeros: `2001:db8:1:2::/64`.
#[must_use]
pub fn key(address: IpAddr) -> String {
    match address.to_canonical() {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => {
            let s = v6.segments();
            format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
        }
    }
}

fn hmac(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(key).expect("HMAC takes a key of any length");
    mac.update(data);
    mac.finalize().into_bytes().into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_are_javas() {
        // Computed by Java's AddressHasher steps (javax.crypto HmacSHA256, Base64 URL encoder without padding), with
        // the secret " test-two-factor-secret \n" (stripped, as Java does).
        let hasher = AddressHasher::new(Some(" test-two-factor-secret \n"));
        assert_eq!(hasher.hash("203.0.113.7".parse().unwrap()), "nqeHDiMxiF0GgXhHdu4mOocOrdgIfzs6tEkOKO14qUM");
        assert_eq!(
            hasher.hash("2001:db8:1:2:aa:bb:cc:dd".parse().unwrap()),
            "Nags6UBQ9LQFsGotH4WsjjtswHUL9K31hza5C7q0YOs"
        );
    }

    #[test]
    fn ipv6_counts_by_its_64() {
        assert_eq!(key("2001:0db8:0001:0002:ffff:1:2:3".parse().unwrap()), "2001:db8:1:2::/64");
        assert_eq!(key("::1".parse().unwrap()), "0:0:0:0::/64");
        assert_eq!(key("::ffff:203.0.113.7".parse().unwrap()), "203.0.113.7", "mapped IPv4 is IPv4");
        assert_eq!(key("203.0.113.7".parse().unwrap()), "203.0.113.7");
    }

    #[test]
    fn without_a_secret_each_start_has_its_own_key() {
        let a = AddressHasher::new(None);
        let b = AddressHasher::new(Some("  "));
        let ip: IpAddr = "203.0.113.7".parse().unwrap();
        assert_ne!(a.hash(ip), b.hash(ip));
        assert_eq!(a.hash(ip).len(), 43);
    }
}
