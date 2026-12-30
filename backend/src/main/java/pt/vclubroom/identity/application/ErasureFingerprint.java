package pt.vclubroom.identity.application;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.HexFormat;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * #1226 (U-205 A, U-206 A): a one-way fingerprint of a deleted person's 42 account, so a deleted account's name can go
 * back to the same person, and someone deleted while disabled can't come back with a clean account. 42's ids are small
 * numbers, so a plain hash would be reversed by trying them all: it's an HMAC-SHA256 with a key derived (HKDF-SHA256,
 * info "clubroom erasure fingerprint v1") from APP_TWO_FACTOR_KEY, a random secret that is never replaced (a new one
 * would lock every authenticator out), so the fingerprints stay comparable. Without that key there are none.
 * Rotating APP_TWO_FACTOR_KEY changes every fingerprint: the year's deleted accounts would no longer be recognised
 * (names not given back, U-205's refusal lost), on top of the authenticators it already breaks.
 */
@Component
public class ErasureFingerprint {

    static final byte[] INFO = "clubroom erasure fingerprint v1".getBytes(StandardCharsets.UTF_8);

    private final byte[] key;

    ErasureFingerprint(@Value("${app.two-factor.key:}") String secret) {
        this.key = secret == null || secret.isBlank() ? null : hkdf(Base64.getDecoder().decode(secret.strip()), INFO);
    }

    public boolean enabled() {
        return key != null;
    }

    /** Hex; null without the key. */
    public String of(long ftId) {
        return key == null ? null : HexFormat.of().formatHex(hmac(key, ("42:" + ftId).getBytes(StandardCharsets.UTF_8)));
    }

    /** RFC 5869 with an empty salt, one block: 32 bytes. */
    static byte[] hkdf(byte[] ikm, byte[] info) {
        byte[] prk = hmac(new byte[32], ikm);
        byte[] block = new byte[info.length + 1];
        System.arraycopy(info, 0, block, 0, info.length);
        block[info.length] = 1;
        return hmac(prk, block);
    }

    private static byte[] hmac(byte[] key, byte[] data) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(data);
        } catch (java.security.GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }
}
