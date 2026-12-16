package pt.vclubroom.space.application;

import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.group.api.GroupMembershipQuery;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.space.api.ChannelAccess;
import pt.vclubroom.space.api.ChannelType;
import pt.vclubroom.space.api.SpaceAccess;
import pt.vclubroom.space.api.SpaceAccessPolicy;
import pt.vclubroom.space.api.SpaceAudience;
import pt.vclubroom.space.domain.AccessLevel;
import pt.vclubroom.space.domain.AccessRule;
import pt.vclubroom.space.domain.Channel;
import pt.vclubroom.space.domain.Space;
import pt.vclubroom.space.persistence.ChannelRepository;
import pt.vclubroom.space.persistence.SpaceRepository;

/** The one implementation of content access rules for the whole platform (space.md §4.1). */
@Service
@Transactional(readOnly = true)
class SpaceAccessEvaluator implements SpaceAccessPolicy, SpaceAudience {

    private final SpaceRepository spaces;
    private final ChannelRepository channels;
    private final ClubCatalog clubs;
    private final ClubAuthorization clubAuthorization;
    private final GroupMembershipQuery groupMembership;

    SpaceAccessEvaluator(SpaceRepository spaces, ChannelRepository channels, ClubCatalog clubs,
                         ClubAuthorization clubAuthorization, GroupMembershipQuery groupMembership) {
        this.spaces = spaces;
        this.channels = channels;
        this.clubs = clubs;
        this.clubAuthorization = clubAuthorization;
        this.groupMembership = groupMembership;
    }

    @Override
    public ChannelAccess forChannel(UUID channelId, Actor actor) {
        Channel channel = channels.findById(channelId)
            .orElseThrow(() -> new NotFoundException("CHANNEL_NOT_FOUND", "This channel isn't available."));
        Space space = spaces.findById(channel.spaceId())
            .orElseThrow(() -> new NotFoundException("SPACE_NOT_FOUND", "This space isn't available."));
        ClubSnapshot club = clubs.require(space.clubId());
        if (!shown(actor, club)) {                       // #1119: a hidden club's channel reads as a missing one
            throw new NotFoundException("CHANNEL_NOT_FOUND", "This channel isn't available.");
        }
        SpaceAccess s = evaluate(space, actor, club);
        boolean writable = !channel.isArchived();
        boolean canRead = s.canRead() && (!channel.isArchived() || seesArchived(space.clubId(), actor));     // E47-S03
        return new ChannelAccess(channel.id(), channel.type(), space.id(), space.clubId(), s.currentEra(),
            canRead, canRead && s.canWrite() && writable, canRead && s.canModerate() && writable);
    }

    @Override
    public SpaceAccess forSpace(UUID spaceId, Actor actor) {
        Space space = spaces.findById(spaceId)
            .orElseThrow(() -> new NotFoundException("SPACE_NOT_FOUND", "This space isn't available."));
        ClubSnapshot club = clubs.require(space.clubId());
        if (!shown(actor, club)) {                       // #1119: a hidden club's space reads as a missing one
            throw new NotFoundException("SPACE_NOT_FOUND", "This space isn't available.");
        }
        return evaluate(space, actor, club);
    }

    @Override
    public Set<UUID> filterReadableSpaces(Actor actor, Collection<UUID> spaceIds) {
        if (spaceIds.isEmpty()) {
            return Set.of();
        }
        List<Space> found = spaces.findByIdIn(spaceIds);
        Map<UUID, ClubSnapshot> clubById = clubs.findByIds(found.stream().map(Space::clubId).collect(Collectors.toSet()));
        Set<UUID> readable = new HashSet<>();
        for (Space space : found) {
            ClubSnapshot club = clubById.get(space.clubId());
            if (club != null && evaluate(space, actor, club, false).canRead()) {   // reading: a block doesn't matter
                readable.add(space.id());
            }
        }
        return readable;
    }

