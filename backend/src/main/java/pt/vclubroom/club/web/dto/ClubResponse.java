package pt.vclubroom.club.web.dto;

import static io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

import pt.vclubroom.club.application.ClubDetails;

public record ClubResponse(UUID id, String slug, String name, String tagline, String description, String category,
                           List<String> tags, String avatarUrl, String bannerUrl, String status, String joinPolicy,
                           UUID founderId, int currentEra, String reviewNote, Instant createdAt,
                           List<ClubEraResponse> eras,
                           // #1206 (AD-1): until when Restore works, by the rule the restore itself checks; null when it can't
                           @Schema(requiredMode = REQUIRED, types = {"string", "null"}, format = "date-time") Instant restorableUntil,
                           @Schema(requiredMode = REQUIRED, types = {"string", "null"}) String archivedBy,
                           @Schema(requiredMode = REQUIRED, types = {"string", "null"}) String archiveReason) {

    public static ClubResponse from(ClubDetails d) {
        return new ClubResponse(d.id(), d.slug(), d.name(), d.tagline(), d.description(), d.category(), d.tags(),
            d.avatarUrl(), d.bannerUrl(), d.status().name(), d.joinPolicy().name(), d.founderId(),
            d.currentEra(), d.reviewNote(), d.createdAt(),
            d.eras().stream().map(ClubEraResponse::from).toList(), d.restorableUntil(), d.archivedBy(), d.archiveReason());
    }
}