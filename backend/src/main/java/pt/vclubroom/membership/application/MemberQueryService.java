package pt.vclubroom.membership.application;

import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.membership.domain.ClubRole;
import pt.vclubroom.membership.domain.JoinRequest;
import pt.vclubroom.membership.domain.JoinRequestStatus;
import pt.vclubroom.membership.domain.Membership;
import pt.vclubroom.membership.domain.OwnershipInvitation;
import pt.vclubroom.membership.domain.SystemRole;
import pt.vclubroom.membership.persistence.ClubRoleRepository;
import pt.vclubroom.membership.persistence.JoinRequestRepository;
import pt.vclubroom.membership.persistence.MembershipRepository;
import pt.vclubroom.membership.persistence.OwnershipInvitationRepository;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.shared.web.PageResponse;

/** Read side of memberships. */
@Service
@Transactional(readOnly = true)
public class MemberQueryService {

    private static final java.time.ZoneId LISBON = java.time.ZoneId.of("Europe/Lisbon");   // OW-6: the club day's zone

    private final MembershipRepository memberships;
    private final ClubRoleRepository roles;
    private final JoinRequestRepository joinRequests;
    private final OwnershipInvitationRepository invitations;
    private final ClubAuthorization authorization;
    private final ClubCatalog clubs;
    private final UserDirectory users;

    private final pt.vclubroom.identity.api.Blocks blocks;
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;
    private final ClubBlocks clubBlocks;

    public MemberQueryService(MembershipRepository memberships, ClubRoleRepository roles,
                              JoinRequestRepository joinRequests, OwnershipInvitationRepository invitations,
                              ClubAuthorization authorization, ClubCatalog clubs, UserDirectory users,
                              pt.vclubroom.identity.api.Blocks blocks, org.springframework.jdbc.core.JdbcTemplate jdbc,
                              ClubBlocks clubBlocks) {
        this.clubBlocks = clubBlocks;
        this.blocks = blocks;
        this.jdbc = jdbc;
        this.memberships = memberships;
        this.roles = roles;
        this.joinRequests = joinRequests;
        this.invitations = invitations;
        this.authorization = authorization;
        this.clubs = clubs;
        this.users = users;
    }

    /**
     * Public facts of the club page. A club that does not exist (or has no members yet) gives 0 and no owners. Disabled
     * owners aren't listed (#1253, OW-1): they can't act for the club, and Step down mustn't count on them.
     */
    public MemberSummary summary(UUID clubId) {
        List<UUID> ownerIds = roles.findSystemRole(clubId, SystemRole.OWNER)
            .map(owner -> memberships.findEnabledActiveUserIdsWithRole(clubId, owner.id()))
            .orElse(List.of());
        List<UserSummary> owners = users.findByIds(ownerIds).values().stream()
            .sorted(Comparator.comparing(UserSummary::displayName, String.CASE_INSENSITIVE_ORDER))
            .toList();
        // #1367 (R2C-38): the timeline (history module) records each OWNER_ADDED; read-only, like the feed reads events.
        Map<UUID, java.time.Instant> since = new java.util.HashMap<>();
        if (!ownerIds.isEmpty()) {
            jdbc.query("""
                select subject_id, max(occurred_at) as since from history.timeline_entries
                where club_id = ? and type = 'OWNER_ADDED' and subject_id is not null group by subject_id""",
                rs -> { since.put(rs.getObject("subject_id", UUID.class), rs.getTimestamp("since").toInstant()); }, clubId);
        }
        return new MemberSummary(memberships.countActive(clubId), owners,
            owners.stream().map(o -> new MemberSummary.OwnerSince(o.id(), since.get(o.id()))).toList());
    }

    /**
     * Who is in the club, for its members (and admins): owners first, then by name. Names live in identity, so the
     * search and the paging run in memory, which suits clubs of a few hundred people.
     */
    public PageResponse<MemberView> members(UUID clubId, Actor actor, String query, UUID roleId, int page, int size) {
        return members(clubId, actor, query, roleId, page, size, false);
    }

