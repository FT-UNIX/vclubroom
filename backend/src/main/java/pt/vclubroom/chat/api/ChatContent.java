package pt.vclubroom.chat.api;

import java.util.Optional;
import java.util.UUID;

/** Where a chat message lives and who wrote it, for modules that point at it (reports, E25-S02). */
public interface ChatContent {

    record MessageRef(UUID clubId, UUID channelId, UUID authorId, String excerpt, boolean deleted, String text, java.util.List<UUID> mediaIds, java.time.Instant editedAt,
                      boolean removed) { }

    Optional<MessageRef> message(long messageId);
}
