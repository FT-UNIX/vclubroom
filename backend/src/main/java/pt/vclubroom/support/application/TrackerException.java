package pt.vclubroom.support.application;

/**
 * The tracker couldn't take something. refused (#1200): the trouble is with this one item (a label it needs is missing,
 * the tracker rejected its content), so the others still go; otherwise the tracker itself is down and the run stops.
 */
public class TrackerException extends RuntimeException {

    private final boolean refused;

    public TrackerException(String message, Throwable cause) {
        this(message, cause, false);
    }

    public TrackerException(String message, Throwable cause, boolean refused) {
        super(message, cause);
        this.refused = refused;
    }

    public boolean refused() {
        return refused;
    }
}
