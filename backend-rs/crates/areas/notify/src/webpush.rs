//! Web Push's two pieces of crypto (E46-S01): the message is encrypted for the device (RFC 8291, aes128gcm, by the
//! `web-push-native` crate on `RustCrypto`), and the request is signed with our VAPID key (RFC 8292: an ES256 JWT for
//! the push service's origin, signed here with p256). See ARCHITECTURE.md §15 for why this crate and not another.
//!
//! The VAPID key is `PUSH_VAPID_KEY`: 32 bytes as hex, generated once by deploy.sh's `ensure_secret` and never
//! changed, since every browser's subscription is bound to its public half. Without it, push is off.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use serde_json::json;
use time::OffsetDateTime;
use url::Url;

/// How long a VAPID token is good for (RFC 8292 allows up to 24 hours).
const TOKEN_HOURS: i64 = 12;

/// The server's VAPID key pair, and who to contact about it (the JWT's `sub`).
#[derive(Clone)]
pub struct Vapid {
    key: SigningKey,
    /// The public key as browsers want it: the uncompressed point, base64url without padding.
    pub public_key: String,
    subject: String,
}

impl std::fmt::Debug for Vapid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Vapid")
            .field("public_key", &self.public_key)
            .field("subject", &self.subject)
            .finish_non_exhaustive()
    }
}

impl Vapid {
    /// `PUSH_VAPID_KEY` (64 hex digits) and a contact: the address in `MAIL_FROM`, else `APP_PUBLIC_URL`. None
    /// without a key: push is off.
    ///
    /// # Errors
    /// A key that isn't 32 bytes of hex, or isn't a valid P-256 scalar (a random value almost never is invalid).
    /// The message never includes the key.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Option<Self>, String> {
        let Some(hex) = var("PUSH_VAPID_KEY").filter(|v| !v.trim().is_empty()) else { return Ok(None) };
        let bytes = decode_hex(hex.trim()).ok_or("PUSH_VAPID_KEY isn't 32 bytes as hex")?;
        let key = SigningKey::from_slice(&bytes).map_err(|_| "PUSH_VAPID_KEY isn't a valid P-256 key".to_owned())?;
        let subject = var("MAIL_FROM")
            .and_then(|from| address_in(&from))
            .map(|address| format!("mailto:{address}"))
            .or_else(|| var("APP_PUBLIC_URL").filter(|u| u.starts_with("https://")))
            .unwrap_or_else(|| "mailto:no-reply@localhost".to_owned());
        Ok(Some(Self::new(key, subject)))
    }

    fn new(key: SigningKey, subject: String) -> Self {
        let point = key.verifying_key().to_sec1_point(false);
        Self { public_key: URL_SAFE_NO_PAD.encode(point.as_bytes()), key, subject }
    }

    /// The `Authorization` header for a push to this endpoint: `vapid t=<JWT>, k=<public key>`.
    #[must_use]
    pub fn authorization(&self, endpoint: &Url, now: OffsetDateTime) -> String {
        format!("vapid t={}, k={}", self.token(&origin(endpoint), now), self.public_key)
    }

    fn token(&self, audience: &str, now: OffsetDateTime) -> String {
        let header = URL_SAFE_NO_PAD.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
        let claims = json!({
            "aud": audience,
            "exp": (now + time::Duration::hours(TOKEN_HOURS)).unix_timestamp(),
            "sub": self.subject,
        });
        let claims = URL_SAFE_NO_PAD.encode(claims.to_string());
        let signing_input = format!("{header}.{claims}");
        let signature: Signature = self.key.sign(signing_input.as_bytes());
        format!("{signing_input}.{}", URL_SAFE_NO_PAD.encode(signature.to_bytes()))
    }
}

/// `scheme://host[:port]`, what the JWT's `aud` must be.
fn origin(endpoint: &Url) -> String {
    endpoint.origin().ascii_serialization()
}