    /**
     * excludeBlocked (#1212): for pickers, nobody with a block with me, either way, and (#1253, R9H-2) no disabled
     * account, who can't take what's offered (the list itself shows everyone).
     */
    public PageResponse<MemberView> members(UUID clubId, Actor actor, String query, UUID roleId, int page, int size,
                                            boolean excludeBlocked) {
        if (!actor.admin() && !memberships.existsActive(clubId, actor.userId())) {
            throw new ForbiddenException("MEMBERS_ONLY", "Only members can see who is in the club.");
        }
        List<Membership> active = memberships.findAllActiveWithRoles(clubId);
        Map<UUID, ClubRole> roleById = byId(roles.findByClubIdOrderByPositionAsc(clubId));
        Map<UUID, UserSummary> people = users.findByIds(active.stream().map(Membership::userId).toList());
        String needle = query == null ? "" : query.trim().toLowerCase(java.util.Locale.ROOT);
        java.util.Set<UUID> hidden = new java.util.HashSet<>();
        if (excludeBlocked) {
            hidden.addAll(blocks.blockedBy(actor.userId()));
            hidden.addAll(blocks.blockersOf(actor.userId()));
            hidden.addAll(jdbc.queryForList("""
                select d.user_id from membership.disabled_accounts d
                join membership.memberships m on m.user_id = d.user_id and m.club_id = ? and m.status = 'ACTIVE'""",
                UUID.class, clubId));
        }
        boolean aboveAll = actor.admin() || authorization.isOwner(clubId, actor.userId());
        java.util.Set<ClubPermission> mine = authorization.permissionsOf(clubId, actor);
        List<MemberView> matching = active.stream()
            .filter(m -> people.containsKey(m.userId()) && !hidden.contains(m.userId()))
            .filter(m -> roleId == null || m.holds(roleId))
            .map(m -> {
                UserSummary user = people.get(m.userId());
                List<ClubRole> held = m.roleIds().stream().map(roleById::get).filter(java.util.Objects::nonNull)
                    .sorted(Comparator.comparingInt(ClubRole::position)).toList();
                boolean owner = held.stream().anyMatch(ClubRole::isOwner);
                java.util.Set<ClubPermission> theirs = java.util.EnumSet.noneOf(ClubPermission.class);
                held.forEach(r -> theirs.addAll(r.effectivePermissions()));
                boolean self = m.userId().equals(actor.userId());
                boolean ranked = aboveAll || MemberRank.strictlyMore(mine, theirs);
                // exactly what the server checks (U-299 A): roles: yourself, or someone below you (owners and admins:
                // anyone); removing: someone below you, never yourself, never an owner
                boolean canChangeRoles = self || ranked;
                boolean canRemove = !self && !owner && ranked;
                return new MemberView(user.id(), user.login(), user.displayName(), user.avatarUrl(),
                    owner, held.stream().map(MemberQueryService::view).toList(), m.joinedAt(),
                    user.label(), canChangeRoles, canRemove);                                               // U-16; U-299 A
            })
            .filter(v -> needle.isEmpty() || v.login().toLowerCase(java.util.Locale.ROOT).contains(needle)
                || v.displayName().toLowerCase(java.util.Locale.ROOT).contains(needle))
            .sorted(Comparator.comparing(MemberView::owner).reversed()
                .thenComparing(MemberView::displayName, String.CASE_INSENSITIVE_ORDER))
            .toList();
        int from = Math.min(page * size, matching.size());
        return new PageResponse<>(matching.subList(from, Math.min(from + size, matching.size())), page, size, matching.size());
    }

    /** Admins get every permission without being members (R-08), so `member` and `permissions` are separate facts. */
    public MembershipView membershipOf(UUID clubId, Actor actor) {
        List<ClubRole> held = roles.findHeldRoles(clubId, actor.userId());
        return new MembershipView(
            memberships.existsActive(clubId, actor.userId()),
            held.stream().anyMatch(ClubRole::isOwner),
            held.stream().sorted(Comparator.comparingInt(ClubRole::position)).map(MemberQueryService::view).toList(),
            authorization.permissionsOf(clubId, actor),
            joinRequests.findPending(clubId, actor.userId())
                .map(r -> new MembershipView.PendingRequest(r.id(), r.createdAt())).orElse(null),
            invitations.findPending(clubId, actor.userId())
                .map(i -> new MembershipView.PendingInvitation(i.id(), i.stepDownOnAccept(), i.expiresAt())).orElse(null),
            // #1519: removed from an OPEN club, they ask ("Ask to join…", not "Join club")
            clubs.findById(clubId).map(c -> c.joinPolicy() == pt.vclubroom.club.api.JoinPolicy.OPEN).orElse(false)
                && !memberships.existsActive(clubId, actor.userId()) && memberships.removedLast(clubId, actor.userId()),
            clubBlocks.isBlocked(clubId, actor.userId()),
            held.stream().anyMatch(ClubRole::isOwner) ? coOwners(clubId, actor.userId()) : List.of());
    }

