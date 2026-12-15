package pt.vclubroom.membership.api;

import java.util.Set;
import java.util.UUID;
import pt.vclubroom.shared.security.Actor;

/**
 * Single entry point for club-level authorization. Every module asks here; nobody reads
 * membership tables directly. This is also the one place where a permission cache can be added.
 */
public interface ClubAuthorization {

    boolean isActiveMember(UUID clubId, UUID userId);

    /** #1142: blocked from this club, so they can't write in it or answer its events, whatever its spaces' rules. */
    boolean isBlocked(UUID clubId, UUID userId);

    boolean isOwner(UUID clubId, UUID userId);

    /** The club's owners, by when they joined (HO-5's "Marta, Rui and Bea own it now."). */
    java.util.List<UUID> ownersOf(UUID clubId);

    /** Raw effective permissions (union of held roles; all for owners and admins), regardless of club status. */
    Set<ClubPermission> permissionsOf(UUID clubId, Actor actor);

    boolean hasPermission(UUID clubId, Actor actor, ClubPermission permission);

    /**
     * For management/write actions: the club must be ACTIVE (BR-02) and the actor must hold the permission.
     * @throws pt.vclubroom.shared.error.BusinessRuleException CLUB_NOT_ACTIVE
     * @throws pt.vclubroom.shared.error.ForbiddenException    PERMISSION_DENIED
     */
    void require(UUID clubId, Actor actor, ClubPermission permission);

    Set<UUID> activeMemberIds(UUID clubId);

    /** Users holding a permission (owners included) — e.g. who gets notified about a join request. */
    Set<UUID> holdersOf(UUID clubId, ClubPermission permission);

    Set<UUID> clubIdsOf(UUID userId);

    /**
     * BR-14b for other modules (#1519: taking someone out of a group): acting on a member needs every permission they
     * hold. Owners and admins hold every permission.
     *
     * @throws pt.vclubroom.shared.error.ForbiddenException MEMBER_ABOVE_YOU
     */
    void ensureNotAbove(UUID clubId, Actor actor, UUID userId);
}
