package pt.vclubroom.shared.web;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Base64;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * #1546: a request's address as it's kept for counting limits: an HMAC under a key derived from the server's secret
 * (APP_TWO_FACTOR_KEY), never the address itself. IPv6 is taken by its /64 first ({@link ClientAddress#key}). Without
 * that secret (development), a key made at start-up: counts then reset with each restart.
 */
@Component
public class AddressHasher {

    private static final Logger log = LoggerFactory.getLogger(AddressHasher.class);

    private final byte[] key;

    AddressHasher(@Value("${app.two-factor.key:}") String secret) {
        byte[] base;
        if (secret == null || secret.isBlank()) {
            base = new byte[32];
            new SecureRandom().nextBytes(base);
            log.warn("APP_TWO_FACTOR_KEY is not set: request addresses are hashed with a key that changes at each start");
        } else {
            base = secret.strip().getBytes(StandardCharsets.UTF_8);
        }
        this.key = hmac(base, "clubroom request-address v1".getBytes(StandardCharsets.UTF_8));
    }

    /** The kept form of a remote address: base64url, 43 characters; null for no address. */
    public String hash(String remote) {
        String address = ClientAddress.key(remote);
        return address == null ? null
            : Base64.getUrlEncoder().withoutPadding().encodeToString(hmac(key, address.getBytes(StandardCharsets.UTF_8)));
    }

    private static byte[] hmac(byte[] key, byte[] data) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(data);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }
}
