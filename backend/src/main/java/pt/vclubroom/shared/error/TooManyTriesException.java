package pt.vclubroom.shared.error;

/** Too many tries of something guessable (HTTP 429), with how long until the next one counts. */
public class TooManyTriesException extends DomainException {

    private final long retryAfterSeconds;

    public TooManyTriesException(String code, String message, long retryAfterSeconds) {
        super(code, message);
        this.retryAfterSeconds = retryAfterSeconds;
    }

    public long retryAfterSeconds() {
        return retryAfterSeconds;
    }
}
