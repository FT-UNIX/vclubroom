package pt.vclubroom.membership.application;

import java.util.Set;
import java.util.UUID;
import pt.vclubroom.membership.api.ClubPermission;

/**
 * A role as the role editor shows it: Owner first, custom roles, Member last. canAct (U-299 A): whether the viewer's
 * rank lets them change it (owners and admins, or fewer permissions than they hold); ROLE_MANAGE is checked apart.
 */
public record ClubRoleView(UUID id, String name, String color, boolean system, boolean owner,
                           Set<ClubPermission> permissions, long memberCount, boolean canAct) {
}
