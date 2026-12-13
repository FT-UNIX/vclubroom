package pt.vclubroom.conversation.api;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/** What other modules may know about direct messages (E27-S04): one message for a report, and read state for notices. */
public interface ConversationContent {

    /** excerpt: the start of its text, null once deleted. */
    record DirectMessageRef(UUID conversationId, UUID authorId, String excerpt, boolean deleted, String text, java.util.List<UUID> mediaIds, java.time.Instant editedAt) { }

    /** Where someone stopped reading a conversation, and when they last did. */
    record ReadState(Long lastReadMessageId, Instant lastReadAt) { }

    Optional<DirectMessageRef> message(long messageId);

    /** Whether they're in it now (not left). */
    boolean isParticipant(UUID conversationId, UUID userId);

    Optional<ReadState> readState(UUID conversationId, UUID userId);
}