    /** #1142: who is blocked from the club, newest first, for those who may remove members. */
    public List<BlockedMember> blocked(UUID clubId, Actor actor) {
        authorization.require(clubId, actor, pt.vclubroom.membership.api.ClubPermission.MEMBER_REMOVE);
        List<ClubBlocks.Block> found = clubBlocks.of(clubId);
        Map<UUID, UserSummary> people = users.findByIds(java.util.stream.Stream.concat(found.stream().map(ClubBlocks.Block::userId),
            found.stream().map(ClubBlocks.Block::blockedBy).filter(java.util.Objects::nonNull)).distinct().toList());
        Map<UUID, BlockedMember.Blocker> blockers = new java.util.HashMap<>();
        Map<UUID, Boolean> covered = new java.util.HashMap<>();
        for (UUID by : found.stream().map(ClubBlocks.Block::blockedBy).filter(java.util.Objects::nonNull).distinct().toList()) {
            roles.findHeldRoles(clubId, by).stream().min(Comparator.comparingInt(ClubRole::position)).ifPresent(top -> {
                UserSummary who = people.get(by);
                blockers.put(by, new BlockedMember.Blocker(by, who == null ? null : who.displayName(), top.name()));
            });
            covered.put(by, MemberRank.covers(authorization, roles, clubId, actor, by));
        }
        return found.stream().map(b -> {
            UserSummary p = people.get(b.userId());
            return new BlockedMember(b.userId(), p == null ? null : p.login(), p == null ? null : p.displayName(),
                p == null ? null : p.avatarUrl(), b.blockedBy() == null ? null : blockers.get(b.blockedBy()), b.blockedAt(),
                b.reason(), b.blockedBy() == null || covered.get(b.blockedBy()));
        }).toList();
    }

    /**
     * #1253: the other enabled owners (OW-1) and the Lisbon day each last logged in (OW-6), read from identity.users as
     * the timeline is read from history.
     */
    private List<MembershipView.CoOwner> coOwners(UUID clubId, UUID me) {
        return jdbc.query("""
            select m.user_id, u.last_login_at from membership.memberships m
            join membership.membership_roles mr on mr.membership_id = m.id
            join membership.club_roles r on r.id = mr.role_id and r.system_role = 'OWNER'
            left join identity.users u on u.id = m.user_id
            where m.club_id = ? and m.status = 'ACTIVE' and m.user_id <> ?
              and m.user_id not in (select user_id from membership.disabled_accounts)
            order by m.joined_at""",
            (rs, n) -> new MembershipView.CoOwner(rs.getObject("user_id", UUID.class),
                rs.getTimestamp("last_login_at") == null ? null
                    : rs.getTimestamp("last_login_at").toInstant().atZone(LISBON).toLocalDate()),
            clubId, me);
    }

    /** My clubs, by name, with my roles in each. */
    /** #1369: my join requests still waiting, newest first, for clubs that still exist. */
    @Transactional(readOnly = true)
    public List<MyJoinRequest> myPendingJoinRequests(Actor actor) {
        List<pt.vclubroom.membership.domain.JoinRequest> mine = joinRequests.findByUserIdAndStatusOrderByCreatedAtDesc(
            actor.userId(), pt.vclubroom.membership.domain.JoinRequestStatus.PENDING);
        Map<UUID, ClubSnapshot> clubById = clubs.findByIds(mine.stream().map(pt.vclubroom.membership.domain.JoinRequest::clubId).toList());
        Map<UUID, String> pictures = clubs.avatarUrls(clubById.keySet());
        return mine.stream().filter(r -> clubById.containsKey(r.clubId())).map(r -> {
            ClubSnapshot club = clubById.get(r.clubId());
            return new MyJoinRequest(r.id(), club.id(), club.slug(), club.name(), pictures.get(club.id()), r.createdAt());
        }).toList();
    }