    @Override
    public Set<UUID> filterReadableChannels(Actor actor, Collection<UUID> channelIds) {
        if (channelIds.isEmpty()) {
            return Set.of();
        }
        List<Channel> found = channels.findAllById(channelIds);
        Set<UUID> readableSpaces = filterReadableSpaces(actor, found.stream().map(Channel::spaceId).collect(Collectors.toSet()));
        Map<UUID, Boolean> seesArchivedIn = new HashMap<>();                    // per space: archived channels are rare
        Set<UUID> readable = new HashSet<>();
        for (Channel channel : found) {
            if (readableSpaces.contains(channel.spaceId()) && (!channel.isArchived() || seesArchivedIn.computeIfAbsent(
                    channel.spaceId(), id -> spaces.findById(id).map(s -> seesArchived(s.clubId(), actor)).orElse(false)))) {
                readable.add(channel.id());
            }
        }
        return readable;
    }

    @Override
    public Set<UUID> readableForumChannels(UUID clubId, Actor actor) {
        return readableChannels(clubId, actor, ChannelType.FORUM);
    }

    @Override
    @Transactional(readOnly = true)
    public boolean channelExists(UUID channelId) {
        return channels.existsById(channelId);
    }

    @Override
    @org.springframework.transaction.annotation.Transactional(readOnly = true)
    public java.util.Optional<String> channelName(UUID channelId) {
        return channels.findById(channelId).map(pt.vclubroom.space.domain.Channel::name);
    }

    @Override
    public Set<UUID> readableChannels(UUID clubId, Actor actor, ChannelType type) {
        ClubSnapshot club = clubs.require(clubId);
        Set<UUID> result = new HashSet<>();
        boolean seesArchived = seesArchived(clubId, actor);
        for (Space space : spaces.findByClubIdOrderByPositionAsc(clubId)) {
            if (evaluate(space, actor, club, false).canRead()) {                 // reading: a block doesn't matter
                space.channels().stream()
                    .filter(c -> c.type() == type)
                    .filter(c -> !c.isArchived() || seesArchived)               // #1078: as forChannel reads it
                    .forEach(c -> result.add(c.id()));
            }
        }
        return result;
    }

    @Override
    @Transactional(readOnly = true)
    public java.util.Optional<DefaultChannel> defaultChannel(UUID clubId, ChannelType type) {
        return spaces.findByClubIdOrderByPositionAsc(clubId).stream()
            .filter(s -> !s.isArchived() && s.readRule().level() != pt.vclubroom.space.domain.AccessLevel.GROUPS)
            .flatMap(s -> s.channels().stream().filter(c -> c.type() == type && !c.isArchived())
                .sorted(java.util.Comparator.comparingInt(c -> c.position())).limit(1)
                .map(c -> new DefaultChannel(c.id(), s.id())))
            .findFirst();
    }

    @Override
    public Set<UUID> clubMembersWithReadAccess(UUID spaceId) {
        Space space = spaces.findById(spaceId).orElse(null);
        if (space == null) {
            return Set.of();               // gone: no one to tell, and no exception to mark the caller's transaction (#377)
        }
        Set<UUID> members = clubAuthorization.activeMemberIds(space.clubId());
        if (space.readRule().level() != AccessLevel.GROUPS) {
            return members;                                            // PUBLIC or CLUB_MEMBERS → all members
        }
        Set<UUID> audience = new HashSet<>(groupMembership.memberIdsOf(space.readRule().groupIds()));
        audience.retainAll(members);
        audience.addAll(clubAuthorization.holdersOf(space.clubId(), ClubPermission.SPACE_ACCESS_ALL));
        return audience;
    }

    /**
     * Who reads archived spaces and channels (E47-S03, design DA-3 interim): platform admins, club owners, and those who
     * manage spaces (they restore them). Everyone else gets a notice that it was archived, without its content. A
     * "see archived" role permission and admin grants widen this later.
     */
    boolean seesArchived(UUID clubId, Actor actor) {
        return actor.admin() || clubAuthorization.permissionsOf(clubId, actor).contains(ClubPermission.SPACE_MANAGE)
            || clubAuthorization.isOwner(clubId, actor.userId());
    }

