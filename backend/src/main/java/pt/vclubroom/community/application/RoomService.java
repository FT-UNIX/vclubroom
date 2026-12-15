package pt.vclubroom.community.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.emoji.api.EmojiCatalog;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.media.api.MediaCatalog;
import pt.vclubroom.media.api.MediaPurpose;
import pt.vclubroom.media.api.MediaView;
import pt.vclubroom.realtime.api.RealtimePublisher;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.text.Emoji;

/**
 * A live chat room per community topic (E32-S02), for everyone signed in. History hides people across a block both
 * ways. Live messages go to /topic/community/{topicId}/messages for every subscriber, with their author, so each client
 * hides the people it blocked. E58: authors edit their messages, messages reply to others of the room, and people react
 * with one emoji or one of the Community's custom emoji. A message is broadcast as it is, so its reaction counts are
 * everyone's; myReactions is the caller's own in HTTP answers and empty in pushes. Attachments use club chat's upload
 * and links (short-lived links given to whoever gets the message); a deleted or removed message shows none, and its files
 * stay stored, as in club chat.
 */
@Service
public class RoomService {

    public static final int MAX_LENGTH = 1000;
    static final int MAX_ATTACHMENTS = 10;                                 // as in club chat and direct messages
    static final int PAGE = 50;
    private static final int REPLY_PREVIEW = 140;

    private final NamedParameterJdbcTemplate jdbc;
    private final UserDirectory users;
    private final Blocks blocks;
    private final RealtimePublisher realtime;
    private final Clock clock;
    private final EmojiCatalog customEmoji;
    private final MediaCatalog media;

    RoomService(NamedParameterJdbcTemplate jdbc, UserDirectory users, Blocks blocks, RealtimePublisher realtime, Clock clock,
                EmojiCatalog customEmoji, MediaCatalog media) {
        this.media = media;
        this.jdbc = jdbc;
        this.users = users;
        this.blocks = blocks;
        this.realtime = realtime;
        this.clock = clock;
        this.customEmoji = customEmoji;
    }

    public static String topic(UUID topicId) {
        return "/topic/community/" + topicId + "/messages";
    }

    private record Row(long id, UUID topicId, UUID authorId, String body, Instant createdAt, boolean deleted, boolean hidden,
                       UUID clientNonce, Instant editedAt, Long replyToId, List<UUID> mediaIds) { }

    private static Row row(java.sql.ResultSet rs) throws java.sql.SQLException {
        Timestamp edited = rs.getTimestamp("edited_at");
        return new Row(rs.getLong("id"), rs.getObject("topic_id", UUID.class), rs.getObject("author_id", UUID.class),
            rs.getString("body"), rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("deleted_at") != null,
            rs.getTimestamp("hidden_at") != null, rs.getObject("client_nonce", UUID.class), edited == null ? null : edited.toInstant(),
            rs.getObject("reply_to_id", Long.class), uuids(rs.getArray("media_ids")));
    }

    private static List<UUID> uuids(java.sql.Array array) throws java.sql.SQLException {
        if (array == null) {
            return List.of();
        }
        return java.util.Arrays.stream((Object[]) array.getArray()).map(v -> v instanceof UUID u ? u : UUID.fromString(v.toString())).toList();
    }

    @Transactional(readOnly = true)
    public RoomPage history(UUID me, String topicSlug, Long before) {
        UUID topicId = topicId(topicSlug, false);
        Set<UUID> hidden = acrossABlock(me);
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
        return new RoomPage(views(ascending, me), rows.size() == PAGE ? rows.getLast().id() : null);
    }

    @Transactional
    public RoomMessageView send(UUID me, String topicSlug, String body) {
        return send(me, topicSlug, body, null, null, List.of());
    }

