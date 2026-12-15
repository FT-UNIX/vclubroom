package pt.vclubroom.membership.application;

import java.time.Clock;
import java.time.Instant;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.membership.domain.ClubRole;
import pt.vclubroom.membership.domain.Membership;
import pt.vclubroom.membership.events.MemberRolesChanged;
import pt.vclubroom.membership.persistence.ClubRoleRepository;
import pt.vclubroom.membership.persistence.MembershipRepository;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.ConflictException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;

/**
 * Custom roles (membership.md §9.6). ROLE_MANAGE in an active club for every change, and never beyond your own
 * permissions (BR-14): you cannot create, edit, delete or hand out a role that can do something you cannot. The Owner
 * role is immutable and never assignable here; system roles keep their names and cannot be deleted (BR-10).
 */
@Service
public class RoleService {

    private final ClubRoleRepository roles;
    private final MembershipRepository memberships;
    private final ClubAuthorization authorization;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final pt.vclubroom.identity.api.UserDirectory users;

    public RoleService(ClubRoleRepository roles, MembershipRepository memberships, ClubAuthorization authorization,
                       ApplicationEventPublisher events, Clock clock, pt.vclubroom.identity.api.UserDirectory users) {
        this.users = users;
        this.roles = roles;
        this.memberships = memberships;
        this.authorization = authorization;
        this.events = events;
        this.clock = clock;
    }

    /** Members (and admins) see the club's roles, by position: Owner, custom roles, Member. */
    @Transactional(readOnly = true)
    public List<ClubRoleView> list(Actor actor, UUID clubId) {
        if (!actor.admin() && !memberships.existsActive(clubId, actor.userId())) {
            throw new ForbiddenException("MEMBERS_ONLY", "Only members can see the club's roles.");
        }
        return roles.findByClubIdOrderByPositionAsc(clubId).stream().map(r -> view(actor, clubId, r)).toList();
    }

    @Transactional
    public ClubRoleView create(Actor actor, UUID clubId, String name, String color, Set<ClubPermission> permissions) {
        authorization.require(clubId, actor, ClubPermission.ROLE_MANAGE);
        ensureNoEscalation(actor, clubId, permissions);
        ensureMadeBelowYou(actor, clubId, name.trim(), permissions);            // U-299 A: never your own level
        List<ClubRole> existing = roles.findByClubIdOrderByPositionAsc(clubId);
        ensureNameFree(existing, name.trim(), null);
        int position = existing.stream().filter(r -> !r.isMember()).mapToInt(ClubRole::position).max().orElse(0) + 1;
        return view(actor, clubId, roles.save(ClubRole.custom(clubId, name.trim(), color, permissions, position, clock.instant())));
    }

    /** name/color: custom roles only (null keeps them); permissions: any role but Owner (null keeps them). */
    @Transactional
    public ClubRoleView update(Actor actor, UUID clubId, UUID roleId, String name, String color, Set<ClubPermission> permissions) {
        authorization.require(clubId, actor, ClubPermission.ROLE_MANAGE);
        ClubRole role = load(clubId, roleId);
        ensureBelowYou(actor, clubId, role);                                    // U-299 A: not a role level with or above you
        if (name != null && (!name.trim().equals(role.name()) || !Objects.equals(color, role.color()))) {
            ensureNameFree(roles.findByClubIdOrderByPositionAsc(clubId), name.trim(), roleId);
            role.rename(name.trim(), color);                                    // SYSTEM_ROLE_IMMUTABLE
        }
        if (permissions != null) {
            ensureNoEscalation(actor, clubId, permissions);
            ensureMadeBelowYou(actor, clubId, name == null ? role.name() : name.trim(), permissions);   // U-299 A
            ensureHoldersStayBelowYou(actor, clubId, role, permissions);         // U-299 A, through their other roles
            boolean changed = !permissions.equals(role.effectivePermissions());
            role.changePermissions(permissions);                                // SYSTEM_ROLE_IMMUTABLE for Owner
            if (changed) {                                                      // #1367 (R2C-7): holders refetch
                Set<UUID> holders = memberships.findActiveWithRole(clubId, roleId).stream().map(Membership::userId)
                    .collect(Collectors.toSet());
                events.publishEvent(new pt.vclubroom.membership.events.RolePermissionsChanged(clubId, roleId, holders,
                    actor.userId(), clock.instant()));
            }
        }
        return view(actor, clubId, role);
    }

