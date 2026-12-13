package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/**
 * #1215 (MO-4): an admin disabled an account. Their club roles and Community moderation stop counting while it lasts,
 * the invite links they made are revoked, the events they host go to the club's owners, and, when removePostsSince is
 * set (the last 24 hours, 7 days, or everything: Instant.EPOCH), what they wrote since then is removed.
 */
public record AccountDisabled(UUID userId, UUID by, Instant at, Instant removePostsSince) {
}
