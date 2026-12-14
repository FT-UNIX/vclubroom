package pt.vclubroom.community.application;

import java.sql.Array;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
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
import pt.vclubroom.media.api.MediaCatalog;
import pt.vclubroom.media.api.MediaKind;
import pt.vclubroom.media.api.MediaPurpose;
import pt.vclubroom.media.api.MediaView;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * The Community tab (E32-S01): Threads-style posts in topics, for everyone signed in. A post has up to 500 characters
 * and 4 images; replies thread below their root post. People never see posts by those they blocked or who blocked
 * them. Authors delete their own; moderation comes with E32-S03.
 */
@Service
public class CommunityService {

    public static final int MAX_LENGTH = 500;
    public static final int MAX_IMAGES = 4;
    static final int PAGE = 30;

    private final NamedParameterJdbcTemplate jdbc;
    private final MediaCatalog media;
    private final UserDirectory users;
    private final Blocks blocks;
    private final pt.vclubroom.social.api.Follows follows;
    private final Clock clock;
    private final pt.vclubroom.emoji.api.EmojiCatalog customEmoji;

    CommunityService(NamedParameterJdbcTemplate jdbc, MediaCatalog media, UserDirectory users, Blocks blocks,
                     pt.vclubroom.social.api.Follows follows, Clock clock, pt.vclubroom.emoji.api.EmojiCatalog customEmoji) {
        this.follows = follows;
        this.customEmoji = customEmoji;
        this.jdbc = jdbc;
        this.media = media;
        this.users = users;
        this.blocks = blocks;
        this.clock = clock;
    }

    private record Row(UUID id, UUID topicId, UUID authorId, String body, List<UUID> mediaIds, UUID rootId, UUID replyToId,
                       int replyCount, Instant createdAt, boolean deleted, boolean hidden, UUID repostOf, UUID quoteOf) { }

    private static final String COLUMNS =
        "id, topic_id, author_id, body, media_ids, root_id, reply_to_id, reply_count, created_at, deleted_at, hidden_at, repost_of, quote_of";

    @Transactional(readOnly = true)
    public List<TopicView> topics() {
        return jdbc.query("select id, slug, name, description from community.topics where archived_at is null order by position, name",
            (rs, n) -> topic(rs));
    }

    /** Posts (not replies), newest first; in one topic when topic is a slug; following: only people I follow (E32-S07). */
    @Transactional(readOnly = true)
    public CommunityPage posts(UUID me, String topic, Instant before) {
        return posts(me, topic, before, false);
    }

    @Transactional(readOnly = true)
    public CommunityPage posts(UUID me, String topic, Instant before, boolean following) {
        var params = new MapSqlParameterSource("before", Timestamp.from(before == null ? clock.instant() : before))
            .addValue("hidden", array(hiddenFrom(me))).addValue("limit", PAGE);
        String where = "root_id is null and deleted_at is null and hidden_at is null and created_at < :before and not (author_id = any(cast(:hidden as uuid[])))";
        if (following) {
            where += " and author_id = any(cast(:followed as uuid[]))";
            params.addValue("followed", array(follows.followeesOf(me)));
        } else {
            where += " and repost_of is null";                               // E32-S08: reposts reach followers, not Everything
        }
        if (topic != null && !topic.isBlank()) {
            where += " and topic_id = (select id from community.topics where slug = :topic)";
            params.addValue("topic", topic);
        }
        List<Row> rows = jdbc.query("select " + COLUMNS + " from community.posts where " + where
            + " order by created_at desc, id limit :limit", params, (rs, n) -> row(rs));
        List<CommunityPostView> items = views(rows, me);
        return new CommunityPage(items, rows.size() == PAGE ? rows.getLast().createdAt() : null);
    }

