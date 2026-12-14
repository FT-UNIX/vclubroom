package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/**
 * U-15: something about someone's Clubroom name or 42 login they should hear about. kind: NAME_ASSIGNED (logins were
 * hidden and their name was made from their display name), SHOWN_AGAIN (logins show for everyone again), HIDDEN_BY_ADMIN,
 * SHOWN_BY_ADMIN, NAME_RECLAIMED (FD-12: it was a 42 student's login, ftLogin, and went to them; handle is the new one).
 */
public record ClubroomNameNotice(UUID userId, String kind, String handle, String ftLogin, Instant at) {
}
