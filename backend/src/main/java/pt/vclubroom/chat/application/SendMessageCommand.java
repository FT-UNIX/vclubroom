package pt.vclubroom.chat.application;

import java.util.List;
import java.util.UUID;

/**
 * clientNonce: made by the browser before sending, the same on every retry of this message. replyToId (E58): a message
 * of the same channel that this one answers, or null.
 */
public record SendMessageCommand(String body, List<UUID> mediaIds, UUID clientNonce, Long replyToId) {

    public SendMessageCommand(String body, List<UUID> mediaIds, UUID clientNonce) {
        this(body, mediaIds, clientNonce, null);
    }
}