    /** Whoever held it loses it (membership_roles rows go with it), and each is told (#1367, R2C-16). */
    @Transactional
    public void delete(Actor actor, UUID clubId, UUID roleId) {
        authorization.require(clubId, actor, ClubPermission.ROLE_MANAGE);
        ClubRole role = load(clubId, roleId);
        role.ensureDeletable();                                                 // SYSTEM_ROLE_IMMUTABLE
        ensureBelowYou(actor, clubId, role);
        List<Membership> holders = memberships.findActiveWithRole(clubId, roleId);
        roles.delete(role);
        Instant now = clock.instant();
        holders.forEach(m -> {
            Set<UUID> left = new HashSet<>(m.roleIds());
            left.remove(roleId);
            events.publishEvent(new MemberRolesChanged(clubId, m.userId(), left, actor.userId(), now,
                List.of(), List.of(role.name())));                                     // #1070 (LM-4)
        });
    }

    /**
     * A member's custom roles become exactly roleIds; their Owner and Member roles stay as they are. You need every
     * permission the member already holds (BR-14b), and every permission of the roles you add (BR-14).
     */
    @Transactional
    public Set<UUID> assign(Actor actor, UUID clubId, UUID userId, Set<UUID> roleIds) {
        authorization.require(clubId, actor, ClubPermission.ROLE_MANAGE);
        Membership member = memberships.findActive(clubId, userId)
            .orElseThrow(() -> new NotFoundException("MEMBER_NOT_FOUND", "This person is not a member of the club."));
        authorization.ensureNotAbove(clubId, actor, userId);                    // BR-14b, U-299 A
        Map<UUID, ClubRole> clubRoles = roles.findByClubIdOrderByPositionAsc(clubId).stream()
            .collect(Collectors.toMap(ClubRole::id, Function.identity()));
        if (!roleIds.stream().allMatch(id -> clubRoles.containsKey(id) && !clubRoles.get(id).isSystem())) {
            throw new BusinessRuleException("ROLE_NOT_ASSIGNABLE", "Only the club's custom roles can be given here.");
        }
        Set<ClubPermission> added = EnumSet.noneOf(ClubPermission.class);
        roleIds.stream().filter(id -> !member.holds(id)).forEach(id -> added.addAll(clubRoles.get(id).effectivePermissions()));
        ensureNoEscalation(actor, clubId, added);
        if (!userId.equals(actor.userId()) && !actor.admin() && !authorization.isOwner(clubId, actor.userId())) {
            // U-299 A: nobody is made level with the one who gives the roles (their Owner and Member roles stay theirs)
            Set<ClubPermission> after = EnumSet.noneOf(ClubPermission.class);
            member.roleIds().stream().map(clubRoles::get).filter(r -> r != null && r.isSystem())
                .forEach(r -> after.addAll(r.effectivePermissions()));
            roleIds.forEach(id -> after.addAll(clubRoles.get(id).effectivePermissions()));
            if (!MemberRank.strictlyMore(authorization.permissionsOf(clubId, actor), after)) {
                throw new ForbiddenException("MEMBER_WOULD_EQUAL_YOU",
                    "That would give " + users.findById(userId).map(pt.vclubroom.identity.api.UserSummary::displayName).orElse("them")
                        + " every power you have, so only an owner can do that.");
            }
        }

        Set<UUID> systemRoles = clubRoles.values().stream().filter(ClubRole::isSystem).map(ClubRole::id).collect(Collectors.toSet());
        Set<UUID> before = new HashSet<>(member.roleIds());
        member.replaceCustomRoles(systemRoles, roleIds);
        Instant now = clock.instant();
        events.publishEvent(new MemberRolesChanged(clubId, userId, new HashSet<>(member.roleIds()), actor.userId(), now,
            names(clubId, member.roleIds(), before), names(clubId, before, member.roleIds())));
        return member.roleIds();
    }

    /**
     * U-299 A: ROLE_MANAGE changes or deletes only roles strictly below one's own: fewer permissions than they hold.
     * Owners and admins are above every role.
     */
    private void ensureBelowYou(Actor actor, UUID clubId, ClubRole role) {
        if (actor.admin() || authorization.isOwner(clubId, actor.userId())) {
            return;
        }
        Set<ClubPermission> mine = authorization.permissionsOf(clubId, actor);
        if (!mine.containsAll(role.effectivePermissions())) {
            throw new ForbiddenException("PERMISSION_ESCALATION", "You can only give powers you have yourself.");
        }
        if (!MemberRank.strictlyMore(mine, role.effectivePermissions())) {
            throw new ForbiddenException("ROLE_NOT_BELOW_YOU", role.name() + " has every power you have, so only an owner can change it.");
        }
    }

