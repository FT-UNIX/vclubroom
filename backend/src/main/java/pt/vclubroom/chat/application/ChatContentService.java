package pt.vclubroom.chat.application;

import java.util.Optional;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.chat.api.ChatContent;
import pt.vclubroom.chat.persistence.ChatMessageRepository;

@Service
class ChatContentService implements ChatContent {

    private final ChatMessageRepository messages;

    ChatContentService(ChatMessageRepository messages) {
        this.messages = messages;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<MessageRef> message(long messageId) {
        return messages.findById(messageId).map(m -> {
            String flat = m.body() == null ? "" : m.body().replaceAll("\\s+", " ").strip();
            String excerpt = m.isDeleted() ? null : flat.length() <= 200 ? flat : flat.substring(0, 199) + "…";
            return new MessageRef(m.clubId(), m.channelId(), m.authorId(), excerpt, m.isDeleted(),   // #1237: the whole thing too
                m.isDeleted() ? null : m.body(), m.isDeleted() ? java.util.List.of() : m.mediaIds(), m.editedAt(),
                m.deletedByModerator());                                                 // #365 (F365-1)
        });
    }
}
