package pt.vclubroom.membership.events;

import java.time.Instant;
import java.util.UUID;

/** Someone asked to join; {@code message} is what they wrote with it, if anything (#1422: the push's text). */
public record JoinRequested(UUID requestId, UUID clubId, UUID userId, String message, Instant occurredAt) {

    public JoinRequested(UUID requestId, UUID clubId, UUID userId, Instant occurredAt) {
        this(requestId, clubId, userId, null, occurredAt);
    }
}
