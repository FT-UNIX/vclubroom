package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/**
 * E37-S01: someone's ways to sign in changed. change: FORTY_TWO_LINKED, FORTY_TWO_UNLINKED, PASSWORD_SET,
 * PASSWORD_CHANGED or PASSWORD_REMOVED; ftLogin is the 42 login concerned, when there is one. accessKept (#1399,
 * DE-1b): the password changed, and the person chose to keep the personal access tokens and app access they have.
 */
public record SignInMethodChanged(UUID userId, String change, String ftLogin, Instant at, boolean tokensKept, boolean appsKept,
                                  boolean calendarLinkKept) {

    public SignInMethodChanged(UUID userId, String change, String ftLogin, Instant at) {
        this(userId, change, ftLogin, at, false, false, false);
    }

    /** Whether anything that works without the password was kept (#1399: what, for the notice's line). */
    public boolean accessKept() {
        return tokensKept || appsKept || calendarLinkKept;
    }
}
