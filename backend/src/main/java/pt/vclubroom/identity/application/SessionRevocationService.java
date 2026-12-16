package pt.vclubroom.identity.application;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Instant;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Optional;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Stream;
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
    /** #1188: the session attributes the session clock keeps (identity's SessionClockFilter). */
    public static final String LAST_ACTIVE = "vclubroom.lastActive";
    /** When the session's sign-in completed (SecondFactorSessions.AUTH_TIME's key): an id rotation keeps creation time. */
    public static final String AUTH_TIME = "vclubroom.authTime";
    public static final String USER_AGENT = "vclubroom.userAgent";

    /** #1610 B: a kept session that's a Rust one names its record's hash after this. */
    public static final String RUST = "rs:";

    private final FindByIndexNameSessionRepository<? extends Session> sessions;
    private final OutboxWriter outbox;
    private final RustSessions rust;
    private final Clock clock;

    public SessionRevocationService(FindByIndexNameSessionRepository<? extends Session> sessions, OutboxWriter outbox,
                                    RustSessions rust, Clock clock) {
        this.sessions = sessions;
        this.outbox = outbox;
        this.rust = rust;
        this.clock = clock;
    }

    /** On disable, role change or a password reset by an admin. */
    @Transactional
    public void revokeAll(UUID userId) {
        revokeAllExcept(userId, null);
    }

    /**
     * #1338: the server's break-glass reset ends the sessions signed in before it, never one signed in after (a late
     * delivery mustn't sign out the fresh sign-in). It goes by the sign-in's own moment, AUTH_TIME, not the session's
     * creation: signing in rotates the id but keeps the creation time, so a tab that was stuck on the code step and
     * signs in again after the reset is the same session. No AUTH_TIME: a sign-in still in progress from before, which
     * ends. Rust is told per browser, so the new browser's pushes stay. How many went.
     */
    @Transactional
    public int revokeSignedInBefore(UUID userId, Instant before) {
        List<String> ended = sessions.findByPrincipalName(userId.toString()).entrySet().stream()
            .filter(e -> !(e.getValue().getAttribute(AUTH_TIME) instanceof Instant at) || at.isBefore(before))
            .map(Map.Entry::getKey).toList();
        for (String id : ended) {
            sessions.deleteById(id);
            outbox.write(OutboxWriter.Target.RUST, SIGNED_OUT, Map.of("userId", userId, "sessionHash", hash(id)));
        }
        return ended.size();
    }

    /** After changing your own password: every other browser is logged out, this one stays. How many went. */
    @Transactional
    public int revokeAllExcept(UUID userId, String keptSessionId) {
        String keptRust = keptSessionId != null && keptSessionId.startsWith(RUST) ? keptSessionId.substring(RUST.length())
            // #1839: a kept Java login that Rust converted keeps the record it became (the same browser); its push
            // devices moved there too
            : keptSessionId != null ? rust.convertedTo(keptSessionId).orElse(null) : null;
        List<String> others = sessions.findByPrincipalName(userId.toString()).keySet().stream()
            .filter(id -> !id.equals(keptSessionId)).toList();
        others.forEach(sessions::deleteById);
        // #1610 B (FP-2): the person's Rust sessions go too, through their index (Rust's revocations reach Java's
        // sessions with the port)
        int rustGone = rust.revokeAll(userId, keptRust);
        Map<String, Object> payload = new HashMap<>();
        payload.put("userId", userId);
        // a kept Rust session is named by its record's hash, as its push devices are (#597 C1), never hashed again
        payload.put("keptSessionHash", keptSessionId == null ? null : keptRust != null ? keptRust : hash(keptSessionId));
        outbox.write(OutboxWriter.Target.RUST, SIGNED_OUT, payload);
        return others.size() + rustGone;
    }

    /** #1188 (SD-1): one of my signed-in browsers, as Settings › Security lists it. */
    public record SessionView(String id, String device, String place, Instant lastActiveAt, boolean current) { }

    /**
     * #1188 (SD-1): my signed-in browsers, this one first, then the most recently active. The id is the session's hash,
     * never the session id itself (that is the cookie). place: always null for now (whether to show a location is owner question U-193).
     * #1793 A: Rust's sessions too (its record's hash is already a hash of the cookie, so that is its id; `rs:` names
     * the current one): once Rust checks sign-ins, every browser lives as one.
     */
    public List<SessionView> list(UUID userId, String currentSessionId) {
        Stream<SessionView> springs = sessions.findByPrincipalName(userId.toString()).values().stream()
            .map(s -> new SessionView(hash(s.getId()), Devices.describe(s.getAttribute(USER_AGENT)), null,
                s.getAttribute(LAST_ACTIVE) instanceof Instant at ? at : s.getLastAccessedTime(), s.getId().equals(currentSessionId)));
        Stream<SessionView> rusts = rust.of(userId, clock.instant()).stream()
            .map(r -> new SessionView(r.hash(), Devices.describe(r.userAgent()), null, r.lastActive(),
                (RUST + r.hash()).equals(currentSessionId)));
        return Stream.concat(springs, rusts)
            .sorted(Comparator.comparing(SessionView::current).reversed()
                .thenComparing(SessionView::lastActiveAt, Comparator.nullsLast(Comparator.reverseOrder())))
            .toList();
    }

    /**
     * #1188 (SD-1): logs one of my browsers out, by its listed id. False when it's not mine (or already gone). #1793 A:
     * a Rust session too: its record and index entry go, and its pushes stop, as at its logout.
     */
    @Transactional
    public boolean end(UUID userId, String listedId) {
        Optional<String> id = sessions.findByPrincipalName(userId.toString()).keySet().stream()
            .filter(s -> hash(s).equals(listedId)).findFirst();
        id.ifPresent(s -> {
            sessions.deleteById(s);
            signedOut(userId, s);
        });
        if (id.isPresent()) {
            return true;
        }
        if (listedId == null || !listedId.matches("[0-9a-f]{64}")) {
            return false;                                                   // a record's hash names its key: only one
        }
        Optional<RustSessions.Record> record = rust.readHash(listedId).filter(r -> userId.equals(r.userId()));
        record.ifPresent(r -> {
            rust.revoke(r.hash(), userId);
            signedOutRust(userId, r.hash());
        });
        return record.isPresent();
    }

    /** The logout handler's: this browser signed out. */
    @Transactional
    public void signedOut(UUID userId, String sessionId) {
        outbox.write(OutboxWriter.Target.RUST, SIGNED_OUT, Map.of("userId", userId, "sessionHash", hash(sessionId)));
    }

    /** A Rust session signed out (logout): its push devices are named by the record's hash itself. */
    @Transactional
    public void signedOutRust(UUID userId, String recordHash) {
        outbox.write(OutboxWriter.Target.RUST, SIGNED_OUT, Map.of("userId", userId, "sessionHash", recordHash));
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
