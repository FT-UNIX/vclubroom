package pt.vclubroom.identity.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.factory.PasswordEncoderFactories;
import org.springframework.security.crypto.password.PasswordEncoder;
import pt.vclubroom.identity.domain.PersonalAccessToken;
import pt.vclubroom.identity.domain.RecoveryCode;
import pt.vclubroom.identity.domain.Totp;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * #597 B: identity's secrets as Java writes them, for the Rust backend to read the same way (the code review's parity
 * traps): passwords ({bcrypt} $2a, $2b, $2y; {noop}), TOTP secrets sealed with AES-256-GCM to the account (the user id's
 * lowercase string as associated data, a 12-byte nonce first, a 128-bit tag last) including one re-sealed by an account
 * merge (#1458), TOTP codes, and the SHA-256 hashes of tokens and recovery codes. The file is the contract both
 * backends test against: with WRITE_IDENTITY_VECTORS=1 this writes it from Java's own code; otherwise it checks every
 * vector still holds in Java, so the file can't drift from Java.
 */
class IdentityContractVectorsTests {

    static final Path FILE = Path.of("../backend-rs/contracts/identity-vectors.json");
    /** A test key only: never a real APP_TWO_FACTOR_KEY. */
    static final String KEY = Base64.getEncoder().encodeToString("contract-vectors-test-key-32-byt".getBytes(StandardCharsets.US_ASCII));
    static final UUID ANA = UUID.fromString("3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b");
    static final UUID KEPT = UUID.fromString("9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a5b4");
    static final ObjectMapper JSON = new ObjectMapper();

    private static TwoFactorCipher cipher() {
        return new TwoFactorCipher(new TwoFactorCipher.Properties(KEY, true));
    }

    @Test
    void theVectorsHoldInJava() throws Exception {
        if ("1".equals(System.getenv("WRITE_IDENTITY_VECTORS"))) {
            write();
        }
        JsonNode v = JSON.readTree(Files.readString(FILE));
        PasswordEncoder passwords = PasswordEncoderFactories.createDelegatingPasswordEncoder();
        for (JsonNode p : v.get("passwords")) {
            assertThat(passwords.matches(p.get("raw").asString(), p.get("stored").asString()))
                .as(p.get("stored").asString()).isEqualTo(p.get("matches").asBoolean());
        }
        TwoFactorCipher cipher = cipher();
        assertThat(v.get("totpSealing").get("keyBase64").asString()).isEqualTo(KEY);
        for (JsonNode row : v.get("totpSealing").get("rows")) {
            byte[] sealed = Base64.getDecoder().decode(row.get("sealedBase64").asString());
            UUID owner = UUID.fromString(row.get("userId").asString());
            assertThat(Base64.getEncoder().encodeToString(cipher.decrypt(owner, sealed))).isEqualTo(row.get("secretBase64").asString());
            if (row.has("notFor")) {          // sealed to one account: another's id never opens it
                UUID other = UUID.fromString(row.get("notFor").asString());
                assertThatThrownBy(() -> cipher.decrypt(other, sealed)).isInstanceOf(IllegalStateException.class);
            }
        }
        for (JsonNode c : v.get("totpCodes")) {
            byte[] secret = Base64.getDecoder().decode(c.get("secretBase64").asString());
            assertThat(Totp.codeAt(secret, c.get("step").asLong())).isEqualTo(c.get("code").asString());
            assertThat(Totp.base32(secret)).isEqualTo(c.get("secretBase32").asString());
        }
        for (JsonNode t : v.get("tokenHashes")) {
            assertThat(PersonalAccessToken.hash(t.get("raw").asString())).isEqualTo(t.get("sha256").asString());
        }
        for (JsonNode r : v.get("recoveryCodeHashes")) {
            assertThat(RecoveryCode.hash(r.get("sent").asString())).isEqualTo(r.get("hash").asString());
        }
    }

    private static void write() throws Exception {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("about", "Identity secrets as the Java backend writes them (#597 B). Written by Java's "
            + "IdentityContractVectorsTests (WRITE_IDENTITY_VECTORS=1) and checked by it on every run; the Rust backend "
            + "tests against the same file. The key is a test key only.");
        PasswordEncoder delegating = PasswordEncoderFactories.createDelegatingPasswordEncoder();
        List<Map<String, Object>> passwords = new ArrayList<>();
        String a = delegating.encode("correct horse 42");
        passwords.add(Map.of("raw", "correct horse 42", "stored", a, "matches", true));
        passwords.add(Map.of("raw", "correct horse 43", "stored", a, "matches", false));
        for (BCryptPasswordEncoder.BCryptVersion version : List.of(BCryptPasswordEncoder.BCryptVersion.$2B,
                BCryptPasswordEncoder.BCryptVersion.$2Y)) {
            String stored = "{bcrypt}" + new BCryptPasswordEncoder(version, 10).encode("ünïcode-pass-😀");
            passwords.add(Map.of("raw", "ünïcode-pass-😀", "stored", stored, "matches", true));
            passwords.add(Map.of("raw", "unicode-pass-😀", "stored", stored, "matches", false));
        }
        passwords.add(Map.of("raw", "plain-temp-1", "stored", "{noop}plain-temp-1", "matches", true));
        passwords.add(Map.of("raw", "plain-temp-2", "stored", "{noop}plain-temp-1", "matches", false));
        out.put("passwords", passwords);

        TwoFactorCipher cipher = cipher();
        byte[] secret = new byte[20];
        for (int i = 0; i < secret.length; i++) {
            secret[i] = (byte) (i * 13 + 7);
        }
        byte[] sealed = cipher.encrypt(ANA, secret);
        byte[] resealed = cipher.encrypt(KEPT, cipher.decrypt(ANA, sealed));      // as TwoFactorService.moveTo (#1458)
        String secret64 = Base64.getEncoder().encodeToString(secret);
        out.put("totpSealing", Map.of("keyBase64", KEY, "rows", List.of(
            Map.of("userId", ANA.toString(), "secretBase64", secret64, "sealedBase64",
                Base64.getEncoder().encodeToString(sealed), "notFor", KEPT.toString()),
            Map.of("userId", KEPT.toString(), "secretBase64", secret64, "sealedBase64",
                Base64.getEncoder().encodeToString(resealed), "notFor", ANA.toString(), "reSealedFrom", ANA.toString()))));
        List<Map<String, Object>> codes = new ArrayList<>();
        for (long step : List.of(0L, 1L, 59_000_000L, 59_000_001L)) {
            codes.add(Map.of("secretBase64", secret64, "secretBase32", Totp.base32(secret), "step", step,
                "code", Totp.codeAt(secret, step)));
        }
        out.put("totpCodes", codes);
        out.put("tokenHashes", List.of(
            Map.of("raw", "vcr_pat_0123456789abcdefghijklmnopqrstuv", "sha256", PersonalAccessToken.hash("vcr_pat_0123456789abcdefghijklmnopqrstuv")),
            Map.of("raw", "ünïcode token", "sha256", PersonalAccessToken.hash("ünïcode token"))));
        out.put("recoveryCodeHashes", List.of(
            Map.of("sent", "ABCD-EFGH-1234", "hash", RecoveryCode.hash("ABCD-EFGH-1234")),
            Map.of("sent", " abcd efgh 1234 ", "hash", RecoveryCode.hash(" abcd efgh 1234 ")),
            Map.of("sent", "abcdefgh1234", "hash", RecoveryCode.hash("abcdefgh1234"))));
        Files.createDirectories(FILE.getParent());
        Files.writeString(FILE, JSON.writerWithDefaultPrettyPrinter().writeValueAsString(out) + "\n");
    }
}