    /** A post and its replies, oldest first; replies by people hidden from me are left out. */
    @Transactional(readOnly = true)
    public CommunityThread thread(UUID me, UUID postId) {
        Row root = find(postId);
        Set<UUID> hidden = hiddenFrom(me);
        if (root.rootId() != null) {
            return thread(me, root.rootId());                                 // a reply's link opens its whole thread
        }
        if (root.repostOf() != null && !root.deleted()) {
            return thread(me, root.repostOf());                               // a repost opens the post it shares (E32-S08)
        }
        if (root.deleted() || root.hidden() || hidden.contains(root.authorId())) {
            throw new NotFoundException("COMMUNITY_POST_NOT_FOUND", "This post isn't available.");
        }
        List<Row> replies = jdbc.query("select " + COLUMNS + " from community.posts where root_id = :root order by created_at, id",
            new MapSqlParameterSource("root", postId), (rs, n) -> row(rs)).stream()
            .filter(r -> !hidden.contains(r.authorId())).toList();
        List<Row> all = new ArrayList<>(List.of(root));
        all.addAll(replies);
        List<CommunityPostView> views = views(all, me);
        return new CommunityThread(views.getFirst(), views.subList(1, views.size()));
    }

    /** A new post in a topic, or a reply (replyTo: a post or a reply, which puts it in that thread). */
    @Transactional
    public CommunityPostView publish(UUID me, UUID topicId, String body, List<UUID> mediaIds, UUID replyTo) {
        return publish(me, topicId, body, mediaIds, replyTo, null);
    }

    /** quoteOf (E32-S08): the post this one quotes; in its topic unless another is chosen. */
    @Transactional
    public CommunityPostView publish(UUID me, UUID topicId, String body, List<UUID> mediaIds, UUID replyTo, UUID quoteOf) {
        UUID quoted = null;
        if (quoteOf != null) {
            Row original = shareable(me, quoteOf);
            quoted = original.id();
            if (topicId == null && replyTo == null) {
                topicId = original.topicId();
            }
        }
        String text = body == null ? "" : body.strip();
        List<UUID> images = mediaIds == null ? List.of() : List.copyOf(new java.util.LinkedHashSet<>(mediaIds));
        if (text.isEmpty() && images.isEmpty()) {
            throw new InvalidRequestException("COMMUNITY_POST_EMPTY", "Write something or add an image.");
        }
        if (text.codePointCount(0, text.length()) > MAX_LENGTH) {
            throw new InvalidRequestException("COMMUNITY_POST_TOO_LONG", "A post can have up to " + MAX_LENGTH + " characters.");
        }
        if (images.size() > MAX_IMAGES) {
            throw new InvalidRequestException("COMMUNITY_TOO_MANY_IMAGES", "A post can have up to " + MAX_IMAGES + " images.");
        }
        UUID root = null;
        UUID topic = topicId;
        if (replyTo != null) {
            Row parent = find(replyTo);
            if (parent.deleted() || parent.hidden() || blocks.eitherBlocked(me, parent.authorId())) {
                throw new NotFoundException("COMMUNITY_POST_NOT_FOUND", "This post isn't available.");
            }
            root = parent.rootId() == null ? parent.id() : parent.rootId();
            topic = parent.topicId();
        } else if (topic == null || !Boolean.TRUE.equals(jdbc.queryForObject(
                "select exists (select 1 from community.topics where id = :id and archived_at is null)",
                new MapSqlParameterSource("id", topic), Boolean.class))) {
            throw new InvalidRequestException("COMMUNITY_TOPIC_INVALID", "Choose a topic.");
        }
        if (!images.isEmpty()) {
            List<MediaView> attached = media.attach(images, me, MediaPurpose.POST_ATTACHMENT);
            if (attached.stream().anyMatch(m -> m.kind() != MediaKind.IMAGE)) {
                throw new InvalidRequestException("COMMUNITY_IMAGES_ONLY", "Community posts take images only.");
            }
        }
        UUID id = UUID.randomUUID();
        Instant now = clock.instant();
        jdbc.update("""
            insert into community.posts (id, topic_id, author_id, body, media_ids, root_id, reply_to_id, quote_of, created_at)
            values (:id, :topic, :author, :body, cast(:media as uuid[]), :root, :replyTo, :quote, :at)""",
            new MapSqlParameterSource("id", id).addValue("topic", topic).addValue("author", me).addValue("body", text)
                .addValue("media", array(images)).addValue("root", root).addValue("replyTo", replyTo).addValue("quote", quoted)
                .addValue("at", Timestamp.from(now)));
        if (root != null) {
            jdbc.update("update community.posts set reply_count = reply_count + 1 where id = :root", new MapSqlParameterSource("root", root));
        }
        return views(List.of(find(id)), me).getFirst();
    }