    public List<MyClubMembership> myMemberships(Actor actor) {
        List<Membership> mine = memberships.findActiveOfUser(actor.userId());
        Map<UUID, ClubSnapshot> clubById = clubs.findByIds(mine.stream().map(Membership::clubId).toList());
        Map<UUID, String> pictures = clubs.avatarUrls(clubById.keySet());
        Map<UUID, ClubRole> roleById = byId(roles.findAllById(mine.stream().flatMap(m -> m.roleIds().stream()).toList()));
        return mine.stream()
            .filter(m -> clubById.containsKey(m.clubId()))
            .map(m -> {
                ClubSnapshot club = clubById.get(m.clubId());
                List<ClubRole> held = m.roleIds().stream().map(roleById::get)
                    .sorted(Comparator.comparingInt(ClubRole::position)).toList();
                return new MyClubMembership(club.id(), club.slug(), club.name(), club.status(),
                    held.stream().anyMatch(ClubRole::isOwner), held.stream().map(MemberQueryService::view).toList(),
                    m.joinedAt(), pictures.get(club.id()));
            })
            .sorted(Comparator.comparing(MyClubMembership::name, String.CASE_INSENSITIVE_ORDER))
            .toList();
    }

    /** A club's join requests in a status (the queue: PENDING), oldest first, with who sent them. MEMBER_APPROVE only. */
    public List<JoinRequestView> joinRequests(UUID clubId, JoinRequestStatus status, Actor actor) {
        if (!authorization.hasPermission(clubId, actor, ClubPermission.MEMBER_APPROVE)) {
            throw PermissionCatalog.denied(ClubPermission.MEMBER_APPROVE,      // named only when active: a pending, rejected
                clubs.findById(clubId).filter(pt.vclubroom.club.api.ClubSnapshot::isActive)    // or missing one is "this club"
                    .map(pt.vclubroom.club.api.ClubSnapshot::name).orElse("this club"));
        }
        List<JoinRequest> requests = joinRequests.findByClubIdAndStatusOrderByCreatedAtAsc(clubId, status);
        Map<UUID, UserSummary> requesters = users.findByIds(requests.stream().map(JoinRequest::userId).toList());
        java.util.Set<UUID> blocked = clubBlocks.among(clubId, requests.stream().map(JoinRequest::userId).distinct().toList());
        boolean moderates = authorization.hasPermission(clubId, actor, ClubPermission.CONTENT_MODERATE);
        return requests.stream()
            .map(r -> {
                var removed = memberships.findLatest(clubId, r.userId())
                    .filter(pt.vclubroom.membership.domain.Membership::removedForModeration);   // CF-2: moderation only
                return new JoinRequestView(r.id(), r.userId(), requesters.get(r.userId()), r.message(), r.createdAt(),
                    removed.map(m -> m.endedAt()).orElse(null),
                    moderates ? removed.map(m -> m.endReason()).orElse(null) : null,     // #1519 (JR-1)
                    blocked.contains(r.userId()));
            })
            .toList();
    }

    /** The viewer's pending ownership invitations, newest first. */
    public List<InvitationView> myInvitations(Actor actor) {
        return invitationViews(invitations.findPendingForInvitee(actor.userId()));
    }

    /** What the club's owners have sent and is still waiting (owners only). */
    public List<InvitationView> clubInvitations(UUID clubId, Actor actor) {
        if (!authorization.isOwner(clubId, actor.userId())) {
            throw new ForbiddenException("NOT_OWNER", "Only owners can see the club's invitations.");
        }
        return invitationViews(invitations.findPendingForClub(clubId));
    }

    private List<InvitationView> invitationViews(List<OwnershipInvitation> pending) {
        Map<UUID, ClubSnapshot> clubById = clubs.findByIds(pending.stream().map(OwnershipInvitation::clubId).toList());
        Map<UUID, UserSummary> people = users.findByIds(pending.stream()
            .flatMap(i -> java.util.stream.Stream.of(i.inviteeId(), i.invitedBy())).distinct().toList());
        return pending.stream()
            .filter(i -> clubById.containsKey(i.clubId()))
            .map(i -> {
                ClubSnapshot club = clubById.get(i.clubId());
                return new InvitationView(i.id(), club.id(), club.slug(), club.name(), people.get(i.inviteeId()),
                    people.get(i.invitedBy()), i.stepDownOnAccept(), i.expiresAt());
            })
            .toList();
    }

    private static Map<UUID, ClubRole> byId(Collection<ClubRole> list) {
        return list.stream().collect(Collectors.toMap(ClubRole::id, Function.identity()));
    }

    private static MembershipView.RoleView view(ClubRole r) {
        return new MembershipView.RoleView(r.id(), r.name(), r.color(), r.isSystem());
    }
}
