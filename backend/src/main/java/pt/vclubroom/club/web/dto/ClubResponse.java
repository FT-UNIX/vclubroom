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
                           // #1206 (AD-1), #1393 (CM2-11): until when this caller can restore it; null when they can't
                           @Schema(requiredMode = REQUIRED, types = {"string", "null"}, format = "date-time") Instant restoreUntil,
                           // #1206 (OA-2): the restore window is open, whoever archived it and whoever asks
                           @Schema(requiredMode = REQUIRED) boolean restorable,
                           @Schema(requiredMode = REQUIRED, types = {"string", "null"}) String archivedBy,
                           @Schema(requiredMode = REQUIRED, types = {"string", "null"}) String archiveReason,
                           @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
                           Boolean blocked) {

    public static ClubResponse from(ClubDetails d) {
        return new ClubResponse(d.id(), d.slug(), d.name(), d.tagline(), d.description(), d.category(), d.tags(),
            d.avatarUrl(), d.bannerUrl(), d.status().name(), d.joinPolicy().name(), d.founderId(),
            d.currentEra(), d.reviewNote(), d.createdAt(),
            d.eras().stream().map(ClubEraResponse::from).toList(), d.restoreUntil(), d.restoreUntil() != null, d.archivedBy(),
            d.archiveReason(), d.blocked());     // #1142: blocked on a club's page only
    }

    /** The same club for a caller who can't restore it. */
    public ClubResponse withoutRestore() {
        return new ClubResponse(id, slug, name, tagline, description, category, tags, avatarUrl, bannerUrl, status, joinPolicy,
            founderId, currentEra, reviewNote, createdAt, eras, null, restorable, archivedBy, archiveReason, blocked);
    }
}