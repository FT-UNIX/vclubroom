package pt.vclubroom.shared.config;

import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The 1.5.0 cut-over (#1236, #1610; #597 UD-2): the moment logins move to the new backend (CLUBROOM_CUTOVER_AT, an
 * ISO instant). Logins made before it carry over for {@link #CARRY}, then end with SESSION_ENDED_BY_UPDATE, which
 * people are told for {@link #TOLD} after. Unset: no cut-over yet, and nothing here does anything. Read once, at
 * startup: a malformed value stops the start in words, so a deploy rolls back.
 */
@Component
public class Cutover {

    /** U-219 A: carried-over logins last this long after the cut-over. */
    public static final Duration CARRY = Duration.ofDays(7);
    /** SWW-2: how long after they end a stale cookie is still told why. */
    public static final Duration TOLD = Duration.ofDays(14);

    private Instant at;                     // final but for the tests, which move it

    public Cutover(@Value("${app.release.cutover-at:}") String raw) {
        this.at = parse(raw);
    }

    /** Null for blank; an instant like 2026-12-20T10:00:00Z, else a start-stopping error in words. */
    public static Instant parse(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return Instant.parse(raw.strip());
        } catch (DateTimeParseException e) {
            throw new IllegalStateException("CLUBROOM_CUTOVER_AT must be an instant like 2026-12-20T10:00:00Z, not \""
                + raw.strip() + "\"", e);
        }
    }

    /** The cut-over, or null when none is set. */
    public Instant at() {
        return at;
    }

    /** Whether something made at {@code made} came before the cut-over (false when none is set). */
    public boolean before(Instant made) {
        return at != null && made != null && made.isBefore(at);
    }

    /**
     * Whether the cut-over has happened. FP-1 (the design lead): set ahead of time, nothing shows or ends until the
     * moment comes.
     */
    public boolean passed(Instant now) {
        return at != null && !now.isBefore(at);
    }

    /**
     * When a login started at {@code started} ends because of the update: the cut-over + 7 d, once the cut-over has
     * passed and if the login came before it; else null.
     */
    public Instant sessionEndsAt(Instant started, Instant now) {
        return passed(now) && before(started) ? at.plus(CARRY) : null;
    }

    /** Whether a login started at {@code started} has ended because of the update. */
    public boolean ended(Instant started, Instant now) {
        Instant end = sessionEndsAt(started, now);
        return end != null && !now.isBefore(end);
    }

    /** Whether a stale login cookie is still told why it ended (the 14 days after carried-over logins end). */
    public boolean telling(Instant now) {
        return passed(now) && !now.isBefore(at.plus(CARRY)) && now.isBefore(at.plus(CARRY).plus(TOLD));
    }
}
