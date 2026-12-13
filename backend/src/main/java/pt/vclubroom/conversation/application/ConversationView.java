package pt.vclubroom.conversation.application;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import pt.vclubroom.identity.api.UserSummary;

/**
 * A conversation as I see it (E27): the other people in it, its last message, how many I haven't read (at most 100),
 * where I stopped reading, and whether I may still write (a direct one: not when we can no longer message each other).
 * createdBy: who started it (in a group, the one who may remove people). E38-S04: a group's picture (a private link)
 * and description. #1203: hasBlockedParticipant: I blocked someone in this group (the app shows a banner and collapses their
 * lines); invited: people asked back into the group who haven't answered yet. #1212: mentionable: who the mention
 * picker offers, the others without anyone I have a block with, either way.
 */
public record ConversationView(UUID id, String kind, String title, List<UserSummary> people, DirectMessageView lastMessage,
                               int unread, Long lastReadMessageId, boolean canWrite, Instant lastMessageAt, UUID createdBy,
                               pt.vclubroom.media.api.MediaView picture, String description, boolean hasBlockedParticipant,
                               List<UserSummary> invited, List<UUID> mentionable) {
}