fn decode_hex(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64 || !text.is_ascii() {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

/// The address in `Name <address>` or a bare address.
fn address_in(from: &str) -> Option<String> {
    let address = match (from.rfind('<'), from.rfind('>')) {
        (Some(start), Some(end)) if start < end => &from[start + 1..end],
        _ => from,
    };
    let address = address.trim();
    address.contains('@').then(|| address.to_owned())
}

/// A device's keys, from its subscription: the P-256 public key (65 bytes, uncompressed) and the 16-byte secret.
#[derive(Debug, Clone)]
pub struct DeviceKeys {
    public: p256::PublicKey,
    auth: [u8; 16],
}

impl DeviceKeys {
    /// From the subscription's base64url `p256dh` and `auth`; None when they aren't a P-256 point and 16 bytes.
    #[must_use]
    pub fn parse(p256dh: &str, auth: &str) -> Option<Self> {
        let point = URL_SAFE_NO_PAD.decode(p256dh.trim_end_matches('=')).ok()?;
        let auth = URL_SAFE_NO_PAD.decode(auth.trim_end_matches('=')).ok()?;
        if point.len() != 65 || point[0] != 4 {
            return None;
        }
        Some(Self { public: p256::PublicKey::from_sec1_bytes(&point).ok()?, auth: auth.try_into().ok()? })
    }

    /// The message encrypted for this device: the whole aes128gcm body (RFC 8188's header, then one record).
    ///
    /// # Errors
    /// The message is too long for one record (push payloads stay far below that).
    pub fn encrypt(&self, message: &[u8]) -> Result<Vec<u8>, String> {
        web_push_native::encrypt(message.to_vec(), &self.public, &self.auth).map_err(|_| "couldn't encrypt".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::VerifyingKey;
    use p256::ecdsa::signature::Verifier;

    fn vapid() -> Vapid {
        let hex = "f4b0f3a0b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5";
        let var = |k: &str| match k {
            "PUSH_VAPID_KEY" => Some(hex.to_owned()),
            "MAIL_FROM" => Some("Clubroom <no-reply@club.example>".to_owned()),
            _ => None,
        };
        Vapid::from_vars(var).unwrap().unwrap()
    }

    #[test]
    fn the_vapid_token_is_es256_for_the_push_service_s_origin() {
        let vapid = vapid();
        let endpoint = Url::parse("https://fcm.googleapis.com/fcm/send/abc:def").unwrap();
        let now = time::macros::datetime!(2026-12-09 10:00 UTC);
        let header = vapid.authorization(&endpoint, now);
        let (token, key) = header.strip_prefix("vapid t=").unwrap().split_once(", k=").unwrap();
        assert_eq!(key, vapid.public_key);
        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 3);
        let claims: serde_json::Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
        assert_eq!(claims["aud"], "https://fcm.googleapis.com");
        assert_eq!(claims["sub"], "mailto:no-reply@club.example");
        assert_eq!(claims["exp"], (now + time::Duration::hours(12)).unix_timestamp());
        // Verified with the public key as a push service would.
        let public = VerifyingKey::from_sec1_bytes(&URL_SAFE_NO_PAD.decode(key).unwrap()).unwrap();
        let signature = Signature::from_slice(&URL_SAFE_NO_PAD.decode(parts[2]).unwrap()).unwrap();
        public.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &signature).unwrap();
    }

    #[test]
    fn keys_that_aren_t_32_bytes_of_hex_or_a_valid_scalar_are_refused() {
        let with = |key: &'static str| move |k: &str| (k == "PUSH_VAPID_KEY").then(|| key.to_owned());
        assert!(Vapid::from_vars(|_| None).unwrap().is_none(), "no key: push is off");
        assert!(Vapid::from_vars(with("abc")).is_err());
        assert!(Vapid::from_vars(with("0000000000000000000000000000000000000000000000000000000000000000")).is_err());
        let error =
            Vapid::from_vars(with("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff")).unwrap_err();
        assert!(!error.contains("ffff"), "the key never appears: {error}");
    }

    /// RFC 8291 appendix A: the user agent's keys and the message the application server sent. Decrypting the RFC's
    /// ciphertext with the user agent's private key proves the crate's aes128gcm is the RFC's; a round trip proves
    /// our use of it.
    #[test]
    fn rfc_8291_appendix_a() {
        let ua_private = URL_SAFE_NO_PAD.decode("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94").unwrap();
        let ua_public = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
        let auth = "BTBZMqHH6r4Tts7J_aSIgg"; // gitleaks:allow (RFC 8291 appendix A test vector)
        let body = URL_SAFE_NO_PAD
            .decode(
                "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
            )
            .unwrap();
        let secret = p256::SecretKey::from_slice(&ua_private).unwrap();
        let auth_bytes: [u8; 16] = URL_SAFE_NO_PAD.decode(auth).unwrap().try_into().unwrap();
        let plain = web_push_native::decrypt(body, &secret, &auth_bytes).unwrap();
        assert_eq!(plain, b"When I grow up, I want to be a watermelon");

        let device = DeviceKeys::parse(ua_public, auth).unwrap();
        let sealed = device.encrypt(b"Carol commented on your post").unwrap();
        assert_eq!(web_push_native::decrypt(sealed, &secret, &auth_bytes).unwrap(), b"Carol commented on your post");
    }

    #[test]
    fn device_keys_must_be_a_point_and_16_bytes() {
        let point = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
        assert!(DeviceKeys::parse(point, "BTBZMqHH6r4Tts7J_aSIgg").is_some());
        assert!(DeviceKeys::parse(point, "BTBZMqHH6r4Tts7J").is_none(), "auth too short");
        assert!(DeviceKeys::parse(&point[..40], "BTBZMqHH6r4Tts7J_aSIgg").is_none(), "not a point");
        assert!(DeviceKeys::parse("not base64!", "BTBZMqHH6r4Tts7J_aSIgg").is_none());
    }
}
