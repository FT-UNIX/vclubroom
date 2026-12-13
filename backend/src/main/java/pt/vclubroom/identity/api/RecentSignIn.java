package pt.vclubroom.identity.api;

import jakarta.servlet.http.HttpServletRequest;
import java.util.UUID;

/**
 * #1188 (SD-2, DE-1): for other modules' sensitive actions on a session (a new calendar feed link): the session's
 * sign-in or confirmation must be under 10 minutes old, else 403 SIGN_IN_AGAIN; and the person is told it happened.
 */
public interface RecentSignIn {

    void require(HttpServletRequest request);

    /** A security notice, in the app and by email: action names the event (CALENDAR_FEED_RESET). */
    void tell(UUID userId, String action);
}
