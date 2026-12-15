package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/**
 * #1188 (SD-2, DE-1): someone did something that matters to their account's safety from a session: TOKEN_CREATED
 * (name: the token's), OTHER_DEVICES_LOGGED_OUT. They're told in the app and by email, whoever it was. hasPassword: the
 * account has a Clubroom password (else it signs in with 42), which decides what the notice tells them to change.
 */
public record SecurityActionTaken(UUID userId, String action, String name, Instant at, boolean hasPassword) {
}
