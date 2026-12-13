package pt.vclubroom.club.web;

import jakarta.validation.Valid;
import java.util.UUID;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.club.api.ClubStatus;
import pt.vclubroom.club.application.ClubQueryService;
import pt.vclubroom.club.application.ClubService;
import pt.vclubroom.club.application.RevivalService;
import pt.vclubroom.club.domain.RevivalStatus;
import pt.vclubroom.club.web.dto.ClubResponse;
import pt.vclubroom.club.web.dto.ReasonRequest;
import pt.vclubroom.club.web.dto.RevivalRequestResponse;
import pt.vclubroom.shared.security.AuthenticatedUser;
import pt.vclubroom.shared.web.PageResponse;

/** All routes under /api/admin/** additionally require ROLE_ADMIN in the security filter chain. */
@RestController
@RequestMapping("/api/admin")
class ClubAdminController {

    private final ClubService clubs;
    private final ClubQueryService queries;
    private final RevivalService revivals;

    private final pt.vclubroom.audit.api.AuditTrail audit;
    private final pt.vclubroom.club.application.ArchivePreviewService previews;

    ClubAdminController(ClubService clubs, ClubQueryService queries, RevivalService revivals, pt.vclubroom.audit.api.AuditTrail audit,
                        pt.vclubroom.club.application.ArchivePreviewService previews) {
        this.audit = audit;
        this.previews = previews;
        this.clubs = clubs;
        this.queries = queries;
        this.revivals = revivals;
    }

    @GetMapping("/clubs")
    PageResponse<pt.vclubroom.club.web.dto.AdminClubResponse> list(
            @RequestParam(name = "status", defaultValue = "PENDING_APPROVAL") ClubStatus status,
            @RequestParam(name = "ownerless", defaultValue = "false") boolean ownerless,            // E34-S06: orphaned clubs only
            @RequestParam(name = "page", defaultValue = "0") int page,
            @RequestParam(name = "size", defaultValue = "20") int size) {
        var result = queries.byStatusWithOwners(status, ownerless, page, size);
        return new PageResponse<>(result.items().stream()
                .map(e -> new pt.vclubroom.club.web.dto.AdminClubResponse(ClubResponse.from(e.getKey()), e.getValue())).toList(),
            result.page(), result.size(), result.totalElements());
    }

    @PostMapping("/clubs/{clubId}/approve")
    @org.springframework.transaction.annotation.Transactional
    ClubResponse approve(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId) {
        ClubResponse club = ClubResponse.from(clubs.approve(me.actor(), clubId));
        audit.record(me.userId(), "CLUB_APPROVED", "CLUB", clubId, club.name());                                   // E35
        return club;
    }

    @PostMapping("/clubs/{clubId}/reject")
    @org.springframework.transaction.annotation.Transactional
    ClubResponse reject(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                        @Valid @RequestBody ReasonRequest body) {
        ClubResponse club = ClubResponse.from(clubs.reject(me.actor(), clubId, body.reason()));
        audit.record(me.userId(), "CLUB_REJECTED", "CLUB", clubId.toString(), club.name(), java.util.Map.of("reason", body.reason()));
        return club;
    }

    @PostMapping("/clubs/{clubId}/archive")
    @org.springframework.transaction.annotation.Transactional
    ClubResponse archive(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                         @Valid @RequestBody ReasonRequest body) {
        ClubResponse club = ClubResponse.from(clubs.archive(me.actor(), clubId, body.reason()));
        audit.record(me.userId(), "CLUB_ARCHIVED", "CLUB", clubId.toString(), club.name(), java.util.Map.of("by", "ADMIN", "reason", body.reason()));
        return club;
    }

    /** #1206 (CM2-7, AC-11): restore within 30 days of the archival; the reason goes to the audit log. */
    @PostMapping("/clubs/{clubId}/restore")
    @org.springframework.transaction.annotation.Transactional
    ClubResponse restore(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                         @RequestBody(required = false) RestoreRequest body) {
        String reason = body == null || body.reason() == null ? "" : body.reason().strip();
        if (reason.isEmpty()) {
            throw new pt.vclubroom.shared.error.InvalidRequestException("REASON_REQUIRED", "Say why, for the audit log.");
        }
        if (reason.length() > RESTORE_REASON) {
            throw new pt.vclubroom.shared.error.InvalidRequestException("REASON_TOO_LONG",
                "Use " + RESTORE_REASON + " characters or fewer for the reason.");
        }
        ClubResponse club = ClubResponse.from(clubs.restore(me.actor(), clubId, true));
        audit.record(me.userId(), "CLUB_RESTORED", "CLUB", clubId.toString(), club.name(),
            java.util.Map.of("by", "ADMIN", "reason", reason));
        return club;
    }

    /** The admin console's limit for a restore's reason (CM2-7). */
    private static final int RESTORE_REASON = 500;

    record RestoreRequest(String reason) { }

    /** #1206 (R6D-7): what archiving would do, for the admin's confirm. */
    @GetMapping("/clubs/{clubId}/archive-preview")
    pt.vclubroom.club.application.ArchivePreview archivePreview(@AuthenticationPrincipal AuthenticatedUser me,
                                                                @PathVariable("clubId") UUID clubId) {
        return previews.preview(me.actor(), clubId);
    }

    @GetMapping("/revival-requests")
    PageResponse<RevivalRequestResponse> revivals(@AuthenticationPrincipal AuthenticatedUser me,
                                                  @RequestParam(name = "status", defaultValue = "PENDING") RevivalStatus status,
                                                  @RequestParam(name = "page", defaultValue = "0") int page,
                                                  @RequestParam(name = "size", defaultValue = "20") int size) {
        var result = revivals.byStatus(me.actor(), status, page, size);
        return new PageResponse<>(result.items().stream().map(RevivalRequestResponse::from).toList(),
            result.page(), result.size(), result.totalElements());
    }

    @PostMapping("/revival-requests/{requestId}/approve")
    @org.springframework.transaction.annotation.Transactional
    ClubResponse approveRevival(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("requestId") UUID requestId) {
        ClubResponse club = ClubResponse.from(revivals.approve(me.actor(), requestId));
        audit.record(me.userId(), "CLUB_REVIVED", "CLUB", club.id().toString(), club.name(), java.util.Map.of("requestId", requestId.toString()));
        return club;
    }

    @PostMapping("/revival-requests/{requestId}/reject")
    @org.springframework.transaction.annotation.Transactional
    RevivalRequestResponse rejectRevival(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("requestId") UUID requestId,
                                         @Valid @RequestBody ReasonRequest body) {
        RevivalRequestResponse request = RevivalRequestResponse.from(revivals.reject(me.actor(), requestId, body.reason()));
        audit.record(me.userId(), "CLUB_REVIVAL_REJECTED", "CLUB", request.clubId().toString(), request.clubName(),
            java.util.Map.of("requestId", requestId.toString(), "reason", body.reason()));
        return request;
    }
}
