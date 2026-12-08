package pt.vclubroom.space.application;

import java.time.Instant;
import pt.vclubroom.space.api.ChannelType;

/** E47-S03: what an archived channel was, for someone who can't see archived content. */
public record ArchivedChannelNotice(String name, ChannelType type, String spaceName, Instant archivedAt) { }
