package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/** #1215 (MO-4): an admin enabled a disabled account again; their club roles count again. */
public record AccountEnabled(UUID userId, UUID by, Instant at) {
}