    /**
     * E58: clientNonce, made by the app before sending and the same on every retry (null: none, as from older clients);
     * a retry answers the message it already created, without pushing it again. replyToId: a message of this room that
     * mine answers, one I can see (not deleted, not removed by a moderator, not from someone across a block). mediaIds:
     * up to 10 files uploaded for chat, as in club chat; a message needs text or an attachment.
     */
    @Transactional
    public RoomMessageView send(UUID me, String topicSlug, String body, UUID clientNonce, Long replyToId, List<UUID> mediaIds) {
        UUID topicId = topicId(topicSlug, true);
        var existing = byNonce(topicId, me, clientNonce);
        if (existing.isPresent()) {
            return views(List.of(existing.get()), me).getFirst();           // a retry: the same message, not a new one
        }
        List<UUID> attached = mediaIds == null ? List.of() : mediaIds.stream().filter(Objects::nonNull).distinct().toList();
        if (attached.size() > MAX_ATTACHMENTS) {
            throw new InvalidRequestException("TOO_MANY_ATTACHMENTS", "Up to " + MAX_ATTACHMENTS + " attachments per message.");
        }
        String text = attached.isEmpty() || (body != null && !body.isBlank()) ? cleaned(body) : "";
        if (replyToId != null && find(replyToId).filter(r -> r.topicId().equals(topicId) && !r.deleted() && !r.hidden()
            && !blocks.eitherBlocked(me, r.authorId())).isEmpty()) {
            throw new InvalidRequestException("REPLY_NOT_FOUND", "The message you're replying to isn't in this room.");
        }
        media.attach(attached, me, MediaPurpose.CHAT_ATTACHMENT);          // BR-19, as in club chat
        Long id = jdbc.query("""
                insert into community.room_messages (topic_id, author_id, body, created_at, client_nonce, reply_to_id, media_ids)
                values (:topic, :author, :body, :at, :nonce, :reply, cast(:files as uuid[]))
                on conflict (topic_id, author_id, client_nonce) where client_nonce is not null do nothing returning id""",
            new MapSqlParameterSource("topic", topicId).addValue("author", me).addValue("body", text)
                .addValue("at", Timestamp.from(clock.instant())).addValue("nonce", clientNonce).addValue("reply", replyToId)
                .addValue("files", attached.stream().map(UUID::toString).collect(Collectors.joining(",", "{", "}"))),
            (rs, n) -> rs.getLong(1)).stream().findFirst().orElse(null);
        if (id == null) {                                                   // the same retry, at the same moment
            return views(List.of(byNonce(topicId, me, clientNonce).orElseThrow()), me).getFirst();
        }
        Row row = find(id).orElseThrow();
        realtime.toTopic(topic(topicId), "message.created", views(List.of(row), null).getFirst());
        return views(List.of(row), me).getFirst();
    }

    /** E58: authors edit their own messages while the room is open, never deleted or removed ones; the room sees it. */
    @Transactional
    public RoomMessageView edit(UUID me, long messageId, String body) {
        Row row = require(messageId);
        if (!row.authorId().equals(me)) {
            throw new ForbiddenException("ROOM_MESSAGE_NOT_YOURS", "You can only edit your own messages.");
        }
        if (row.deleted() || row.hidden()) {
            throw new ForbiddenException("CANNOT_EDIT", "You cannot edit this message.");
        }
        requireOpenTopic(row.topicId());
        jdbc.update("update community.room_messages set body = :body, edited_at = :at where id = :id",
            new MapSqlParameterSource("body", cleaned(body)).addValue("at", Timestamp.from(clock.instant())).addValue("id", messageId));
        return pushed(messageId, me);
    }

