package pt.vclubroom.membership.events;

import java.time.Instant;
import java.util.UUID;

/**
 * reason: LEFT | REMOVED. For a removal (#1519, for #1548's notice): removalReason, why (moderation removals only, when
 * the remover said), and forModeration (CF-2).
 */
public record MemberLeft(UUID clubId, UUID userId, UUID membershipId, String reason, UUID by, Instant occurredAt,
                         String removalReason, boolean forModeration) {

    public MemberLeft(UUID clubId, UUID userId, UUID membershipId, String reason, UUID by, Instant occurredAt) {
        this(clubId, userId, membershipId, reason, by, occurredAt, null, false);
    }
}
