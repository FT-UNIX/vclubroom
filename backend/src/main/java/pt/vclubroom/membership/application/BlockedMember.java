package pt.vclubroom.membership.application;

import java.time.Instant;
import java.util.UUID;

import io.swagger.v3.oas.annotations.media.Schema;

/** #1142: one person blocked from a club ("Blocked from {club}"). */
public record BlockedMember(UUID userId, @Schema(types = {"string", "null"}) String login,
                            @Schema(types = {"string", "null"}) String displayName,
                            @Schema(types = {"string", "null"}) String avatarUrl, UUID blockedBy, Instant blockedAt) {
}
