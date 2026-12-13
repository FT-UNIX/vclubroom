package pt.vclubroom.conversation.events;

import java.util.UUID;

/** #1203 (PF-2): someone who left a group was asked back; Notification puts it in their bell. */
public record GroupInvited(UUID inviteId, UUID conversationId, String groupTitle, UUID invitedBy, UUID userId) {
}
