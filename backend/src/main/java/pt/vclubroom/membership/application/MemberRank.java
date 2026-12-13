package pt.vclubroom.membership.application;

import java.util.EnumSet;
import java.util.Set;
import java.util.UUID;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.membership.domain.ClubRole;
import pt.vclubroom.membership.persistence.ClubRoleRepository;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.security.Actor;

/**
 * Acting on another member (BR-14b): changing their roles or removing them needs every permission they hold. Otherwise
 * a member who may manage roles could strip a more powerful one, and one who may remove members could remove them.
 * Owners and admins hold every permission, so they are never stopped here.
 */
final class MemberRank {

    private MemberRank() {
    }

    /** Whether the actor holds every permission the person's roles give them (none when they left: always). */
    static boolean covers(ClubAuthorization authorization, ClubRoleRepository roles, UUID clubId, Actor actor, UUID userId) {
        Set<ClubPermission> theirs = EnumSet.noneOf(ClubPermission.class);
        roles.findHeldRoles(clubId, userId).stream().map(ClubRole::effectivePermissions).forEach(theirs::addAll);
        return authorization.permissionsOf(clubId, actor).containsAll(theirs);
    }

    static void ensureNotAbove(ClubAuthorization authorization, ClubRoleRepository roles, UUID clubId, Actor actor, UUID userId) {
        Set<ClubPermission> theirs = EnumSet.noneOf(ClubPermission.class);
        roles.findHeldRoles(clubId, userId).stream().map(ClubRole::effectivePermissions).forEach(theirs::addAll);
        if (!authorization.permissionsOf(clubId, actor).containsAll(theirs)) {
            throw new ForbiddenException("MEMBER_ABOVE_YOU", "You can only act on members whose permissions you also have.");
        }
    }
}
