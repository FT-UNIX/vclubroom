package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/** #1226: an account became a "Deleted account" placeholder (its row stays, its personal fields are gone). */
public record AccountDeleted(UUID userId, UUID by, Instant at) {
}
