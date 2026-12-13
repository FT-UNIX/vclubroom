package pt.vclubroom.conversation.application;

import java.time.Instant;
import java.util.UUID;
import pt.vclubroom.identity.api.UserSummary;

/** #1203 (PF-2): an invitation back into a group I left; Join or No thanks. */
public record GroupInviteView(UUID id, UUID conversationId, String title, UserSummary invitedBy, Instant invitedAt) {
}
