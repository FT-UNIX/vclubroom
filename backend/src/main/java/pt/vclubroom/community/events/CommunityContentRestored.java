package pt.vclubroom.community.events;

import java.time.Instant;
import java.util.UUID;

/**
 * #1080 (MO-14): a removed room message is back. `undo`: the remover took it back within 10 s, so that removal's notice
 * (`removedAt` names it) is taken back while its author can't have seen it; otherwise the author is told it's back,
 * never by whom. `topicSlug`: the room, for the notice's link.
 */
public record CommunityContentRestored(UUID authorId, String kind, String contentId, String topicName, String topicSlug,
                                       boolean undo, Instant removedAt, Instant occurredAt) {
}
