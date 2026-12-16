package pt.vclubroom.identity.application;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ClassPathResource;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.RedisOperations;
import org.springframework.data.redis.core.SessionCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Component;

/**
 * #1610 B (FP-2, #597 §1): the Rust backend's session records, read and kept here too, so that a rollback during the
 * cut-over week never logs people out. The format is backend-rs/ARCHITECTURE.md §16, shared with Rust byte for byte
 * (contracts/rust-session-touch.lua, contracts/rust-session-v1.json). Java never creates one; it reads, checks, keeps
 * lastActive moving and revokes them. Dormant until Rust signs someone in: no cookie, no record, nothing happens.
 */
@Component
public class RustSessions {

    public static final String COOKIE = "__Host-vc_session";
    static final String KEY = "vclubroom:rs:session:";
    static final String INDEX = "vclubroom:rs:user:";
    /**
     * #597 C1 (the code review's M1): a Java login Rust has turned into a Rust session names that session's hash here
     * (contracts/rust-session-convert.lua), for as long as the Java session could live.
     */
    static final String CONVERTED = "vclubroom:rs:converted:";
    /** RFC 3339, UTC, exactly three decimals: the records' instants compare as text. */
    public static final DateTimeFormatter INSTANT = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);

    private final StringRedisTemplate redis;
    private final DefaultRedisScript<Long> touch;
    private final Duration idle;
    private final Duration absolute;
    private final pt.vclubroom.shared.config.Cutover cutover;

    public RustSessions(StringRedisTemplate redis, @Value("${app.session.idle:14d}") Duration idle,
                        @Value("${app.session.absolute:14d}") Duration absolute, pt.vclubroom.shared.config.Cutover cutover) {
        this.redis = redis;
        this.cutover = cutover;
        this.idle = idle;
        this.absolute = absolute;
        this.touch = new DefaultRedisScript<>();
        this.touch.setLocation(new ClassPathResource("contracts/rust-session-touch.lua"));
        this.touch.setResultType(Long.class);
    }

    /** What a record says, as stored: every value a string, a missing field none. */
    public record Record(String hash, Map<String, String> fields) {

        public UUID userId() {
            String id = fields.get("userId");
            try {
                return id == null ? null : UUID.fromString(id);
            } catch (IllegalArgumentException e) {
                return null;
            }
        }

        public boolean done() {
            return "done".equals(fields.get("factor"));
        }

        public Instant started() {
            return instant(fields.get("started"));
        }

        /**
         * #618 code review: where the absolute limit counts from, when that isn't the start (a login carried over from
         * 1.4.3, which had no absolute limit); the start otherwise. The cut-over reads the start only.
         */
        public Instant clockFrom() {
            Instant at = instant(fields.get("clockFrom"));
            return at == null ? started() : at;
        }

        public Instant lastActive() {
            Instant at = instant(fields.get("lastActive"));
            return at == null ? started() : at;
        }

        public Instant authTime() {
            return instant(fields.get("authTime"));
        }

        /** The instant X-Vc-Last-Proof gives, or null. */
        public Instant lastProof() {
            return instant(fields.get("lastProof"));
        }

        public String amr() {
            return fields.get("amr");
        }

        /** The browser's User-Agent as the record keeps it (300 characters at most), or null. */
        public String userAgent() {
            return fields.get("userAgent");
        }

        private static Instant instant(String at) {
            if (at == null) {
                return null;
            }
            try {
                return Instant.from(INSTANT.parse(at));     // the code review: strict, so Java refuses what the Lua would delete
            } catch (java.time.DateTimeException e) {
                return null;
            }
        }
    }

    /** What a record allows now. */
    /** ENDED_BY_UPDATE (#634 code review): a login from before the cut-over, past its 7 days, as Rust's judge says. */
    public enum Verdict { ACCEPTED, PENDING, REFUSED, ENDED_BY_UPDATE }

    /** The lowercase hex SHA-256 of the cookie's value as sent (its ASCII characters). */
    public static String hash(String cookie) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(cookie.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The hash of the Rust session a Java login was turned into, if Rust turned it into one (#597 C1). */
    public Optional<String> convertedTo(String javaSessionId) {
        return Optional.ofNullable(redis.opsForValue().get(CONVERTED + javaSessionId));
    }

    /** The record behind a cookie, if there is one. */
    public Optional<Record> read(String cookie) {
        if (cookie == null || cookie.isBlank() || cookie.length() > 128) {
            return Optional.empty();
        }
        return readHash(hash(cookie));
    }

    /** The record of this hash (a converted mark's, #1793 B), if there is one. */
    public Optional<Record> readHash(String hash) {
        Map<Object, Object> raw = redis.opsForHash().entries(KEY + hash);
        if (raw.isEmpty()) {
            return Optional.empty();
        }
        var fields = new java.util.HashMap<String, String>();
        raw.forEach((k, v) -> fields.put(String.valueOf(k), String.valueOf(v)));
        return Optional.of(new Record(hash, Map.copyOf(fields)));
    }

    /**
     * §16's rules: version 1, a user, a start and a sign-in time, the second factor done, within the idle and absolute limits. A record
     * waiting for its second factor is PENDING (whoami says so); the account's status is the caller's to check.
     */
    public Verdict judge(Record r, Instant now) {
        if (!"1".equals(r.fields().get("v")) || r.userId() == null || r.started() == null || r.authTime() == null) {
            return Verdict.REFUSED;                                         // §16: Rust always writes authTime
        }
        if (!now.isBefore(r.clockFrom().plus(absolute)) || !now.isBefore(r.lastActive().plus(idle))) {
            return Verdict.REFUSED;
        }
        Verdict verdict = r.done() ? Verdict.ACCEPTED : "pending".equals(r.fields().get("factor")) ? Verdict.PENDING : Verdict.REFUSED;
        // the cut-over reads the start only (clockFrom is the absolute limit's): a converted 1.4.3 login still ends
        return verdict != Verdict.REFUSED && cutover.ended(r.started(), now) ? Verdict.ENDED_BY_UPDATE : verdict;
    }

    /** The person did something: lastActive moves on and the record's time with it, through the shared script. */
    public boolean active(Record r, Instant now) {
        return touch(r, now, Map.of("lastActive", INSTANT.format(now)));
    }

    /** Sets fields through the shared script: never on a record that's gone, never moving lastActive back. */
    public boolean touch(Record r, Instant now, Map<String, String> changes) {
        UUID user = r.userId();
        if (user == null) {
            return false;
        }
        Instant cut = cutover.at();                                          // the script ends a pre-cut-over record's TTL with its carry
        List<String> args = new ArrayList<>(List.of(Long.toString(now.toEpochMilli()), Long.toString(idle.toMillis()),
            Long.toString(absolute.toMillis()), Long.toString(cut == null ? 0 : cut.toEpochMilli()),
            Long.toString(pt.vclubroom.shared.config.Cutover.CARRY.toMillis())));
        changes.forEach((field, value) -> {
            args.add(field);
            args.add(value);
        });
        Long kept = redis.execute(touch, List.of(KEY + r.hash(), INDEX + user), args.toArray());
        return kept != null && kept == 1L;
    }

    /**
     * #1793 A: the person's Rust sessions that still sign in (Settings › Security lists them), through their index. An
     * index entry whose record is gone, or ended, isn't one.
     */
    public List<Record> of(UUID user, Instant now) {
        Set<String> hashes = redis.opsForSet().members(INDEX + user);
        return (hashes == null ? Set.<String>of() : hashes).stream().map(this::readHash).flatMap(Optional::stream)
            .filter(r -> user.equals(r.userId()) && judge(r, now) == Verdict.ACCEPTED).toList();
    }

    /** One session goes: the record and its index entry together. */
    public void revoke(String hash, UUID user) {
        redis.execute(new SessionCallback<List<Object>>() {
            @Override
            @SuppressWarnings({"unchecked", "rawtypes"})
            public List<Object> execute(RedisOperations operations) throws DataAccessException {
                operations.multi();
                operations.delete(KEY + hash);
                operations.opsForSet().remove(INDEX + user, hash);
                return operations.exec();
            }
        });
    }

    /** Every Rust session of a person but {@code keptHash} (none: null); how many went. */
    public int revokeAll(UUID user, String keptHash) {
        Set<String> hashes = redis.opsForSet().members(INDEX + user);
        int gone = 0;
        for (String hash : hashes == null ? Set.<String>of() : hashes) {
            if (!hash.equals(keptHash)) {
                revoke(hash, user);
                gone++;
            }
        }
        return gone;
    }
}
