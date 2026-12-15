package pt.vclubroom.space.application;

import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.space.api.SpaceAccess;
import pt.vclubroom.space.domain.Channel;
import pt.vclubroom.space.domain.Space;
import pt.vclubroom.space.persistence.ChannelRepository;
import pt.vclubroom.space.persistence.SpaceRepository;

/** Read side of spaces: only what the viewer can read, with their flags. SpaceService changes them. */
@Service
@Transactional(readOnly = true)
public class SpaceQueryService {

    private final SpaceRepository spaces;
    private final ChannelRepository channels;
    private final ClubCatalog clubs;
    private final SpaceAccessEvaluator access;
    private final org.springframework.beans.factory.ObjectProvider<pt.vclubroom.space.spi.ChannelActivitySource> activity;
    private final java.time.Clock clock;

    static final int BUSY_LIMIT = 5;

    SpaceQueryService(SpaceRepository spaces, ChannelRepository channels, ClubCatalog clubs, SpaceAccessEvaluator access,
                      org.springframework.beans.factory.ObjectProvider<pt.vclubroom.space.spi.ChannelActivitySource> activity, java.time.Clock clock) {
        this.activity = activity;
        this.clock = clock;
        this.spaces = spaces;
        this.channels = channels;
        this.clubs = clubs;
        this.access = access;
    }

    /** The club sidebar: readable spaces in order; archived spaces and channels only on request. */
    public List<SpaceView> spacesOf(UUID clubId, Actor actor, boolean askedForArchived) {
        ClubSnapshot club = clubs.require(clubId);
        boolean includeArchived = askedForArchived && access.seesArchived(clubId, actor);             // E47-S03
        boolean blocked = access.blocked(clubId, actor);                                              // #1142: once
        return spaces.findByClubIdOrderByPositionAsc(clubId).stream()
            .filter(space -> includeArchived || !space.isArchived())
            .map(space -> view(space, access.evaluate(space, actor, club, blocked), includeArchived))
            .filter(view -> view != null)
            .toList();
    }

    /**
     * "Busy now" (E34-S04): the readable, unarchived channels with activity in the last hour, busiest first, at most 5.
     * Quiet channels are left out, so an empty list means a quiet club.
     */
    public List<BusyChannel> busy(UUID clubId, Actor actor) {
        List<ChannelView> readable = spacesOf(clubId, actor, false).stream().flatMap(s -> s.channels().stream()).toList();
        java.time.Instant since = clock.instant().minus(java.time.Duration.ofHours(1));
        java.util.Map<UUID, pt.vclubroom.space.spi.ChannelActivitySource.Activity> found = new java.util.HashMap<>();
        for (var source : activity.orderedStream().toList()) {
            found.putAll(source.since(readable.stream().filter(c -> c.type() == source.type()).map(ChannelView::id).toList(), since));
        }
        return readable.stream().filter(c -> found.containsKey(c.id()))
            .map(c -> new BusyChannel(c.id(), c.spaceId(), c.spaceSlug(), c.spaceName(), c.slug(), c.name(), c.type(),
                found.get(c.id()).items(), found.get(c.id()).people()))
            .sorted(java.util.Comparator.comparingInt(BusyChannel::peopleLastHour).thenComparingInt(BusyChannel::messagesLastHour).reversed())
            .limit(BUSY_LIMIT)
            .toList();
    }

    /** @throws pt.vclubroom.shared.error.ForbiddenException SPACE_READ_DENIED */
    public SpaceView space(UUID spaceId, Actor actor) {
        SpaceAccess spaceAccess = access.forSpace(spaceId, actor).requireRead();
        Space space = spaces.findById(spaceId).orElseThrow();
        return view(space, spaceAccess, access.seesArchived(space.clubId(), actor));
    }

    /** @throws pt.vclubroom.shared.error.ForbiddenException CHANNEL_READ_DENIED */
    public ChannelView channel(UUID channelId, Actor actor) {
        var channelAccess = access.forChannel(channelId, actor).requireRead();
        Channel channel = channels.findById(channelId).orElseThrow();
        Space space = spaces.findById(channel.spaceId())
            .orElseThrow(() -> new NotFoundException("SPACE_NOT_FOUND", "This space isn't available."));
        return new ChannelView(channel.id(), space.id(), space.slug(), space.name(), channel.type(), channel.name(),
            channel.slug(), channel.position(), channel.isArchived(), channelAccess.canWrite(),
            channelAccess.canModerate(), channelAccess.currentEra());
    }

    /**
     * E47-S03: a link into an archived channel, for someone who could read it before but can't see archived content:
     * what it was and when it was archived, never its content. Empty when it isn't archived, doesn't exist, or the
     * viewer couldn't have read it anyway (so this reveals nothing new).
     */
    public java.util.Optional<ArchivedChannelNotice> archivedNotice(UUID clubId, String spaceSlug, String channelSlug, Actor actor) {
        ClubSnapshot club = clubs.require(clubId);
        return spaces.findByClubIdOrderByPositionAsc(clubId).stream()
            .filter(space -> space.slug().equals(spaceSlug) && access.passesReadRule(space, actor, club))
            .flatMap(space -> space.channels().stream()
                .filter(c -> c.slug().equals(channelSlug) && (c.isArchived() || space.isArchived()))
                .map(c -> new ArchivedChannelNotice(c.name(), c.type(), space.name(),
                    c.isArchived() ? c.archivedAt() : space.archivedAt())))
            .findFirst();
    }

    /** null when the viewer cannot read the space. Channels inherit the space's flags; archived ones are read-only. */
    private static SpaceView view(Space space, SpaceAccess a, boolean includeArchived) {
        if (!a.canRead()) {
            return null;
        }
        List<ChannelView> channelViews = space.channels().stream()
            .filter(c -> includeArchived || !c.isArchived())
            .map(c -> new ChannelView(c.id(), space.id(), space.slug(), space.name(), c.type(), c.name(), c.slug(),
                c.position(), c.isArchived(), a.canWrite() && !c.isArchived(), a.canModerate() && !c.isArchived(),
                a.currentEra()))
            .toList();
        return new SpaceView(space.id(), space.name(), space.slug(), space.description(), space.position(),
            space.readRule().level(), space.readRule().groupIds(), space.writeRule().level(), space.writeRule().groupIds(),
            space.isArchived(), a.canWrite(), a.canModerate(), channelViews);
    }
}
