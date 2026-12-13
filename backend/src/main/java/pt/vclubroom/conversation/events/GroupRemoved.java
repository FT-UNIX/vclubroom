package pt.vclubroom.conversation.events;

import java.util.UUID;

/** #1203: someone was removed from a group by whoever started it (not when they left). Never says who removed them. */
public record GroupRemoved(UUID conversationId, String groupTitle, UUID userId) {
}
