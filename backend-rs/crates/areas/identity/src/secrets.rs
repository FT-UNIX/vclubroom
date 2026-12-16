//! Identity's secrets as the Java backend keeps them (#597 B; Java's `TwoFactorCipher`, `Totp`,
//! `PersonalAccessToken.hash` and `RecoveryCode.hash`), so either backend reads what the other wrote. Every rule here
//! is pinned by `backend-rs/contracts/identity-vectors.json`, which Java writes from its own code and checks on every
//! run (`IdentityContractVectorsTests`); this crate's tests read the same file.
//!
//! - TOTP secrets are sealed with AES-256-GCM to their account: a 12-byte random nonce, then the ciphertext and its
//!   128-bit tag, with the account's id (its lowercase string) as associated data, so a row copied to another account
//!   never opens.
//! - Codes are RFC 6238 (HMAC-SHA1, 6 digits, 30-second steps).
//! - Tokens are kept as the SHA-256 of the string as sent (hex); recovery codes the same, after Java's normalisation
//!   (lower case, spaces and hyphens removed).

use std::fmt::Write as _;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use ring::rand::{SecureRandom, SystemRandom};
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// Digits in a code.
pub const DIGITS: u32 = 6;
/// Seconds in a step.
pub const PERIOD_SECONDS: i64 = 30;
/// Steps either side of now a code may come from (clock drift).
pub const DRIFT_STEPS: i64 = 1;

/// The key from `APP_TWO_FACTOR_KEY`: 32 bytes in base64 (`openssl rand -base64 32`).
pub struct TwoFactorKey(LessSafeKey);

impl std::fmt::Debug for TwoFactorKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TwoFactorKey(…)") // never the key
    }
}

/// Why a sealed secret didn't open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenError {
    /// Too short to hold a nonce and a tag.
    Malformed,
    /// Another key, another account, or a damaged row.
    Refused,
}

impl TwoFactorKey {
    /// The key from its base64 form; None for a blank one (the second factor is then unavailable, as in Java).
    ///
    /// # Errors
    /// A key that isn't 32 bytes of base64, as Java refuses to start with one.
    pub fn parse(base64: Option<&str>) -> Result<Option<Self>, String> {
        let Some(text) = base64.map(str::trim).filter(|t| !t.is_empty()) else { return Ok(None) };
        let bytes = STANDARD.decode(text).map_err(|_| "APP_TWO_FACTOR_KEY isn't base64".to_owned())?;
        if bytes.len() != 32 {
            return Err("APP_TWO_FACTOR_KEY must be 32 bytes in base64 (openssl rand -base64 32)".to_owned());
        }
        let key = UnboundKey::new(&AES_256_GCM, &bytes).map_err(|_| "APP_TWO_FACTOR_KEY was refused".to_owned())?;
        Ok(Some(Self(LessSafeKey::new(key))))
    }

    /// Seals a secret to its account: nonce, then ciphertext and tag.
    ///
    /// # Panics
    /// When the system's random source fails (nothing can be sealed safely then).
    #[must_use]
    pub fn seal(&self, user: Uuid, secret: &[u8]) -> Vec<u8> {
        let mut nonce = [0u8; NONCE_LEN];
        SystemRandom::new().fill(&mut nonce).expect("the system's random source");
        let mut sealed = secret.to_vec();
        let aad = Aad::from(user.to_string());
        self.0
            .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), aad, &mut sealed)
            .expect("AES-GCM seals any length a secret has");
        let mut out = nonce.to_vec();
        out.extend_from_slice(&sealed);
        out
    }

    /// Opens a secret sealed to this account.
    ///
    /// # Errors
    /// [`OpenError`].
    pub fn open(&self, user: Uuid, stored: &[u8]) -> Result<Vec<u8>, OpenError> {
        if stored.len() < NONCE_LEN + AES_256_GCM.tag_len() {
            return Err(OpenError::Malformed);
        }
        let (nonce, sealed) = stored.split_at(NONCE_LEN);
        let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| OpenError::Malformed)?;
        let mut buffer = sealed.to_vec();
        let plain =
            self.0.open_in_place(nonce, Aad::from(user.to_string()), &mut buffer).map_err(|_| OpenError::Refused)?;
        Ok(plain.to_vec())
    }

    /// #1458: a secret moved to another account (a merge) is opened with the old id and sealed with the new one.
    ///
    /// # Errors
    /// [`OpenError`], when it doesn't open as the old account's.
    pub fn reseal(&self, from: Uuid, into: Uuid, stored: &[u8]) -> Result<Vec<u8>, OpenError> {
        Ok(self.seal(into, &self.open(from, stored)?))
    }
}

/// The step a moment falls in.
#[must_use]
pub fn step_at(unix_seconds: i64) -> i64 {
    unix_seconds.div_euclid(PERIOD_SECONDS)
}

