package pt.vclubroom.club.events;

import java.time.Instant;
import java.util.UUID;

/**
 * #1206 (CM2-7): an archived club opened again within 30 days, in the same era with the same owners. Notification tells
 * the members; what the archival closed (requests, invitations, invite links, events, goals) stays closed.
 * Discovery follows ClubProfileUpdated.
 */
public record ClubRestored(UUID clubId, String name, int era, UUID restoredBy, Instant occurredAt, String by) {

    /** by (#1206): OWNERS, or ADMIN when Clubroom's admins restored it (their console only). */
    public boolean byOwners() {
        return "OWNERS".equals(by);
    }
}
