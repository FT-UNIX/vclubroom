package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/**
 * E37-S01: someone's ways to sign in changed. change: FORTY_TWO_LINKED, FORTY_TWO_UNLINKED, PASSWORD_SET,
 * PASSWORD_CHANGED or PASSWORD_REMOVED; ftLogin is the 42 login concerned, when there is one. tokensLeft and appsLeft
 * (#1332, SF-3): what can still act as them after a password change, for the notice; zero otherwise.
 */
public record SignInMethodChanged(UUID userId, String change, String ftLogin, Instant at, int tokensLeft, int appsLeft) {

    public SignInMethodChanged(UUID userId, String change, String ftLogin, Instant at) {
        this(userId, change, ftLogin, at, 0, 0);
    }
}
