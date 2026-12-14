package pt.vclubroom.club.web;

import jakarta.validation.Valid;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import java.util.UUID;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.club.application.ClubQueryService;
import pt.vclubroom.club.application.ClubService;
import pt.vclubroom.club.web.dto.ClubEraResponse;
import pt.vclubroom.club.web.dto.ClubResponse;
import pt.vclubroom.club.web.dto.CreateClubRequest;
import pt.vclubroom.club.web.dto.UpdateClubRequest;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** /api/** requires a logged-in user (SecurityConfig). */
@RestController
class ClubController {

    private final ClubService clubs;
    private final ClubQueryService queries;
    private final pt.vclubroom.club.application.ArchivePreviewService previews;
    private final pt.vclubroom.audit.api.AuditTrail audit;
    private final pt.vclubroom.club.spi.ClubManagementGuard guard;

    ClubController(ClubService clubs, ClubQueryService queries, pt.vclubroom.club.application.ArchivePreviewService previews,
                   pt.vclubroom.audit.api.AuditTrail audit, pt.vclubroom.club.spi.ClubManagementGuard guard) {
        this.guard = guard;
        this.clubs = clubs;
        this.queries = queries;
        this.previews = previews;
        this.audit = audit;
    }

    /**
     * #1206 (AD-1): the club as this caller sees it. restoreUntil only when they may restore it: an admin, or an owner
     * of a club its owners archived.
     */
    private ClubResponse shown(pt.vclubroom.club.application.ClubDetails details, AuthenticatedUser me) {
        ClubResponse club = ClubResponse.from(details);
        boolean mayRestore = club.restoreUntil() != null && (me.actor().admin()
            || "OWNERS".equals(club.archivedBy()) && guard.isOwner(club.id(), me.userId()));
        return mayRestore || club.restoreUntil() == null ? club : club.withoutRestore();
    }

    /** #1393: an owner's optional reason, shown to members. */
    record OwnerArchiveRequest(String reason) { }       // optional, up to 500 (AuditReasons, PT-31)

    /** #1393 (U-291 A): owners archive their own club; same effects as an admin's archival, restorable for 30 days. */
    @PostMapping("/api/clubs/{clubId}/archive")
    @org.springframework.transaction.annotation.Transactional
    ClubResponse archiveAsOwner(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                                @Valid @org.springframework.web.bind.annotation.RequestBody(required = false) OwnerArchiveRequest request) {
        ClubResponse club = shown(clubs.archiveAsOwner(me.actor(), clubId, request == null ? null : request.reason()), me);
        var details = new java.util.LinkedHashMap<String, Object>();
        details.put("by", "OWNERS");
        if (club.archiveReason() != null) {
            details.put("reason", club.archiveReason());
        }
        audit.record(me.userId(), "CLUB_ARCHIVED", "CLUB", clubId.toString(), club.name(), details);
        return club;
    }

    /** #1206, #1393: owners restore the club they archived, within 30 days. */
    @PostMapping("/api/clubs/{clubId}/restore")
    @org.springframework.transaction.annotation.Transactional
    ClubResponse restoreAsOwner(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                                @org.springframework.web.bind.annotation.RequestBody(required = false) OwnerArchiveRequest request) {
        String why = pt.vclubroom.shared.error.AuditReasons.optional(request == null ? null : request.reason());   // A1206-2
        ClubResponse club = shown(clubs.restore(me.actor(), clubId, false), me);
        var details = new java.util.LinkedHashMap<String, Object>();
        details.put("by", "OWNERS");
        if (why != null) {
            details.put("reason", why);
        }
        audit.record(me.userId(), "CLUB_RESTORED", "CLUB", clubId.toString(), club.name(), details);
        return club;
    }

    /** #1393: what archiving would do, for the confirm. */
    @GetMapping("/api/clubs/{clubId}/archive-preview")
    pt.vclubroom.club.application.ArchivePreview archivePreview(@AuthenticationPrincipal AuthenticatedUser me,
                                                                @PathVariable("clubId") UUID clubId) {
        return previews.preview(me.actor(), clubId);
    }

    @PostMapping("/api/clubs")
    @ResponseStatus(HttpStatus.CREATED)
    ClubResponse requestCreation(@AuthenticationPrincipal AuthenticatedUser me,
                                 @Valid @RequestBody CreateClubRequest request) {
        return shown(clubs.requestCreation(me.actor(), request.toCommand()), me);
    }

    @GetMapping("/api/clubs/{idOrSlug}")
    ClubResponse get(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("idOrSlug") String idOrSlug) {
        return shown(queries.get(me.actor(), idOrSlug), me);
    }

    @PatchMapping("/api/clubs/{clubId}")
    ClubResponse update(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                        @Valid @RequestBody UpdateClubRequest request) {
        return shown(clubs.updateProfile(me.actor(), clubId, request.toCommand()), me);
    }

    /** Who ran the club when: same visibility as the club itself (club.md §7). */
    record SlugRequest(String slug) { }

    /** E04-S05: change the club's address; the old one keeps working. */
    @org.springframework.web.bind.annotation.PutMapping("/api/clubs/{clubId}/slug")
    ClubResponse changeSlug(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                            @org.springframework.web.bind.annotation.RequestBody SlugRequest request) {
        return shown(clubs.changeSlug(me.actor(), clubId, request == null ? null : request.slug()), me);
    }

    @GetMapping("/api/clubs/{idOrSlug}/eras")
    List<ClubEraResponse> eras(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("idOrSlug") String idOrSlug) {
        return queries.get(me.actor(), idOrSlug).eras().stream().map(ClubEraResponse::from).toList();
    }

    @GetMapping("/api/me/club-requests")
    List<ClubResponse> myRequests(@AuthenticationPrincipal AuthenticatedUser me) {
        return queries.myRequests(me.actor()).stream().map(d -> shown(d, me)).toList();
    }
}
