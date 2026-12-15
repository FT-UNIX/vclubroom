package pt.vclubroom.membership.events;

import java.time.Instant;
import java.util.UUID;

/** reason: ADMIN | REVIVAL */
public record OwnerRemoved(UUID clubId, UUID userId, String reason, UUID by, Instant occurredAt, String note) {

    /** note: an admin's reason, for the notice (HO-5). */
    public OwnerRemoved(UUID clubId, UUID userId, String reason, UUID by, Instant occurredAt) {
        this(clubId, userId, reason, by, occurredAt, null);
    }
}
