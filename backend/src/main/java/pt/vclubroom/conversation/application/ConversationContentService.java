package pt.vclubroom.conversation.application;

import java.sql.Timestamp;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.conversation.api.ConversationContent;

/** ConversationContent for reports and notifications (E27-S04): never more than one message at a time. */
@Service
class ConversationContentService implements ConversationContent {

    private static final int EXCERPT = 200;

    private final JdbcTemplate jdbc;
    private final pt.vclubroom.identity.api.UserDirectory users;

    ConversationContentService(JdbcTemplate jdbc, pt.vclubroom.identity.api.UserDirectory users) {
        this.jdbc = jdbc;
        this.users = users;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<DirectMessageRef> message(long messageId) {
        return jdbc.query("select conversation_id, author_id, body, media_ids, edited_at, deleted_at, system from conversation.messages where id = ?",
            (rs, n) -> rs.getBoolean("system") ? null : new DirectMessageRef(rs.getObject("conversation_id", UUID.class),
                rs.getObject("author_id", UUID.class), rs.getTimestamp("deleted_at") != null ? null : excerpt(plain(rs.getString("body"))),
                rs.getTimestamp("deleted_at") != null, rs.getTimestamp("deleted_at") != null ? null : rs.getString("body"),
                rs.getTimestamp("deleted_at") != null ? java.util.List.of() : java.util.List.of((UUID[]) rs.getArray("media_ids").getArray()),
                rs.getTimestamp("edited_at") == null ? null : rs.getTimestamp("edited_at").toInstant()), messageId).stream().filter(java.util.Objects::nonNull).findFirst();
    }

    @Override
    @Transactional(readOnly = true)
    public boolean isParticipant(UUID conversationId, UUID userId) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
            select exists (select 1 from conversation.participants where conversation_id = ? and user_id = ? and left_at is null)""",
            Boolean.class, conversationId, userId));
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<ReadState> readState(UUID conversationId, UUID userId) {
        return jdbc.query("""
            select last_read_message_id, last_read_at from conversation.participants
            where conversation_id = ? and user_id = ? and left_at is null""", (rs, n) -> {
                long last = rs.getLong("last_read_message_id");
                boolean none = rs.wasNull();                      // right after its own getter
                Timestamp at = rs.getTimestamp("last_read_at");
                return new ReadState(none ? null : last, at == null ? null : at.toInstant());
            }, conversationId, userId).stream().findFirst();
    }

    /** E38-S03: mentions as "@name", not tokens, in what reports show. */
    private String plain(String body) {
        var mentioned = Mentions.in(body);
        return mentioned.isEmpty() ? body : Mentions.plain(body, users.findByIds(mentioned));
    }

    private static String excerpt(String body) {
        return body.length() <= EXCERPT ? body : body.substring(0, EXCERPT - 1) + "…";
    }
}
