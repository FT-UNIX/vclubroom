package pt.vclubroom.space.api;

import java.util.Collection;
import java.util.Set;
import java.util.UUID;
import pt.vclubroom.shared.security.Actor;

/** The single source of truth for content access: forum, chat and calendar ask here and never evaluate rules. */
public interface SpaceAccessPolicy {

    /** @throws pt.vclubroom.shared.error.NotFoundException CHANNEL_NOT_FOUND */
    ChannelAccess forChannel(UUID channelId, Actor actor);

    /**
     * Whether the channel exists, without throwing: for callers that must tell "gone" from "not readable" inside their
     * own transaction (a NotFoundException from forChannel would mark it rollback-only).
     */
    boolean channelExists(UUID channelId);

    /** #1422: a channel's name, for a notification that says where ("Robot Lab › Lounge"); empty when it's gone. */
    java.util.Optional<String> channelName(UUID channelId);

    /** @throws pt.vclubroom.shared.error.NotFoundException SPACE_NOT_FOUND */
    SpaceAccess forSpace(UUID spaceId, Actor actor);

    /** Batch read filter (campus calendar, club feed): returns the subset the actor can read. */
    Set<UUID> filterReadableSpaces(Actor actor, Collection<UUID> spaceIds);

    /** The same for channels, with each channel's own archival as {@link #forChannel} reads it (#1088). */
    Set<UUID> filterReadableChannels(Actor actor, Collection<UUID> channelIds);

    /** The channels of one type in a club that the actor can read. */
    Set<UUID> readableChannels(UUID clubId, Actor actor, ChannelType type);

    /** A club's channel for club-wide announcements (E36-S03). */
    record DefaultChannel(UUID channelId, UUID spaceId) { }

    /**
     * The first unarchived channel of a type in the club's first unarchived space that every member can read (public or
     * club members): where the platform announces things to the whole club. Empty if there's none.
     */
    java.util.Optional<DefaultChannel> defaultChannel(UUID clubId, ChannelType type);

    /** Forum channels of a club the actor can read (club feed). */
    Set<UUID> readableForumChannels(UUID clubId, Actor actor);
}
