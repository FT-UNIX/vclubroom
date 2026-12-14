//! The bootstrap admin's second factor (#708). On a stack with `APP_TWO_FACTOR_KEY`, administrators have no
//! administrator rights until they set up a second factor (E23-S03), and once it's on, signing in asks for a code. The
//! harness's `up` enrolls the admin once ([`enroll`], through the `enroll-admin` binary) and keeps the secret in its
//! .env as `HARNESS_ADMIN_TOTP_SECRET`; every sign-in after that answers the second step with [`code`].
//!
//! Java's `Totp`: HMAC-SHA1, 6 digits, 30-second steps, the secret in base32 (RFC 4648, no padding). A code is good
//! once: the server takes only a step later than the last one used, so a second sign-in in the same 30 seconds waits
//! for the next step.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use hmac::{Hmac, KeyInit, Mac};
use serde_json::json;
use sha1::Sha1;

use crate::Client;

const PERIOD: u64 = 30;

/// RFC 4648 base32 without padding, as Java's `Totp.base32` writes it; None for anything else.
#[must_use]
pub fn base32_decode(text: &str) -> Option<Vec<u8>> {
    let (mut out, mut buffer, mut bits) = (Vec::new(), 0u64, 0u32);
    for c in text.trim_end_matches('=').bytes() {
        let value = match c.to_ascii_uppercase() {
            b @ b'A'..=b'Z' => b - b'A',
            b @ b'2'..=b'7' => b - b'2' + 26,
            _ => return None,
        };
        buffer = (buffer << 5) | u64::from(value);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(u8::try_from((buffer >> bits) & 0xff).ok()?);
        }
    }
    Some(out)
}

/// The code for a 30-second step (RFC 6238 with RFC 4226's truncation).
#[must_use]
pub fn code_at(secret: &[u8], step: u64) -> String {
    let mut mac = <Hmac<Sha1> as KeyInit>::new_from_slice(secret).expect("HMAC takes a key of any length");
    mac.update(&step.to_be_bytes());
    let hash = mac.finalize().into_bytes();
    let offset = usize::from(hash[hash.len() - 1] & 0x0f);
    let value = u32::from_be_bytes([hash[offset] & 0x7f, hash[offset + 1], hash[offset + 2], hash[offset + 3]]);
    format!("{:06}", value % 1_000_000)
}

fn now() -> Duration {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default()
}

/// The code for now.
///
/// # Panics
/// A secret that isn't base32.
#[must_use]
pub fn code(secret: &str) -> String {
    code_at(&base32_decode(secret).expect("a base32 TOTP secret"), now().as_secs() / PERIOD)
}

/// Waits for the next 30-second step, for a code the server hasn't seen.
pub async fn next_step() {
    let into = now().as_millis() % u128::from(PERIOD * 1000);
    let left = u64::try_from(u128::from(PERIOD * 1000) - into).unwrap_or(0);
    tokio::time::sleep(Duration::from_millis(left + 200)).await;
}

/// The step after the last one this process sent a code for (0: none yet). A refused code counts as a failed attempt
/// towards a lockout, so a sign-in waits for a fresh step rather than send a code it knows is spent.
static NEXT_FREE_STEP: AtomicU64 = AtomicU64::new(0);

/// The second step of a sign-in that answered `TWO_FACTOR_REQUIRED`. Another process (an e2e suite) may have used
/// this step's code already, so a refusal tries once more in the next step.
///
/// # Panics
/// The server refuses the code twice.
pub async fn second_step(browser: &Client, secret: &str) {
    for attempt in 0..2 {
        if now().as_secs() / PERIOD < NEXT_FREE_STEP.load(Ordering::SeqCst) {
            next_step().await;
        }
        NEXT_FREE_STEP.store(now().as_secs() / PERIOD + 1, Ordering::SeqCst);
        let answer = browser.post("/api/auth/two-factor", json!({ "code": code(secret) })).await;
        if answer.status.is_success() {
            return;
        }
        assert!(attempt == 0 && answer.status == 400, "the second step: {}", answer.describe());
        next_step().await;
    }
}

/// Turns on the second factor for a signed-in account (password, then a code from the new secret) and returns the
/// secret in base32. None when it's on already: the server never shows a secret again.
///
/// # Panics
/// The server refuses a step.
pub async fn enroll(browser: &Client, password: &str) -> Option<String> {
    let status = browser.get("/api/me/two-factor").await;
    assert!(status.status.is_success(), "the second factor's status: {}", status.describe());
    if status.body["enabled"] == true {
        return None;
    }
    let setup = browser.post("/api/me/two-factor", json!({ "password": password })).await;
    assert!(setup.status.is_success(), "starting the setup: {}", setup.describe());
    let secret = setup.body["secret"].as_str().expect("the setup's secret").to_owned();
    NEXT_FREE_STEP.store(now().as_secs() / PERIOD + 1, Ordering::SeqCst);
    // #1188 (SD-2b): a code alone never confirms: the password comes with it
    let confirmed =
        browser.post("/api/me/two-factor/confirm", json!({ "code": code(&secret), "password": password })).await;
    assert!(confirmed.status.is_success(), "confirming the setup: {}", confirmed.describe());
    Some(secret)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc_6238_s_sha1_vectors() {
        // RFC 6238 appendix B: the ASCII secret "12345678901234567890", 8 digits there; the last 6 here.
        let secret = b"12345678901234567890";
        for (time, code) in
            [(59, "287082"), (1_111_111_109, "081804"), (1_234_567_890, "005924"), (20_000_000_000, "353130")]
        {
            assert_eq!(code_at(secret, time / PERIOD), code, "at {time}");
        }
    }

    #[test]
    fn base32_as_java_writes_it() {
        assert_eq!(base32_decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ").as_deref(), Some(&b"12345678901234567890"[..]));
        assert_eq!(base32_decode("not base32!"), None);
    }
}
