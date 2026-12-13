package pt.vclubroom.identity.api;

import java.time.Instant;
import java.util.Optional;

/**
 * #1363 (FD-3, LG-3): whether 42 accepts Clubroom's own app, from a client-credentials check every few minutes and
 * from refused logins. Empty when nothing's known yet (no 42 app configured, or no check has run).
 */
public interface FortyTwoApp {

    enum State {
        /** 42 gave us a token. */
        WORKING,
        /** 42 refuses our app: its secret expired or was revoked (invalid_client, unauthorized_client). */
        REFUSED,
        /** 42 doesn't answer, or answers with errors. */
        DOWN
    }

    /** since: when this state began; checkedAt: the last check or login that confirmed it. */
    record Status(State state, Instant since, Instant checkedAt) {
    }

    Optional<Status> status();
}
