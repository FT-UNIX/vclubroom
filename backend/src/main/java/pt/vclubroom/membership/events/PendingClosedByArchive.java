package pt.vclubroom.membership.events;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * #1206 (R6D-7): an archival closed these people's join requests and invitations to co-own the club; notification
 * tells each of them. Raised once: a second delivery of the archival finds nothing pending.
 */
public record PendingClosedByArchive(UUID clubId, String clubName, List<UUID> requesters, List<UUID> invitees,
                                     Instant occurredAt) {
}
