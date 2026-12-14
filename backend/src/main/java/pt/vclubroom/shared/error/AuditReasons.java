package pt.vclubroom.shared.error;

/**
 * Why an admin did something, for the audit log (U-21, #1251): required, and at most 500 characters as Java counts
 * them (UTF-16 units, as the apps' counters do, PT-31). Never cut short: a reason that's too long is refused.
 *
 * <p>Not for club decisions: rejecting a club, archiving it and rejecting a revival keep club/web/dto/ReasonRequest
 * (up to 1,000), on purpose. That reason is shown to the club's people, not only logged, so it's longer and keeps its
 * own rule; don't fold it into this one.
 */
public final class AuditReasons {

    public static final int MAX = 500;

    private AuditReasons() {
    }

    /** The reason, stripped; REASON_REQUIRED when there's none, REASON_TOO_LONG past {@link #MAX}. */
    public static String require(String reason) {
        if (reason == null || reason.isBlank()) {
            throw new InvalidRequestException("REASON_REQUIRED", "Add a reason. It goes in the audit log.");   // F496-1
        }
        return limit(reason);
    }

    /** As {@link #require}, but none is fine: null. */
    public static String optional(String reason) {
        return reason == null || reason.isBlank() ? null : limit(reason);
    }

    private static String limit(String reason) {
        String r = reason.strip();
        if (r.length() > MAX) {
            throw new InvalidRequestException("REASON_TOO_LONG", "Use " + MAX + " characters or fewer for the reason.");
        }
        return r;
    }
}
