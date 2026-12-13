package pt.vclubroom.club.events;

import java.time.Instant;
import java.util.UUID;

/**
 * An admin approved a club: it is ACTIVE and era 1 has started. Membership makes the founder Owner (E07-S01).
 * joinPolicy: its join setting then, for the General space's start (#1350); null in events from before it.
 */
public record ClubApproved(UUID clubId, String slug, String name, UUID founderId, UUID approvedBy,
                           int era, Instant occurredAt, pt.vclubroom.club.api.JoinPolicy joinPolicy) {

    public ClubApproved(UUID clubId, String slug, String name, UUID founderId, UUID approvedBy, int era, Instant occurredAt) {
        this(clubId, slug, name, founderId, approvedBy, era, occurredAt, null);
    }
}
