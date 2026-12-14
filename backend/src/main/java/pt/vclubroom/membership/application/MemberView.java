package pt.vclubroom.membership.application;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A row of the member list: who, their roles (Owner first), since when. canChangeRoles and canRemove (U-299 A): whether
 * the viewer's rank lets them change this member's roles (themselves, or anyone with fewer permissions; owners and admins:
 * anyone) or remove them (anyone with fewer permissions, never themselves or an owner). The permission to do it
 * (ROLE_MANAGE, MEMBER_REMOVE) is checked apart.
 */
public record MemberView(UUID userId, String login, String displayName, String avatarUrl, boolean owner,
                         List<MembershipView.RoleView> roles, Instant joinedAt, pt.vclubroom.identity.api.AccountLabel label,
                         boolean canChangeRoles, boolean canRemove) {
}