    /**
     * #525 (U-299 A): a role's new permissions, with each holder's other roles, leave nobody but you level with you.
     * Owners and admins are above everyone.
     */
    private void ensureHoldersStayBelowYou(Actor actor, UUID clubId, ClubRole role, Set<ClubPermission> permissions) {
        if (actor.admin() || authorization.isOwner(clubId, actor.userId())) {
            return;
        }
        Map<UUID, ClubRole> byId = roles.findByClubIdOrderByPositionAsc(clubId).stream()
            .collect(Collectors.toMap(ClubRole::id, r -> r));
        Map<UUID, Set<ClubPermission>> after = new java.util.HashMap<>();
        Set<UUID> owners = new HashSet<>();                                     // above you anyway
        for (Object[] pair : memberships.findRolesOfHolders(clubId, role.id())) {
            UUID holder = (UUID) pair[0];
            UUID held = (UUID) pair[1];
            if (holder.equals(actor.userId())) {
                continue;                                                       // your own roles: ensureMadeBelowYou
            }
            Set<ClubPermission> theirs = after.computeIfAbsent(holder, h -> EnumSet.noneOf(ClubPermission.class));
            if (held.equals(role.id())) {
                theirs.addAll(permissions);
            } else if (byId.containsKey(held)) {
                theirs.addAll(byId.get(held).effectivePermissions());
                if (byId.get(held).isOwner()) {
                    owners.add(holder);
                }
            }
        }
        Set<ClubPermission> mine = authorization.permissionsOf(clubId, actor);
        for (Map.Entry<UUID, Set<ClubPermission>> holder : after.entrySet()) {
            if (!owners.contains(holder.getKey()) && !MemberRank.strictlyMore(mine, holder.getValue())) {
                throw new ForbiddenException("MEMBER_WOULD_EQUAL_YOU", "That would give "
                    + users.findById(holder.getKey()).map(pt.vclubroom.identity.api.UserSummary::displayName).orElse("them")
                    + " every power you have, so only an owner can do that.");
            }
        }
    }

    /** U-299 A: a role someone makes or changes stays below their own level; owners and admins are above every role. */
    private void ensureMadeBelowYou(Actor actor, UUID clubId, String roleName, Set<ClubPermission> permissions) {
        if (actor.admin() || authorization.isOwner(clubId, actor.userId())) {
            return;
        }
        if (!MemberRank.strictlyMore(authorization.permissionsOf(clubId, actor), permissions)) {
            throw new ForbiddenException("ROLE_WOULD_EQUAL_YOU",
                roleName + " would have every power you have, so only an owner can do that.");
        }
    }

    /** BR-14: owners and admins hold every permission, so they are never stopped here. */
    private void ensureNoEscalation(Actor actor, UUID clubId, Set<ClubPermission> requested) {
        if (!authorization.permissionsOf(clubId, actor).containsAll(requested)) {
            throw new ForbiddenException("PERMISSION_ESCALATION", "You can only give powers you have yourself.");
        }
    }

    private static void ensureNameFree(List<ClubRole> existing, String name, UUID except) {
        if (existing.stream().anyMatch(r -> !r.id().equals(except) && r.name().equalsIgnoreCase(name))) {
            throw new ConflictException("ROLE_NAME_TAKEN", "A role with this name already exists.");
        }
    }

    private ClubRole load(UUID clubId, UUID roleId) {
        return roles.findById(roleId).filter(r -> r.clubId().equals(clubId))
            .orElseThrow(() -> new NotFoundException("ROLE_NOT_FOUND", "This role isn't available."));
    }

    private ClubRoleView view(Actor actor, UUID clubId, ClubRole r) {
        boolean canAct = !r.isOwner() && (actor.admin() || authorization.isOwner(clubId, actor.userId())
            || MemberRank.strictlyMore(authorization.permissionsOf(clubId, actor), r.effectivePermissions()));
        return new ClubRoleView(r.id(), r.name(), r.color(), r.isSystem(), r.isOwner(), r.effectivePermissions(),
            memberships.countActiveWithRole(clubId, r.id()), canAct);
    }

    /** #1070 (LM-4): the custom roles in {@code these} but not in {@code those}, by name, in the club's order. */
    private List<String> names(UUID clubId, Set<UUID> these, Set<UUID> those) {
        return roles.findByClubIdOrderByPositionAsc(clubId).stream()
            .filter(r -> !r.isSystem() && these.contains(r.id()) && !those.contains(r.id()))
            .map(ClubRole::name).toList();
    }
}