    /**
     * Adds or removes my reaction (any one emoji, E32-S04), idempotently; answers the post as I see it afterwards. Not on
     * removed posts or across a block.
     */
    @Transactional
    public CommunityPostView react(UUID me, UUID postId, String emoji, boolean add) {
        boolean custom = pt.vclubroom.emoji.api.EmojiCatalog.isToken(emoji);                // E39-S02: the Community's set
        if (!custom && !pt.vclubroom.shared.text.Emoji.isSingle(emoji)) {
            throw new InvalidRequestException("UNKNOWN_REACTION", "A reaction is one emoji.");
        }
        if (add && custom && !customEmoji.exists(null, emoji)) {
            throw new InvalidRequestException("UNKNOWN_REACTION", "The Community has no emoji called " + emoji + ".");
        }
        Row row = find(postId);
        if (row.deleted() || row.hidden() || blocks.eitherBlocked(me, row.authorId())) {
            throw new NotFoundException("COMMUNITY_POST_NOT_FOUND", "This post isn't available.");
        }
        var params = new MapSqlParameterSource("post", postId).addValue("me", me).addValue("emoji", emoji)
            .addValue("at", Timestamp.from(clock.instant()));
        jdbc.update(add
            ? "insert into community.reactions (post_id, user_id, emoji, created_at) values (:post, :me, :emoji, :at) on conflict do nothing"
            : "delete from community.reactions where post_id = :post and user_id = :me and emoji = :emoji", params);
        return views(List.of(find(postId)), me).getFirst();
    }

    /** Reposts a post to my followers (E32-S08), once; a repost of a repost shares the original. */
    @Transactional
    public CommunityPostView repost(UUID me, UUID postId) {
        Row original = shareable(me, postId);
        jdbc.update("""
            insert into community.posts (id, topic_id, author_id, body, repost_of, created_at)
            values (:id, :topic, :me, '', :original, :at) on conflict do nothing""",
            new MapSqlParameterSource("id", UUID.randomUUID()).addValue("topic", original.topicId()).addValue("me", me)
                .addValue("original", original.id()).addValue("at", Timestamp.from(clock.instant())));
        return views(List.of(find(original.id())), me).getFirst();
    }

    @Transactional
    public CommunityPostView unrepost(UUID me, UUID postId) {
        Row target = find(postId);
        UUID original = target.repostOf() == null ? target.id() : target.repostOf();
        jdbc.update("update community.posts set deleted_at = :at where author_id = :me and repost_of = :original and deleted_at is null",
            new MapSqlParameterSource("at", Timestamp.from(clock.instant())).addValue("me", me).addValue("original", original));
        return views(List.of(find(original)), me).getFirst();
    }

    /** The post behind postId that may be reposted or quoted: not removed, not across a block; reposts lead to their original. */
    private Row shareable(UUID me, UUID postId) {
        Row target = find(postId);
        Row original = target.repostOf() == null ? target : find(target.repostOf());
        if (original.deleted() || original.hidden() || blocks.eitherBlocked(me, original.authorId())) {
            throw new NotFoundException("COMMUNITY_POST_NOT_FOUND", "This post isn't available.");
        }
        return original;
    }

    /** E32-S09: the community post someone pinned to their profile, if it's still there and they aren't across a block. */
    @Transactional(readOnly = true)
    public java.util.Optional<CommunityPostView> pinnedOf(UUID me, UUID userId) {
        if (!me.equals(userId) && blocks.eitherBlocked(me, userId)) {
            return java.util.Optional.empty();
        }
        return jdbc.queryForList("select post_id from community.pinned_posts where user_id = :u", new MapSqlParameterSource("u", userId),
                UUID.class).stream().findFirst()
            .map(this::find).filter(r -> !r.deleted() && !r.hidden())
            .map(r -> views(List.of(r), me).getFirst());
    }

