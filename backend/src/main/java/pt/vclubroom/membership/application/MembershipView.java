package pt.vclubroom.membership.application;

import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import pt.vclubroom.membership.api.ClubPermission;

/**
 * The viewer's relation to one club (GET /api/clubs/{clubId}/membership/me). The SPA shows or hides controls
 * with it; the backend checks every action again anyway.
 */
public record MembershipView(boolean member, boolean owner, List<RoleView> roles, Set<ClubPermission> permissions,
                             PendingRequest pendingRequest, PendingInvitation pendingInvitation, boolean mustAsk,
                             boolean blocked,   // #1142: they can't join, ask or use an invite link here
                             List<CoOwner> coOwners) {

    /**
     * #1253 (club-handover-2.md:43): to an owner only, the club's other owners and the day each last logged in (null if
     * never), for Step down's "Rui hasn't logged in since June." Empty for anyone else.
     */
    public record CoOwner(UUID userId,
                          @io.swagger.v3.oas.annotations.media.Schema(types = {"string", "null"}, format = "date")
                          java.time.LocalDate lastLoginOn) { }

    public record RoleView(UUID id, String name, String color, boolean system) { }

    public record PendingRequest(UUID id, Instant createdAt) { }

    public record PendingInvitation(UUID id, boolean transfer, Instant expiresAt) { }
}
