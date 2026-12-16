//! #597 B: identity's secrets read as Java writes them. `backend-rs/contracts/identity-vectors.json` is written by Java's
//! `IdentityContractVectorsTests` from Java's own code, and checked by it on every run; here every vector must hold in
//! Rust too.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use identity::secrets::{self, OpenError, TwoFactorKey};
use serde_json::Value;
use uuid::Uuid;

fn vectors() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/identity-vectors.json");
    serde_json::from_str(&std::fs::read_to_string(path).expect("the contract file")).expect("JSON")
}

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_else(|| panic!("{key} in {v}")).to_owned()
}

#[test]
fn passwords_check_as_java_s_delegating_encoder() {
    let v = vectors();
    let rows = v["passwords"].as_array().unwrap();
    assert!(rows.len() >= 8, "every kind is there: {}", rows.len());
    for p in rows {
        let (raw, stored, matches) = (text(p, "raw"), text(p, "stored"), p["matches"].as_bool().unwrap());
        assert_eq!(secrets::password_matches(&raw, &stored, true), matches, "{stored}");
        if stored.starts_with("{noop}") {
            assert!(!secrets::password_matches(&raw, &stored, false), "{{noop}} refused where it isn't allowed");
        }
    }
    // A hash made here checks in the same way (and Java's encoder reads $2b, as the vectors show)
    let made = secrets::hash_password("correct horse 42").unwrap();
    assert!(made.starts_with("{bcrypt}$2b$10$"), "{made}");
    assert!(secrets::password_matches("correct horse 42", &made, false));
    assert!(secrets::hash_password(&"x".repeat(73)).is_err(), "longer than bcrypt reads: refused, never cut");
}

#[test]
fn totp_secrets_open_only_for_their_account() {
    let v = vectors();
    let sealing = &v["totpSealing"];
    let key = TwoFactorKey::parse(Some(&text(sealing, "keyBase64"))).unwrap().unwrap();
    for row in sealing["rows"].as_array().unwrap() {
        let owner = Uuid::parse_str(&text(row, "userId")).unwrap();
        let sealed = STANDARD.decode(text(row, "sealedBase64")).unwrap();
        let secret = STANDARD.decode(text(row, "secretBase64")).unwrap();
        assert_eq!(key.open(owner, &sealed).unwrap(), secret, "{row}");
        let other = Uuid::parse_str(&text(row, "notFor")).unwrap();
        assert_eq!(key.open(other, &sealed), Err(OpenError::Refused), "never another account's");
        // what Rust seals, Rust (and so Java, by the same rule) opens; a merge re-seals for the kept account
        let again = key.seal(owner, &secret);
        assert_eq!(key.open(owner, &again).unwrap(), secret);
        let moved = key.reseal(owner, other, &again).unwrap();
        assert_eq!(key.open(other, &moved).unwrap(), secret);
        assert_eq!(key.open(owner, &moved), Err(OpenError::Refused));
    }
    assert_eq!(key.open(Uuid::nil(), &[0; 10]), Err(OpenError::Malformed));
    assert!(TwoFactorKey::parse(Some("c2hvcnQ=")).is_err(), "not 32 bytes");
    assert!(TwoFactorKey::parse(Some("  ")).unwrap().is_none(), "no key: no second factor");
}

#[test]
fn codes_and_hashes_are_java_s() {
    let v = vectors();
    for c in v["totpCodes"].as_array().unwrap() {
        let secret = STANDARD.decode(text(c, "secretBase64")).unwrap();
        let step = c["step"].as_i64().unwrap();
        assert_eq!(secrets::code_at(&secret, step), text(c, "code"), "step {step}");
        assert_eq!(secrets::base32(&secret), text(c, "secretBase32"));
        // the drift and replay rules: this step's code matches once, and never again after it was used
        let code = text(c, "code");
        assert_eq!(secrets::matching_step(&secret, &code, step, step - 1), Some(step));
        assert_eq!(
            secrets::matching_step(&secret, &format!("{} {}", &code[..3], &code[3..]), step + 1, step - 1),
            Some(step)
        );
        assert_eq!(secrets::matching_step(&secret, &code, step, step), None, "replayed");
    }
    for t in v["tokenHashes"].as_array().unwrap() {
        assert_eq!(secrets::token_hash(&text(t, "raw")), text(t, "sha256"));
    }
    for r in v["recoveryCodeHashes"].as_array().unwrap() {
        assert_eq!(secrets::recovery_code_hash(&text(r, "sent")), text(r, "hash"), "{r}");
    }
}