    /**
     * E58: my reaction with one emoji or one of the Community's custom emoji, added or taken back, idempotently. Only
     * while the room is open, never on a deleted or removed message, nor on one from someone across a block (as on
     * community posts). The room gets message.updated with the new counts.
     */
    @Transactional
    public RoomMessageView react(UUID me, long messageId, String emoji, boolean add) {
        boolean custom = EmojiCatalog.isToken(emoji);
        if (!custom && !Emoji.isSingle(emoji)) {
            throw new InvalidRequestException("REACTION_INVALID", "Pick one emoji.");
        }
        if (add && custom && !customEmoji.exists(null, emoji)) {
            throw new InvalidRequestException("REACTION_INVALID", "The Community has no emoji called " + emoji + ".");   // E39-S02
        }
        Row row = require(messageId);
        if (blocks.eitherBlocked(me, row.authorId())) {
            throw new NotFoundException("ROOM_MESSAGE_NOT_FOUND", "This message isn't available.");
        }
        if (row.deleted() || row.hidden()) {
            throw new InvalidRequestException("CANNOT_REACT", "You can't react to this message.");
        }
        requireOpenTopic(row.topicId());
        var params = new MapSqlParameterSource("id", messageId).addValue("me", me).addValue("emoji", emoji)
            .addValue("at", Timestamp.from(clock.instant()));
        jdbc.update(add
            ? "insert into community.room_reactions (message_id, user_id, emoji, created_at) values (:id, :me, :emoji, :at) on conflict do nothing"
            : "delete from community.room_reactions where message_id = :id and user_id = :me and emoji = :emoji", params);
        return pushed(messageId, me);
    }

    /** Authors delete their own messages; everyone in the room sees it go. */
    @Transactional
    public void delete(UUID me, long messageId) {
        Row row = require(messageId);
        if (!row.authorId().equals(me)) {
            throw new ForbiddenException("ROOM_MESSAGE_NOT_YOURS", "You can only delete your own messages.");
        }
        if (row.deleted() || row.hidden()) {
            return;
        }
        jdbc.update("update community.room_messages set deleted_at = :at where id = :id",
            new MapSqlParameterSource("at", Timestamp.from(clock.instant())).addValue("id", messageId));
        realtime.toTopic(topic(row.topicId()), "message.deleted", broadcastView(messageId));
    }

    /** The copy of a message pushed to its room, the same for everyone (a moderator's removal pushes it too). */
    RoomMessageView broadcastView(long messageId) {
        return views(List.of(require(messageId)), null).getFirst();
    }

    /** Pushes message.updated to the room; my own copy back. */
    private RoomMessageView pushed(long messageId, UUID me) {
        Row row = require(messageId);
        realtime.toTopic(topic(row.topicId()), "message.updated", views(List.of(row), null).getFirst());
        return views(List.of(row), me).getFirst();
    }

    private static String cleaned(String body) {
        String text = body == null ? "" : body.strip();
        if (text.isEmpty()) {
            throw new InvalidRequestException("ROOM_MESSAGE_EMPTY", "Write something.");
        }
        if (text.codePointCount(0, text.length()) > MAX_LENGTH) {
            throw new InvalidRequestException("ROOM_MESSAGE_TOO_LONG", "A message can have up to " + MAX_LENGTH + " characters.");
        }
        return text;
    }

    private Optional<Row> find(long messageId) {
        return jdbc.query("select * from community.room_messages where id = :id", new MapSqlParameterSource("id", messageId),
            (rs, n) -> row(rs)).stream().findFirst();
    }

    private Row require(long messageId) {
        return find(messageId).orElseThrow(() -> new NotFoundException("ROOM_MESSAGE_NOT_FOUND", "This message isn't available."));
    }

    private Optional<Row> byNonce(UUID topicId, UUID authorId, UUID clientNonce) {
        if (clientNonce == null) {
            return Optional.empty();
        }
        return jdbc.query("select * from community.room_messages where topic_id = :topic and author_id = :author and client_nonce = :nonce",
            new MapSqlParameterSource("topic", topicId).addValue("author", authorId).addValue("nonce", clientNonce), (rs, n) -> row(rs))
            .stream().findFirst();
    }

