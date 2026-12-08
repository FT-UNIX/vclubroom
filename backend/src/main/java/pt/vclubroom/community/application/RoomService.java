package pt.vclubroom.community.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.realtime.api.RealtimePublisher;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * A live chat room per community topic (E32-S02), for everyone signed in. History hides people across a block both
 * ways. Live messages go to /topic/community/{topicId}/messages for every subscriber, with their author, so each client
 * hides the people it blocked.
 */
@Service
public class RoomService {

    public static final int MAX_LENGTH = 1000;
    static final int PAGE = 50;

    private final NamedParameterJdbcTemplate jdbc;
    private final UserDirectory users;
    private final Blocks blocks;
    private final RealtimePublisher realtime;
    private final Clock clock;

    RoomService(NamedParameterJdbcTemplate jdbc, UserDirectory users, Blocks blocks, RealtimePublisher realtime, Clock clock) {
        this.jdbc = jdbc;
        this.users = users;
        this.blocks = blocks;
        this.realtime = realtime;
        this.clock = clock;
    }

    public static String topic(UUID topicId) {
        return "/topic/community/" + topicId + "/messages";
    }

    private record Row(long id, UUID topicId, UUID authorId, String body, Instant createdAt, boolean deleted, boolean hidden,
                       UUID clientNonce) { }

    private static Row row(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new Row(rs.getLong("id"), rs.getObject("topic_id", UUID.class), rs.getObject("author_id", UUID.class),
            rs.getString("body"), rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("deleted_at") != null,
            rs.getTimestamp("hidden_at") != null, rs.getObject("client_nonce", UUID.class));
    }

    @Transactional(readOnly = true)
    public RoomPage history(UUID me, String topicSlug, Long before) {
        UUID topicId = topicId(topicSlug, false);
        Set<UUID> hidden = new HashSet<>(blocks.blockedBy(me));
        hidden.addAll(blocks.blockersOf(me));
        List<Row> rows = jdbc.query("""
                select * from community.room_messages
                where topic_id = :topic and id < :before and not (author_id = any(cast(:hidden as uuid[])))
                order by id desc limit :limit""",
            new MapSqlParameterSource("topic", topicId).addValue("before", before == null ? Long.MAX_VALUE : before)
                .addValue("hidden", "{" + hidden.stream().map(UUID::toString).collect(Collectors.joining(",")) + "}")
                .addValue("limit", PAGE),
            (rs, n) -> row(rs));
        List<Row> ascending = new ArrayList<>(rows);
        Collections.reverse(ascending);
        return new RoomPage(views(ascending), rows.size() == PAGE ? rows.getLast().id() : null);
    }

    @Transactional
    public RoomMessageView send(UUID me, String topicSlug, String body) {
        return send(me, topicSlug, body, null);
    }

    /**
     * E58: clientNonce, made by the app before sending and the same on every retry (null: none, as from older clients);
     * a retry answers the message it already created, without pushing it again.
     */
    @Transactional
    public RoomMessageView send(UUID me, String topicSlug, String body, UUID clientNonce) {
        UUID topicId = topicId(topicSlug, true);
        var existing = byNonce(topicId, me, clientNonce);
        if (existing.isPresent()) {
            return views(List.of(existing.get())).getFirst();               // a retry: the same message, not a new one
        }
        String text = body == null ? "" : body.strip();
        if (text.isEmpty()) {
            throw new InvalidRequestException("ROOM_MESSAGE_EMPTY", "Write something.");
        }
        if (text.codePointCount(0, text.length()) > MAX_LENGTH) {
            throw new InvalidRequestException("ROOM_MESSAGE_TOO_LONG", "A message can have up to " + MAX_LENGTH + " characters.");
        }
        Instant now = clock.instant();
        Long id = jdbc.query("""
                insert into community.room_messages (topic_id, author_id, body, created_at, client_nonce)
                values (:topic, :author, :body, :at, :nonce)
                on conflict (topic_id, author_id, client_nonce) where client_nonce is not null do nothing returning id""",
            new MapSqlParameterSource("topic", topicId).addValue("author", me).addValue("body", text).addValue("at", Timestamp.from(now))
                .addValue("nonce", clientNonce),
            (rs, n) -> rs.getLong(1)).stream().findFirst().orElse(null);
        if (id == null) {                                                   // the same retry, at the same moment
            return views(List.of(byNonce(topicId, me, clientNonce).orElseThrow())).getFirst();
        }
        RoomMessageView view = views(List.of(new Row(id, topicId, me, text, now, false, false, clientNonce))).getFirst();
        realtime.toTopic(topic(topicId), "message.created", view);
        return view;
    }

    /** Authors delete their own messages; everyone in the room sees it go. */
    @Transactional
    public void delete(UUID me, long messageId) {
        Row row = jdbc.query("select * from community.room_messages where id = :id", new MapSqlParameterSource("id", messageId),
                (rs, n) -> row(rs))
            .stream().findFirst().orElseThrow(() -> new NotFoundException("ROOM_MESSAGE_NOT_FOUND", "Message not found"));
        if (!row.authorId().equals(me)) {
            throw new ForbiddenException("ROOM_MESSAGE_NOT_YOURS", "You can only delete your own messages.");
        }
        if (row.deleted() || row.hidden()) {
            return;
        }
        jdbc.update("update community.room_messages set deleted_at = :at where id = :id",
            new MapSqlParameterSource("at", Timestamp.from(clock.instant())).addValue("id", messageId));
        realtime.toTopic(topic(row.topicId()), "message.deleted",
            views(List.of(new Row(row.id(), row.topicId(), row.authorId(), null, row.createdAt(), true, false, row.clientNonce()))).getFirst());
    }

    private java.util.Optional<Row> byNonce(UUID topicId, UUID authorId, UUID clientNonce) {
        if (clientNonce == null) {
            return java.util.Optional.empty();
        }
        return jdbc.query("select * from community.room_messages where topic_id = :topic and author_id = :author and client_nonce = :nonce",
            new MapSqlParameterSource("topic", topicId).addValue("author", authorId).addValue("nonce", clientNonce), (rs, n) -> row(rs))
            .stream().findFirst();
    }

    /** The topic behind a slug; sending needs it not archived. */
    private UUID topicId(String slug, boolean forSending) {
        return jdbc.query("select id from community.topics where slug = :slug" + (forSending ? " and archived_at is null" : ""),
                new MapSqlParameterSource("slug", slug), (rs, n) -> rs.getObject(1, UUID.class))
            .stream().findFirst().orElseThrow(() -> new NotFoundException("COMMUNITY_TOPIC_NOT_FOUND", "Topic not found"));
    }

    private List<RoomMessageView> views(List<Row> rows) {
        Map<UUID, UserSummary> people = rows.isEmpty() ? Map.of() : users.findByIds(rows.stream().map(Row::authorId).collect(Collectors.toSet()));
        return rows.stream().map(r -> new RoomMessageView(r.id(), r.topicId(), people.get(r.authorId()),
            r.deleted() || r.hidden() ? null : r.body(), r.createdAt(), r.deleted() || r.hidden(), r.hidden(), r.clientNonce())).toList();
    }
}
