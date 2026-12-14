package pt.vclubroom.membership.application;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A row of the member list: who, their roles (Owner first), since when. canAct (U-299 A): whether the viewer's rank lets them remove this member or change their roles: never themselves or an
 * owner; owners and admins otherwise; anyone else only over fewer permissions than their own. The permission to do it
 * (MEMBER_REMOVE, ROLE_MANAGE) is checked apart.
 */
public record MemberView(UUID userId, String login, String displayName, String avatarUrl, boolean owner,
                         List<MembershipView.RoleView> roles, Instant joinedAt, pt.vclubroom.identity.api.AccountLabel label,
                         boolean canAct) {
}
