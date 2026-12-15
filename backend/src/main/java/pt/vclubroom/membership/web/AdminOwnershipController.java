package pt.vclubroom.membership.web;

import jakarta.validation.Valid;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.membership.application.OwnershipService;
import pt.vclubroom.membership.web.dto.AssignOwnerRequest;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** D-22: admins rescue a club's ownership. /api/admin/** requires ROLE_ADMIN (SecurityConfig); the service checks again. */
@RestController
@RequestMapping("/api/admin/clubs/{clubId}/owners")
class AdminOwnershipController {

    private final OwnershipService ownership;

    private final pt.vclubroom.audit.api.AuditTrail audit;
    private final pt.vclubroom.club.api.ClubCatalog clubs;

    AdminOwnershipController(OwnershipService ownership, pt.vclubroom.audit.api.AuditTrail audit, pt.vclubroom.club.api.ClubCatalog clubs) {
        this.ownership = ownership;
        this.audit = audit;
        this.clubs = clubs;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.NO_CONTENT)
@org.springframework.transaction.annotation.Transactional
    void assign(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                @Valid @RequestBody AssignOwnerRequest request) {
        String reason = pt.vclubroom.shared.error.AuditReasons.require(request.reason());   // #496 (U-21, R9A): before acting
        ownership.assignOwner(me.actor(), clubId, request.userId(), reason);
        audit.record(me.userId(), "CLUB_OWNER_ADDED", "CLUB", clubId.toString(), clubs.findById(clubId).map(c -> c.name()).orElse(null),
            java.util.Map.of("userId", request.userId().toString(), "reason", reason));                                  // E35
    }

    @DeleteMapping("/{userId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
@org.springframework.transaction.annotation.Transactional
    void remove(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                @PathVariable("userId") UUID userId,
                @org.springframework.web.bind.annotation.RequestBody(required = false) RemoveOwnerRequest request) {
        // #496 (U-21, R9A): a reason in the body, never the URL (F384-6, R9A-7), as deleting a campus group
        String reason = pt.vclubroom.shared.error.AuditReasons.require(request == null ? null : request.reason());
        ownership.removeOwner(me.actor(), clubId, userId, reason);
        audit.record(me.userId(), "CLUB_OWNER_REMOVED", "CLUB", clubId.toString(), clubs.findById(clubId).map(c -> c.name()).orElse(null),
            java.util.Map.of("userId", userId.toString(), "reason", reason));
    }

    record RemoveOwnerRequest(String reason) { }
}