    /** Whether the space's read rule lets this person in, archived or not: for the "this was archived" notice. */
    boolean passesReadRule(Space space, Actor actor, ClubSnapshot club) {
        return clubAuthorization.permissionsOf(club.id(), actor).contains(ClubPermission.SPACE_ACCESS_ALL)
            || passes(space.readRule(), actor, club);
    }

    /**
     * #1519: whether the space's rules let this person in, for reading and (when {@code write}) for writing too,
     * whatever the space's or club's state: archiving stops writing, but doesn't change who a group's rules let in.
     */
    boolean passesRules(Space space, Actor actor, ClubSnapshot club, boolean write) {
        if (clubAuthorization.permissionsOf(club.id(), actor).contains(ClubPermission.SPACE_ACCESS_ALL)) {
            return true;
        }
        return passes(space.readRule(), actor, club) && (!write || passes(space.writeRule(), actor, club));
    }

    /** Package-private: SpaceQueryService evaluates every space of a club with one club lookup. */
    SpaceAccess evaluate(Space space, Actor actor, ClubSnapshot club) {
        return evaluate(space, actor, club, clubAuthorization.isBlocked(club.id(), actor.userId()));
    }

    /** #1142: whether the actor is blocked from the club, for callers that evaluate many of its spaces. */
    boolean blocked(UUID clubId, Actor actor) {
        return clubAuthorization.isBlocked(clubId, actor.userId());
    }

    /** blocked: whether the actor is blocked from the club (#1142), looked up once per club by callers that loop. */
    SpaceAccess evaluate(Space space, Actor actor, ClubSnapshot club, boolean blocked) {
        Set<ClubPermission> permissions = clubAuthorization.permissionsOf(club.id(), actor);
        boolean bypass = permissions.contains(ClubPermission.SPACE_ACCESS_ALL);    // D-29; admins hold every permission
        // #1119's rule for every space (the code review's 1.5.0 Must): a club that isn't public (waiting, rejected,
        // hidden) is known only to its members and admins; to anyone else its spaces can't be read, PUBLIC or not
        boolean canRead = shown(actor, club) && (bypass || passes(space.readRule(), actor, club))
            && (!space.isArchived() || seesArchived(club.id(), actor));          // E47-S03
        boolean writable = club.isActive() && !space.isArchived();                // BR-02
        boolean canWrite = writable && !blocked                                   // #1142: not even in a PUBLIC space
            && (bypass || (canRead && passes(space.writeRule(), actor, club)));   // BR-11
        boolean canModerate = writable && canRead && permissions.contains(ClubPermission.CONTENT_MODERATE);
        return new SpaceAccess(space.id(), club.id(), club.currentEra(), canRead, canWrite, canModerate);
    }

    /**
     * #1119: a club that isn't public (waiting, rejected, hidden) is known only to its members and admins. To anyone
     * else its spaces and channels don't exist: forSpace and forChannel answer as for a missing one.
     */
    private boolean shown(Actor actor, ClubSnapshot club) {
        return actor.admin() || club.status() == pt.vclubroom.club.api.ClubStatus.ACTIVE
            || club.status() == pt.vclubroom.club.api.ClubStatus.ARCHIVED || clubAuthorization.isActiveMember(club.id(), actor.userId());
    }

    private boolean passes(AccessRule rule, Actor actor, ClubSnapshot club) {
        return switch (rule.level()) {
            case PUBLIC -> true;                                                  // any logged-in user
            case CLUB_MEMBERS -> clubAuthorization.isActiveMember(club.id(), actor.userId());
            // A GROUPS rule without groups fails closed here too, whatever the group module answers. A rule only narrows
            // who reads among the club's members (#1082): a campus group alone doesn't let an outsider in.
            case GROUPS -> !rule.groupIds().isEmpty() && clubAuthorization.isActiveMember(club.id(), actor.userId())
                && groupMembership.isMemberOfAny(actor.userId(), rule.groupIds());
        };
    }
}
