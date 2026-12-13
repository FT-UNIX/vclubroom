package pt.vclubroom.membership.application;

import java.time.Instant;
import java.util.UUID;

import io.swagger.v3.oas.annotations.media.Schema;

/**
 * #1142: one person blocked from a club ("Blocked from {club}"). CB-3: who blocked them (null once they left the club)
 * and whether the viewer may lift it.
 */
public record BlockedMember(UUID userId, @Schema(types = {"string", "null"}) String login,
                            @Schema(types = {"string", "null"}) String displayName,
                            @Schema(types = {"string", "null"}) String avatarUrl,
                            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, types = {"object", "null"}) Blocker blockedBy,
                            Instant blockedAt,
                            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) boolean canUnblock) {

    /** The moderator who blocked them, with their highest role in the club now. */
    public record Blocker(UUID userId, @Schema(types = {"string", "null"}) String name, String role) { }
}
