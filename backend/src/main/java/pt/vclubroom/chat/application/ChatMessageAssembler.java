package pt.vclubroom.chat.application;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import pt.vclubroom.chat.domain.ChatMessage;
import pt.vclubroom.chat.persistence.ChatMessageRepository;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.media.api.MediaCatalog;
import pt.vclubroom.media.api.MediaView;

/**
 * Messages → views with one query each for the authors, the media, the quoted messages and the reactions, whatever the
 * page size. viewer null: the copy pushed to everyone (every reaction counted, myReactions empty); otherwise that
 * person's copy, counted without people across a block from them (E58, as in direct messages).
 */
@Component
class ChatMessageAssembler {

    private static final int REPLY_PREVIEW = 140;

    private final UserDirectory users;
    private final MediaCatalog mediaCatalog;
    private final ChatMessageRepository repository;
    private final Blocks blocks;
    private final JdbcTemplate jdbc;

    ChatMessageAssembler(UserDirectory users, MediaCatalog mediaCatalog, ChatMessageRepository repository, Blocks blocks,
                         JdbcTemplate jdbc) {
        this.users = users;
        this.mediaCatalog = mediaCatalog;
        this.repository = repository;
        this.blocks = blocks;
        this.jdbc = jdbc;
    }

    List<ChatMessageView> toViews(List<ChatMessage> messages, UUID viewer) {
        List<Long> replyIds = messages.stream().map(ChatMessage::replyToId).filter(Objects::nonNull).distinct().toList();
        Map<Long, ChatMessage> quoted = replyIds.isEmpty() ? Map.of()
            : repository.findAllById(replyIds).stream().collect(Collectors.toMap(ChatMessage::id, m -> m));
        Set<UUID> people = messages.stream().map(ChatMessage::authorId).collect(Collectors.toCollection(HashSet::new));
        quoted.values().forEach(q -> people.add(q.authorId()));
        Map<UUID, UserSummary> authors = users.findByIds(people);
        Collection<UUID> mediaIds = messages.stream().filter(m -> !m.isDeleted()).flatMap(m -> m.mediaIds().stream()).toList();
        Map<UUID, MediaView> media = mediaCatalog.resolve(mediaIds);

        Set<UUID> hidden = new HashSet<>();
        if (viewer != null) {
            hidden.addAll(blocks.blockedBy(viewer));
            hidden.addAll(blocks.blockersOf(viewer));
        }
        Map<Long, Map<String, Long>> counts = new HashMap<>();
        Map<Long, List<String>> mine = new HashMap<>();
        List<Long> ids = messages.stream().map(ChatMessage::id).filter(Objects::nonNull).toList();
        if (!ids.isEmpty()) {
            jdbc.query("select message_id, user_id, emoji from chat.reactions where message_id = any(?) order by created_at", rs -> {
                long id = rs.getLong(1);
                UUID who = rs.getObject(2, UUID.class);
                String emoji = rs.getString(3);
                if (who.equals(viewer)) {
                    mine.computeIfAbsent(id, k -> new ArrayList<>()).add(emoji);
                }
                if (!hidden.contains(who)) {
                    counts.computeIfAbsent(id, k -> new LinkedHashMap<>()).merge(emoji, 1L, Long::sum);
                }
            }, (Object) ids.toArray(Long[]::new));
        }
        return messages.stream().map(m -> {
            ChatMessage q = m.replyToId() == null ? null : quoted.get(m.replyToId());
            ChatMessageView.ReplyPreview reply = q == null ? null : new ChatMessageView.ReplyPreview(q.id(), authors.get(q.authorId()),
                q.isDeleted() ? null : preview(q.body()), q.isDeleted());
            return new ChatMessageView(m.id(), m.channelId(), m.era(), authors.get(m.authorId()),
                m.isDeleted() ? null : m.body(),
                m.isDeleted() ? List.of() : m.mediaIds().stream().map(media::get).filter(Objects::nonNull).toList(),
                m.clientNonce(), m.isDeleted(), m.createdAt(), m.editedAt(), m.systemKind(), reply,
                counts.getOrDefault(m.id(), Map.of()), mine.getOrDefault(m.id(), List.of()));
        }).toList();
    }

    /** The copy pushed to the channel, the same for everyone. */
    ChatMessageView toView(ChatMessage message) {
        return toViews(List.of(message), null).getFirst();
    }

    /** One person's copy. */
    ChatMessageView toView(ChatMessage message, UUID viewer) {
        return toViews(List.of(message), viewer).getFirst();
    }

    private static String preview(String body) {
        return body == null || body.length() <= REPLY_PREVIEW ? body : body.substring(0, REPLY_PREVIEW - 1) + "…";
    }
}