/// RFC 6238's code for a step (Java's `Totp.codeAt`).
#[must_use]
pub fn code_at(secret: &[u8], step: i64) -> String {
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, secret);
    let tag = ring::hmac::sign(&key, &step.to_be_bytes());
    let hash = tag.as_ref();
    let offset = usize::from(hash[hash.len() - 1] & 0x0f);
    let binary = (u32::from(hash[offset] & 0x7f) << 24)
        | (u32::from(hash[offset + 1]) << 16)
        | (u32::from(hash[offset + 2]) << 8)
        | u32::from(hash[offset + 3]);
    format!("{:0width$}", binary % 10u32.pow(DIGITS), width = DIGITS as usize)
}

/// The step a code from the app matches, within the drift and after the last step used (no code is accepted twice);
/// spaces in it are ignored, and the comparison takes the same time whatever the code.
#[must_use]
pub fn matching_step(secret: &[u8], code: &str, now_step: i64, last_used_step: i64) -> Option<i64> {
    let digits: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if digits.len() != DIGITS as usize || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let mut found = None;
    for step in now_step - DRIFT_STEPS..=now_step + DRIFT_STEPS {
        let same = subtle::ConstantTimeEq::ct_eq(code_at(secret, step).as_bytes(), digits.as_bytes());
        if bool::from(same) && step > last_used_step && found.is_none() {
            found = Some(step);
        }
    }
    found
}

/// RFC 4648 base32 without padding, as the authenticator apps' setup links carry it (Java's `Totp.base32`).
#[must_use]
pub fn base32(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut out = String::new();
    let (mut buffer, mut bits) = (0u32, 0u32);
    for b in bytes {
        buffer = (buffer << 8) | u32::from(*b);
        bits += 8;
        while bits >= 5 {
            out.push(char::from(ALPHABET[((buffer >> (bits - 5)) & 31) as usize]));
            bits -= 5;
        }
    }
    if bits > 0 {
        out.push(char::from(ALPHABET[((buffer << (5 - bits)) & 31) as usize]));
    }
    out
}

/// A token as stored: the SHA-256 of the string as sent, in hex (Java's `PersonalAccessToken.hash`).
#[must_use]
pub fn token_hash(raw: &str) -> String {
    let digest = Sha256::digest(raw.as_bytes());
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(out, "{b:02x}");
    }
    out
}

/// A recovery code as stored (Java's `RecoveryCode.hash`): lower case, spaces and hyphens removed, then hashed.
#[must_use]
pub fn recovery_code_hash(sent: &str) -> String {
    let normal: String = sent.to_lowercase().chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
    token_hash(&normal)
}

/// Bytes bcrypt reads; Java refuses longer passwords rather than cut them, so a longer one never matches here either.
pub const BCRYPT_MAX_BYTES: usize = 72;
/// Java's `BCryptPasswordEncoder` strength.
pub const BCRYPT_COST: u32 = 10;

/// Whether `raw` is the password `stored` holds, as Java's `DelegatingPasswordEncoder` decides by the `{id}` prefix:
/// `{bcrypt}` ($2a, $2b or $2y) checked by bcrypt; `{noop}` (an admin's temporary password before #597, prepared
/// accounts) only where `noop_allowed`, never in production (the code review), compared in constant time; anything
/// else never matches.
#[must_use]
pub fn password_matches(raw: &str, stored: &str, noop_allowed: bool) -> bool {
    if let Some(hash) = stored.strip_prefix("{bcrypt}") {
        if raw.len() > BCRYPT_MAX_BYTES {
            // C2's review (privacy): never a match, but it still costs a check, or a long password would answer fast
            // where an unknown name answers slow
            spend_a_check("");
            return false;
        }
        bcrypt::verify(raw, hash).unwrap_or(false)
    } else if let Some(plain) = stored.strip_prefix("{noop}") {
        noop_allowed && bool::from(subtle::ConstantTimeEq::ct_eq(raw.as_bytes(), plain.as_bytes()))
    } else {
        false
    }
}

/// A bcrypt hash at Java's cost that no typed password is checked for: made once, for [`spend_a_check`].
static UNUSED_HASH: std::sync::LazyLock<Option<String>> =
    std::sync::LazyLock::new(|| bcrypt::hash("a name that has no password", BCRYPT_COST).ok());

/// One bcrypt check's worth of time, the result thrown away (C2's review, privacy): a login for a name with no account,
/// or none with a password, costs what a wrong password does, so timing doesn't say which names have one. Spring's
/// `DaoAuthenticationProvider` does the same with its `userNotFoundEncodedPassword`.
pub fn spend_a_check(raw: &str) {
    if let Some(hash) = UNUSED_HASH.as_deref() {
        let probe = if raw.len() <= BCRYPT_MAX_BYTES { raw } else { "" };
        let _ = bcrypt::verify(probe, hash);
    }
}

/// A new password as Java stores one: `{bcrypt}` and a $2b hash at Java's cost.
///
/// # Errors
/// A password longer than [`BCRYPT_MAX_BYTES`] (the routes refuse those first, as Java does).
pub fn hash_password(raw: &str) -> Result<String, String> {
    if raw.len() > BCRYPT_MAX_BYTES {
        return Err("password longer than bcrypt reads".to_owned());
    }
    bcrypt::hash(raw, BCRYPT_COST).map(|h| format!("{{bcrypt}}{h}")).map_err(|e| e.to_string())
}