    /** Changing a room's messages needs its topic not archived, as sending does. */
    private void requireOpenTopic(UUID topicId) {
        Boolean open = jdbc.queryForObject("select exists (select 1 from community.topics where id = :id and archived_at is null)",
            new MapSqlParameterSource("id", topicId), Boolean.class);
        if (!Boolean.TRUE.equals(open)) {
            throw new NotFoundException("COMMUNITY_TOPIC_NOT_FOUND", "This topic isn't available.");
        }
    }

    /** The topic behind a slug; sending needs it not archived. */
    private UUID topicId(String slug, boolean forSending) {
        return jdbc.query("select id from community.topics where slug = :slug" + (forSending ? " and archived_at is null" : ""),
                new MapSqlParameterSource("slug", slug), (rs, n) -> rs.getObject(1, UUID.class))
            .stream().findFirst().orElseThrow(() -> new NotFoundException("COMMUNITY_TOPIC_NOT_FOUND", "This topic isn't available."));
    }

    private Set<UUID> acrossABlock(UUID me) {
        Set<UUID> hidden = new HashSet<>(blocks.blockedBy(me));
        hidden.addAll(blocks.blockersOf(me));
        return hidden;
    }

    /** viewer null: the broadcast copy (myReactions empty); otherwise with the viewer's own reactions. */
    private List<RoomMessageView> views(List<Row> rows, UUID viewer) {
        if (rows.isEmpty()) {
            return List.of();
        }
        List<Long> replyIds = rows.stream().map(Row::replyToId).filter(Objects::nonNull).distinct().toList();
        Map<Long, Row> quoted = new HashMap<>();
        if (!replyIds.isEmpty()) {
            jdbc.query("select * from community.room_messages where id in (:ids)", new MapSqlParameterSource("ids", replyIds),
                (rs, n) -> row(rs)).forEach(q -> quoted.put(q.id(), q));
        }
        Set<UUID> people = rows.stream().map(Row::authorId).collect(Collectors.toCollection(HashSet::new));
        quoted.values().forEach(q -> people.add(q.authorId()));
        Map<UUID, UserSummary> authors = users.findByIds(people);
        Map<UUID, MediaView> files = media.resolve(rows.stream().filter(r -> !r.deleted() && !r.hidden())
            .flatMap(r -> r.mediaIds().stream()).toList());

        Map<Long, Map<String, Long>> counts = new HashMap<>();
        Map<Long, List<String>> mine = new HashMap<>();
        jdbc.query("select message_id, user_id, emoji from community.room_reactions where message_id in (:ids) order by created_at",
            new MapSqlParameterSource("ids", rows.stream().map(Row::id).toList()), rs -> {
                long id = rs.getLong(1);
                String emoji = rs.getString(3);
                if (rs.getObject(2, UUID.class).equals(viewer)) {
                    mine.computeIfAbsent(id, k -> new ArrayList<>()).add(emoji);
                }
                counts.computeIfAbsent(id, k -> new LinkedHashMap<>()).merge(emoji, 1L, Long::sum);
            });
        return rows.stream().map(r -> {
            Row q = r.replyToId() == null ? null : quoted.get(r.replyToId());
            boolean qGone = q != null && (q.deleted() || q.hidden());
            RoomMessageView.ReplyPreview reply = q == null ? null
                : new RoomMessageView.ReplyPreview(q.id(), authors.get(q.authorId()), qGone ? null : preview(q.body()), qGone);
            boolean gone = r.deleted() || r.hidden();
            return new RoomMessageView(r.id(), r.topicId(), authors.get(r.authorId()), gone ? null : r.body(), r.createdAt(), gone,
                r.hidden(), r.clientNonce(), r.editedAt(), reply, counts.getOrDefault(r.id(), Map.of()),
                mine.getOrDefault(r.id(), List.of()),
                gone ? List.of() : r.mediaIds().stream().map(files::get).filter(Objects::nonNull).toList());
        }).toList();
    }

    private static String preview(String body) {
        return body == null || body.length() <= REPLY_PREVIEW ? body : body.substring(0, REPLY_PREVIEW - 1) + "…";
    }
}
