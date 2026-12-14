package pt.vclubroom.social.application;

import java.time.Instant;
import java.util.UUID;

/**
 * Someone's presence as a viewer sees it (E32-S06). state: ONLINE, AWAY, BUSY or OFFLINE. text and emoji: their custom
 * status, while it lasts (none for someone shown offline because they're invisible or across a block).
 */
public record PresenceView(UUID userId, String state, String text, String emoji, Instant expiresAt,
                           @io.swagger.v3.oas.annotations.media.Schema(types = {"string", "null"}, format = "date-time",
                               description = "#1190 (FC-10): when Busy ends, for BUSY only; null if it lasts until turned off")
                           Instant busyUntil) {
}
