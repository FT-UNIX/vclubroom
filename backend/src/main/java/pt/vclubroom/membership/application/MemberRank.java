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
 * Acting on another member (BR-14b): changing their roles or removing them needs every permission they hold and at
 * least one more (U-299 A): otherwise a member who may manage roles could strip a more powerful one, and two moderators
 * could remove each other. Owners and admins are above everyone, so they are never stopped here.
 */
final class MemberRank {

    private MemberRank() {
    }

    /** Whether the actor holds every permission the person's roles give them (none when they left: always). */
    static boolean covers(ClubAuthorization authorization, ClubRoleRepository roles, UUID clubId, Actor actor, UUID userId) {
        return authorization.permissionsOf(clubId, actor).containsAll(permissionsOf(roles, clubId, userId));
    }

    static void ensureNotAbove(ClubAuthorization authorization, ClubRoleRepository roles, UUID clubId, Actor actor, UUID userId,
                               java.util.function.Function<UUID, String> nameOf) {
        if (actor.admin() || actor.userId().equals(userId) || authorization.isOwner(clubId, actor.userId())) {
            return;                                                             // yourself: never above you
        }
        Set<ClubPermission> mine = authorization.permissionsOf(clubId, actor);
        Set<ClubPermission> theirs = permissionsOf(roles, clubId, userId);
        if (!mine.containsAll(theirs)) {
            throw new ForbiddenException("MEMBER_ABOVE_YOU", "You can only act on members whose permissions you also have.");
        }
        if (!strictlyMore(mine, theirs)) {
            throw new ForbiddenException("MEMBER_ABOVE_YOU",
                nameOf.apply(userId) + " has the same powers as you, so only an owner can change their roles or remove them.");
        }
    }

    /** Everything a member's roles give them in the club. */
    static Set<ClubPermission> permissionsOf(ClubRoleRepository roles, UUID clubId, UUID userId) {
        Set<ClubPermission> theirs = EnumSet.noneOf(ClubPermission.class);
        roles.findHeldRoles(clubId, userId).stream().map(ClubRole::effectivePermissions).forEach(theirs::addAll);
        return theirs;
    }

    /** U-299 A: every permission of {@code theirs}, and at least one more. */
    static boolean strictlyMore(Set<ClubPermission> mine, Set<ClubPermission> theirs) {
        return mine.containsAll(theirs) && !theirs.containsAll(mine);
    }
}