    /** Pins one of my own posts (not a reply or a repost) to my profile; null unpins. */
    @Transactional
    public void pin(UUID me, UUID postId) {
        if (postId == null) {
            jdbc.update("delete from community.pinned_posts where user_id = :me", new MapSqlParameterSource("me", me));
            return;
        }
        Row row = find(postId);
        if (!row.authorId().equals(me) || row.rootId() != null || row.repostOf() != null || row.deleted() || row.hidden()) {
            throw new InvalidRequestException("COMMUNITY_CANNOT_PIN", "You can pin one of your own posts.");
        }
        jdbc.update("""
            insert into community.pinned_posts (user_id, post_id) values (:me, :post)
            on conflict (user_id) do update set post_id = excluded.post_id""", new MapSqlParameterSource("me", me).addValue("post", postId));
    }

    /** Authors delete their own posts and replies; a deleted post's replies stay in its thread. */
    @Transactional
    public void delete(UUID me, UUID postId) {
        Row row = find(postId);
        if (!row.authorId().equals(me)) {
            throw new ForbiddenException("COMMUNITY_NOT_YOURS", "You can only delete your own posts.");
        }
        if (row.deleted()) {
            return;
        }
        jdbc.update("update community.posts set deleted_at = :at where id = :id",
            new MapSqlParameterSource("at", Timestamp.from(clock.instant())).addValue("id", postId));
        if (row.rootId() != null) {
            jdbc.update("update community.posts set reply_count = greatest(reply_count - 1, 0) where id = :root",
                new MapSqlParameterSource("root", row.rootId()));
        }
    }

    private Row find(UUID id) {
        return jdbc.query("select " + COLUMNS + " from community.posts where id = :id", new MapSqlParameterSource("id", id), (rs, n) -> row(rs))
            .stream().findFirst().orElseThrow(() -> new NotFoundException("COMMUNITY_POST_NOT_FOUND", "This post isn't available."));
    }

    private Set<UUID> hiddenFrom(UUID me) {
        Set<UUID> hidden = new HashSet<>(blocks.blockedBy(me));
        hidden.addAll(blocks.blockersOf(me));
        return hidden;
    }

    private List<CommunityPostView> views(List<Row> rows, UUID me) {
        return views(rows, me, true);
    }

