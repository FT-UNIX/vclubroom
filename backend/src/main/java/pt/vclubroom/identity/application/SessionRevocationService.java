package pt.vclubroom.identity.application;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.springframework.session.FindByIndexNameSessionRepository;
import org.springframework.session.Session;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.shared.outbox.OutboxWriter;

/**
 * Deletes a user's Redis sessions (principal name = user UUID, indexed: spring.session.data.redis.repository-type=indexed).
 * Their next request gets a 401 (BR-24). Each sign-out is also told to the Rust service ({@link #SIGNED_OUT}), which
 * removes the push subscriptions of the browsers signed out (E46-S01): a signed-out browser gets no more pushes.
 */
@Service
public class SessionRevocationService {

    /** {@code {userId, sessionHash}}: one browser signed out. {@code {userId, keptSessionHash}}: all but that one (or all). */
    public static final String SIGNED_OUT = "identity.signed_out";

    private final FindByIndexNameSessionRepository<? extends Session> sessions;
    private final OutboxWriter outbox;

    public SessionRevocationService(FindByIndexNameSessionRepository<? extends Session> sessions, OutboxWriter outbox) {
        this.sessions = sessions;
        this.outbox = outbox;
    }

    /** On disable, role change or a password reset by an admin. */
    @Transactional
    public void revokeAll(UUID userId) {
        revokeAllExcept(userId, null);
    }

    /** After changing your own password: every other browser is logged out, this one stays. */
    @Transactional
    public void revokeAllExcept(UUID userId, String keptSessionId) {
        sessions.findByPrincipalName(userId.toString()).keySet().stream()
            .filter(id -> !id.equals(keptSessionId))
            .forEach(sessions::deleteById);
        Map<String, Object> payload = new HashMap<>();
        payload.put("userId", userId);
        payload.put("keptSessionHash", keptSessionId == null ? null : hash(keptSessionId));
        outbox.write(OutboxWriter.Target.RUST, SIGNED_OUT, payload);
    }

    /** The logout handler's: this browser signed out. */
    @Transactional
    public void signedOut(UUID userId, String sessionId) {
        outbox.write(OutboxWriter.Target.RUST, SIGNED_OUT, Map.of("userId", userId, "sessionHash", hash(sessionId)));
    }

    /** What a push subscription keeps of its session: SHA-256 of the session id, hex (the Rust side's {@code session_hash}). */
    static String hash(String sessionId) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(sessionId.getBytes(StandardCharsets.UTF_8));
            return java.util.HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
