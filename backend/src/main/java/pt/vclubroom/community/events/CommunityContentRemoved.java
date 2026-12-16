package pt.vclubroom.community.events;

import java.time.Instant;
import java.util.UUID;

/**
 * A moderator removed a community post or room message (E32-S03); the author is told, never by whom. #1080 (MO-3a):
 * with the reason and note given, if any, and what was posted (`text`, `pictures`) for the author's copy.
 */
public record CommunityContentRemoved(UUID authorId, String kind, String contentId, String topicName, String excerpt,
                                      UUID removedBy, Instant occurredAt, String reason, String note, String text,
                                      int pictures) {

    /** Without a reason or note (posts, which Rust removes since E61-S09c). */
    public CommunityContentRemoved(UUID authorId, String kind, String contentId, String topicName, String excerpt,
                                   UUID removedBy, Instant occurredAt) {
        this(authorId, kind, contentId, topicName, excerpt, removedBy, occurredAt, null, null, null, 0);
    }
}