    /** embed: also load the posts reposts and quotes point at (one level: embedded ones don't embed again). */
    private List<CommunityPostView> views(List<Row> rows, UUID me, boolean embed) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<UUID, CommunityPostView> embedded = new java.util.HashMap<>();
        if (embed) {
            Set<UUID> ids = rows.stream().flatMap(r -> java.util.stream.Stream.of(r.repostOf(), r.quoteOf()))
                .filter(java.util.Objects::nonNull).collect(Collectors.toSet());
            if (!ids.isEmpty()) {
                Set<UUID> hiddenPeople = hiddenFrom(me);
                List<Row> originals = jdbc.query("select " + COLUMNS + " from community.posts where id in (:ids)",
                    new MapSqlParameterSource("ids", ids), (rs, n) -> row(rs)).stream()
                    .map(o -> hiddenPeople.contains(o.authorId())                 // across a block: shown as removed
                        ? new Row(o.id(), o.topicId(), o.authorId(), o.body(), o.mediaIds(), o.rootId(), o.replyToId(), o.replyCount(),
                            o.createdAt(), true, false, null, null) : o)
                    .toList();
                views(originals, me, false).forEach(v -> embedded.put(v.id(), v));
            }
        }
        Map<UUID, long[]> reposts = new java.util.HashMap<>();
        jdbc.query("""
            select repost_of, count(*) as n, bool_or(author_id = :me) as mine from community.posts
            where repost_of in (:ids) and deleted_at is null group by repost_of""",
            new MapSqlParameterSource("ids", rows.stream().map(Row::id).toList()).addValue("me", me),
            rs -> { reposts.put(rs.getObject("repost_of", UUID.class), new long[] {rs.getLong("n"), rs.getBoolean("mine") ? 1 : 0}); });
        Map<UUID, TopicView> topics = new LinkedHashMap<>();
        jdbc.query("select id, slug, name, description from community.topics where id in (:ids)",
            new MapSqlParameterSource("ids", rows.stream().map(Row::topicId).collect(Collectors.toSet())),
            rs -> { topics.put(rs.getObject("id", UUID.class), topic(rs)); });
        Map<UUID, UserSummary> people = users.findByIds(rows.stream().map(Row::authorId).collect(Collectors.toSet()));
        Set<UUID> mediaIds = rows.stream().filter(r -> !r.deleted() && !r.hidden()).flatMap(r -> r.mediaIds().stream()).collect(Collectors.toSet());
        Map<UUID, MediaView> resolved = mediaIds.isEmpty() ? Map.of() : media.resolve(mediaIds);
        Map<UUID, Map<String, Long>> counts = new java.util.HashMap<>();
        Map<UUID, List<String>> mine = new java.util.HashMap<>();
        jdbc.query("""
            select post_id, emoji, count(*) as n, bool_or(user_id = :me) as mine, min(created_at) as first
            from community.reactions where post_id in (:ids) group by post_id, emoji order by first""",
            new MapSqlParameterSource("ids", rows.stream().map(Row::id).toList()).addValue("me", me), rs -> {
                UUID post = rs.getObject("post_id", UUID.class);
                counts.computeIfAbsent(post, k -> new LinkedHashMap<>()).put(rs.getString("emoji"), rs.getLong("n"));
                if (rs.getBoolean("mine")) {
                    mine.computeIfAbsent(post, k -> new ArrayList<>()).add(rs.getString("emoji"));
                }
            });
        return rows.stream().map(r -> r.deleted() || r.hidden()
            ? new CommunityPostView(r.id(), topics.get(r.topicId()), null, null, List.of(), r.rootId(), r.replyToId(), r.replyCount(),
                r.createdAt(), true, false, r.hidden() && !r.deleted(), Map.of(), List.of(), null, null, 0, false)
            : new CommunityPostView(r.id(), topics.get(r.topicId()), people.get(r.authorId()), r.body(),
                r.mediaIds().stream().map(resolved::get).filter(java.util.Objects::nonNull).toList(), r.rootId(), r.replyToId(),
                r.replyCount(), r.createdAt(), false, r.authorId().equals(me), false,
                counts.getOrDefault(r.id(), Map.of()), mine.getOrDefault(r.id(), List.of()),
                r.repostOf() == null ? null : embedded.get(r.repostOf()), r.quoteOf() == null ? null : embedded.get(r.quoteOf()),
                reposts.getOrDefault(r.id(), new long[] {0, 0})[0], reposts.getOrDefault(r.id(), new long[] {0, 0})[1] == 1))
            .toList();
    }

    private static TopicView topic(ResultSet rs) throws SQLException {
        return new TopicView(rs.getObject("id", UUID.class), rs.getString("slug"), rs.getString("name"), rs.getString("description"));
    }

    private static Row row(ResultSet rs) throws SQLException {
        Array media = rs.getArray("media_ids");
        List<UUID> mediaIds = media == null ? List.of() : Arrays.stream((Object[]) media.getArray()).map(o -> (UUID) o).toList();
        return new Row(rs.getObject("id", UUID.class), rs.getObject("topic_id", UUID.class), rs.getObject("author_id", UUID.class),
            rs.getString("body"), mediaIds, rs.getObject("root_id", UUID.class), rs.getObject("reply_to_id", UUID.class),
            rs.getInt("reply_count"), rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("deleted_at") != null,
            rs.getTimestamp("hidden_at") != null, rs.getObject("repost_of", UUID.class), rs.getObject("quote_of", UUID.class));
    }

    private static String array(java.util.Collection<UUID> ids) {
        return "{" + ids.stream().map(UUID::toString).collect(Collectors.joining(",")) + "}";
    }
}
