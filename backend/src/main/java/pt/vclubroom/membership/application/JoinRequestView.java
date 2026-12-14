package pt.vclubroom.membership.application;

import java.time.Instant;
import java.util.UUID;
import pt.vclubroom.identity.api.UserSummary;

/** A request in a club's queue. requester is null only if the user no longer exists in identity. */
/**
 * removedAt (#1519, JR-1): when the club last removed them, if that's how their last membership ended; removalReason:
 * why, for approvers who also moderate content (CONTENT_MODERATE), else null.
 */
public record JoinRequestView(UUID id, UUID userId, UserSummary requester, String message, Instant createdAt, Instant removedAt,
                              String removalReason) {
}
