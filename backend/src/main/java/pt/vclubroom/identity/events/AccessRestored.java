package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/**
 * E37-S06: an admin restored someone's access. method: SIGN_IN_LINK (token goes in the emailed link) or
 * TEMPORARY_PASSWORD (token null). hasPassword (#1317): false for a 42-only account, told to change its 42 password.
 */
public record AccessRestored(UUID userId, String method, String token, Instant at, boolean hasPassword) {
}
