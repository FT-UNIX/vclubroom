package pt.vclubroom.membership.events;

import java.time.Instant;
import java.util.UUID;

/**
 * reason: FOUNDER | INVITATION | REVIVAL | ADMIN. transfer: an accepted invitation whose inviter stepped down; note: an
 * admin's reason, for the notice (HO-5).
 */
public record OwnerAdded(UUID clubId, UUID userId, String reason, UUID by, Instant occurredAt, boolean transfer, String note) {

    public OwnerAdded(UUID clubId, UUID userId, String reason, UUID by, Instant occurredAt) {
        this(clubId, userId, reason, by, occurredAt, false, null);
    }
}
