package pt.vclubroom.membership.application;

import java.time.Instant;
import java.util.UUID;

import io.swagger.v3.oas.annotations.media.Schema;

/** #1369: one of my join requests still waiting for the club's answer, for my clubs list ("Waiting for an answer"). */
public record MyJoinRequest(UUID requestId, UUID clubId, String slug, String name,
                            @Schema(types = {"string", "null"}) String avatarUrl, Instant requestedAt) {
}
