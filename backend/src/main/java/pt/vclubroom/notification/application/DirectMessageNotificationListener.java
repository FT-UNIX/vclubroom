package pt.vclubroom.notification.application;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.conversation.api.ConversationContent;
import pt.vclubroom.conversation.api.ConversationContent.ReadState;
import pt.vclubroom.conversation.events.DirectMessageSent;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.shared.web.AppLinks;

/**
 * Direct messages (E27-S04): one notification per conversation until its recipient reads it (the dedup key holds their
 * read position), none while they're reading it (read in the last minute). It never quotes the message, so emails don't
 * carry private text.
 */
@Component
class DirectMessageNotificationListener {

    static final Duration READING = Duration.ofMinutes(1);

    private final NotificationDispatcher dispatcher;
    private final ConversationContent conversations;
    private final UserDirectory users;
    private final Clock clock;
    private final pt.vclubroom.identity.api.Blocks blocks;

    DirectMessageNotificationListener(NotificationDispatcher dispatcher, ConversationContent conversations, UserDirectory users,
                                      Clock clock, pt.vclubroom.identity.api.Blocks blocks) {
        this.blocks = blocks;
        this.dispatcher = dispatcher;
        this.conversations = conversations;
        this.users = users;
        this.clock = clock;
    }

    @ApplicationModuleListener
    void on(DirectMessageSent e) {
        String sender = users.findById(e.authorId())
            .map(u -> u.displayName() != null && !u.displayName().isBlank() ? u.displayName() : u.login()).orElse("Someone");
        String title = e.group()
            ? sender + " wrote in " + (e.groupTitle() != null ? e.groupTitle() : "a group conversation")
            : sender + " sent you a message";
        Instant now = Instant.now(clock);
        for (UUID recipient : e.recipientIds()) {
            ReadState read = conversations.readState(e.conversationId(), recipient).orElse(null);
            if (read == null) {
                continue;                                               // left in the meantime
            }
            if (read.lastReadAt() != null && read.lastReadAt().isAfter(now.minus(READING))) {
                continue;                                               // reading it right now
            }
            if (e.mentionedIds().contains(recipient) && !blocks.eitherBlocked(e.authorId(), recipient)) {   // #1212: either way             // E38-S03: its own type, so it can be muted on its own
                dispatcher.dispatch(new NotificationDraft(NotificationType.DIRECT_MESSAGE_MENTION,
                    sender + " mentioned you in " + (e.groupTitle() != null ? e.groupTitle() : "a group conversation"),
                    "Open the conversation to read it.", AppLinks.conversation(e.conversationId()),
                    Map.of("conversationId", e.conversationId().toString()),
                    "DIRECT_MESSAGE_MENTION:" + e.messageId()), Set.of(recipient), e.authorId());
            }
            long position = read.lastReadMessageId() == null ? 0 : read.lastReadMessageId();
            dispatcher.dispatch(new NotificationDraft(NotificationType.NEW_DIRECT_MESSAGE, title,
                "Open the conversation to read it.", AppLinks.conversation(e.conversationId()),
                Map.of("conversationId", e.conversationId().toString()),
                "NEW_DIRECT_MESSAGE:" + e.conversationId() + ":" + position), Set.of(recipient), e.authorId());
        }
    }
}
