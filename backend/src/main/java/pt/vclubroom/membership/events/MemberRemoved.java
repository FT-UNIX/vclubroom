package pt.vclubroom.membership.events;

import java.time.Instant;
import java.util.UUID;

/**
 * #1142, #1185: someone was removed from a club by someone else, to tell them (MEMBER_REMOVED): the reason and note
 * the moderator gave (free text; null for a plain removal), and whether they're now blocked from rejoining. Never says
 * who. MemberLeft still says that the membership ended, for everything else.
 */
public record MemberRemoved(UUID clubId, UUID userId, String reason, String note, boolean blocked, Instant at) {
}
