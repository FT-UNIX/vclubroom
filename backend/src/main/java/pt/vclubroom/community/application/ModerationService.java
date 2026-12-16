package pt.vclubroom.community.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.community.api.CommunityContent;
import pt.vclubroom.community.events.CommunityContentRemoved;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.realtime.api.RealtimePublisher;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.outbox.OutboxWriter;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.shared.web.AppLinks;

/**
 * Community moderation (E32-S03): admins appoint moderators; admins and moderators remove posts, replies and room
 * messages, which then show as removed; the author is told (CommunityContentRemoved). Reports about community content
 * go to them (the report module asks isModerator).
 */
@Service
public class ModerationService implements CommunityContent {

    public record ModeratorView(UserSummary person, Instant appointedAt) { }

    /**
     * #1773: a removed room message's open reports are decided in Rust (moderation::removals::content_removed), as a
     * Rust removal decides them: each reporter told, the moderators' notices of the round settled. {@code what}:
     * REMOVED, or HANDLED when its author had deleted it first (#1531).
     */
    static final String CONTENT_REMOVED = "moderation.content_removed";

    record ContentRemoved(String targetType, String targetId, UUID by, Instant at, String what) { }

    /** #1773: the remover's Undo reopens the reports the removal closed (moderation::removals::content_restored). */
    static final String CONTENT_RESTORED = "moderation.content_restored";

    record ContentRestored(String targetType, String targetId, UUID by, Instant removedAt, Instant at) { }

    private final NamedParameterJdbcTemplate jdbc;
    private final UserDirectory users;
    private final RealtimePublisher realtime;
    private final ApplicationEventPublisher events;
    private final pt.vclubroom.audit.api.AuditTrail audit;
    private final Clock clock;
    private final RoomService rooms;
    private final OutboxWriter outbox;

    ModerationService(NamedParameterJdbcTemplate jdbc, UserDirectory users, RealtimePublisher realtime, ApplicationEventPublisher events,
                      pt.vclubroom.audit.api.AuditTrail audit, Clock clock, RoomService rooms, OutboxWriter outbox) {
        this.rooms = rooms;
        this.outbox = outbox;
        this.audit = audit;
        this.jdbc = jdbc;
        this.users = users;
        this.realtime = realtime;
        this.events = events;
        this.clock = clock;
    }

    @Override
    @Transactional(readOnly = true)
    public boolean isModerator(UUID userId, boolean admin) {
        return admin || Boolean.TRUE.equals(jdbc.queryForObject("select exists (select 1 from community.moderators where user_id = :id)",
            new MapSqlParameterSource("id", userId), Boolean.class));
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> moderatorIds() {
        return users.activeAmong(jdbc.queryForList("select user_id from community.moderators", Map.of(), UUID.class));   // #1215 (MO-4)
    }

    @Transactional(readOnly = true)
    public List<ModeratorView> moderators() {
        var rows = jdbc.queryForList("select user_id, appointed_at from community.moderators order by appointed_at", Map.of());
        Map<UUID, UserSummary> people = users.findByIds(rows.stream().map(r -> (UUID) r.get("user_id")).toList());
        return rows.stream().filter(r -> people.containsKey((UUID) r.get("user_id")))
            .map(r -> new ModeratorView(people.get((UUID) r.get("user_id")), ((Timestamp) r.get("appointed_at")).toInstant())).toList();
    }

    /** Admins appoint by login. */
    @Transactional
    public ModeratorView appoint(Actor admin, String login) {
        UserSummary person = users.findByLogin(login == null ? "" : login.strip())
            .orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "Nobody has that login."));
        jdbc.update("insert into community.moderators (user_id, appointed_by, appointed_at) values (:id, :by, :at) on conflict do nothing",
            new MapSqlParameterSource("id", person.id()).addValue("by", admin.userId()).addValue("at", Timestamp.from(clock.instant())));
        return moderators().stream().filter(m -> m.person().id().equals(person.id())).findFirst().orElseThrow();
    }

    @Transactional
    public void dismiss(UUID userId) {
        jdbc.update("delete from community.moderators where user_id = :id", new MapSqlParameterSource("id", userId));
    }

    /** #1215 (MO-9): a Community moderator sends an admin's post to the admins (by reporting it) instead of removing it. */
    private void requireNotAnAdmins(Actor actor, UUID authorId) {
        if (!actor.admin() && users.adminIds().contains(authorId)) {
            throw new ForbiddenException("CANNOT_REMOVE_ADMIN_CONTENT", "Only admins can remove an admin's posts. Report it and an admin will look at it.");
        }
    }

    @Transactional
    public void removePost(Actor actor, UUID postId) {
        requireModerator(actor);
        var row = jdbc.queryForList("""
                select p.author_id, p.body, p.root_id, p.hidden_at, t.name as topic from community.posts p
                join community.topics t on t.id = p.topic_id where p.id = :id""", new MapSqlParameterSource("id", postId))
            .stream().findFirst().orElseThrow(() -> new NotFoundException("COMMUNITY_POST_NOT_FOUND", "This post isn't available."));
        if (row.get("hidden_at") != null) {
            return;
        }
        requireNotAnAdmins(actor, (UUID) row.get("author_id"));
        Instant now = clock.instant();
        jdbc.update("update community.posts set hidden_at = :at, hidden_by = :by where id = :id",
            new MapSqlParameterSource("at", Timestamp.from(now)).addValue("by", actor.userId()).addValue("id", postId));
        events.publishEvent(new CommunityContentRemoved((UUID) row.get("author_id"), "POST", postId.toString(), (String) row.get("topic"),
            excerpt((String) row.get("body")), actor.userId(), now));
        audit.record(actor.userId(), "COMMUNITY_POST_REMOVED", "COMMUNITY_POST", postId.toString(), (String) row.get("topic"),   // #1482: no removed text
            java.util.Map.of("authorId", row.get("author_id").toString()));                                       // E35
    }

    /**
     * Removes a room message. Answers the author's name when they had deleted it already (#1531): then nothing is
     * removed or said, its open reports are decided (in Rust, #1773), and the caller answers 409 ALREADY_DELETED once
     * this commits.
     */
    @Transactional
    public Optional<String> removeRoomMessage(Actor actor, long messageId) {
        return removeRoomMessage(actor, messageId, null, null);
    }

    /** #1080 (MO-3a, CO-1): with the reason (up to 120) and the note to the author (up to 300), both optional. */
    @Transactional
    public Optional<String> removeRoomMessage(Actor actor, long messageId, String reason, String note) {
        requireModerator(actor);
        String why = tidy(reason, REASON_MAX, "REMOVAL_REASON_TOO_LONG", "The reason can be up to " + REASON_MAX + " characters.");
        String said = tidy(note, NOTE_MAX, "REMOVAL_NOTE_TOO_LONG", "The note can be up to " + NOTE_MAX + " characters.");
        var row = jdbc.queryForList("""
                select m.author_id, m.body, cardinality(m.media_ids) as pictures, m.topic_id, m.created_at, m.hidden_at, m.deleted_at,
                       t.name as topic from community.room_messages m
                join community.topics t on t.id = m.topic_id where m.id = :id""", new MapSqlParameterSource("id", messageId))
            .stream().findFirst().orElseThrow(() -> new NotFoundException("ROOM_MESSAGE_NOT_FOUND", "This message isn't available."));
        if (row.get("hidden_at") != null) {
            return Optional.empty();
        }
        if (row.get("deleted_at") != null) {
            outbox.write(OutboxWriter.Target.RUST, CONTENT_REMOVED,
                new ContentRemoved("ROOM_MESSAGE", Long.toString(messageId), actor.userId(), clock.instant(), "HANDLED"));
            return Optional.of(users.findById((UUID) row.get("author_id")).map(UserSummary::displayName).orElse("Its author"));
        }
        Instant now = clock.instant();
        UUID topicId = (UUID) row.get("topic_id");
        UUID authorId = (UUID) row.get("author_id");
        requireNotAnAdmins(actor, authorId);
        jdbc.update("""
            update community.room_messages set hidden_at = :at, hidden_by = :by, hidden_reason = :why, hidden_note = :note
            where id = :id""",
            new MapSqlParameterSource("at", Timestamp.from(now)).addValue("by", actor.userId()).addValue("id", messageId)
                .addValue("why", why).addValue("note", said));
        outbox.write(OutboxWriter.Target.RUST, CONTENT_REMOVED,
            new ContentRemoved("ROOM_MESSAGE", Long.toString(messageId), actor.userId(), now, "REMOVED"));
        realtime.toTopic(RoomService.topic(topicId), "message.deleted", rooms.broadcastView(messageId));
        events.publishEvent(new CommunityContentRemoved(authorId, "MESSAGE", Long.toString(messageId), (String) row.get("topic"),
            excerpt((String) row.get("body")), actor.userId(), now, why, said, (String) row.get("body"),
            ((Number) row.get("pictures")).intValue()));
        var details = new java.util.LinkedHashMap<String, Object>();
        details.put("authorId", authorId.toString());
        if (why != null) {
            details.put("reason", why);
        }
        if (said != null) {
            details.put("note", said);
        }
        audit.record(actor.userId(), "ROOM_MESSAGE_REMOVED", "ROOM_MESSAGE", Long.toString(messageId), (String) row.get("topic"),   // #1482
            details);
        return Optional.empty();
    }

    /** PT-19: how long the moderator who removed something may take it back, without a reason. */
    static final java.time.Duration UNDO = java.time.Duration.ofSeconds(10);
    /** Its words are purged this long after the removal (Rust's media::retention::KEEP_REMOVED). */
    static final java.time.Duration RESTORABLE = java.time.Duration.ofDays(90);
    static final int REASON_MAX = 120;
    static final int NOTE_MAX = 300;

    /**
     * #1080 (MO-14), as Rust's moderation::removals::restore_post for posts: the remover's Undo within {@link #UNDO}
     * (no reason), else an admin with a reason within {@link #RESTORABLE}. The room shows it again; its reports stay
     * decided; the author is told (or, on an Undo, the removal notice is taken back while unread).
     */
    @Transactional
    public void restoreRoomMessage(Actor actor, long messageId, String reason) {
        requireModerator(actor);
        var row = jdbc.queryForList("""
                select m.author_id, m.topic_id, m.hidden_at, m.hidden_by, m.deleted_at,
                       (m.body = '' and cardinality(m.media_ids) = 0) as purged, t.name as topic, t.slug
                from community.room_messages m join community.topics t on t.id = m.topic_id where m.id = :id for update of m""",
                new MapSqlParameterSource("id", messageId))
            .stream().findFirst().orElseThrow(() -> new NotFoundException("ROOM_MESSAGE_NOT_FOUND", "Message not found"));
        if (row.get("hidden_at") == null || row.get("deleted_at") != null) {
            throw new pt.vclubroom.shared.error.ConflictException("NOT_REMOVED", "Someone already restored this message.");
        }
        Instant now = clock.instant();
        Instant hiddenAt = ((Timestamp) row.get("hidden_at")).toInstant();
        boolean undo = actor.userId().equals(row.get("hidden_by")) && !now.isAfter(hiddenAt.plus(UNDO));
        String why = undo ? pt.vclubroom.shared.error.AuditReasons.optional(reason) : null;
        if (!undo) {
            if (!actor.admin()) {
                throw new pt.vclubroom.shared.error.ForbiddenException("NOT_AN_ADMIN", "Only Clubroom admins can restore a message.");
            }
            why = pt.vclubroom.shared.error.AuditReasons.require(reason);
            if (Boolean.TRUE.equals(row.get("purged")) || now.isAfter(hiddenAt.plus(RESTORABLE))) {
                throw new pt.vclubroom.shared.error.ConflictException("RESTORE_EXPIRED",
                    "It's been more than 90 days, so this message can't be restored.");
            }
        }
        jdbc.update("""
            update community.room_messages set hidden_at = null, hidden_by = null, hidden_reason = null, hidden_note = null
            where id = :id""", new MapSqlParameterSource("id", messageId));
        if (undo) {
            outbox.write(OutboxWriter.Target.RUST, CONTENT_RESTORED,
                new ContentRestored("ROOM_MESSAGE", Long.toString(messageId), actor.userId(), hiddenAt, now));
        }
        realtime.toTopic(RoomService.topic((UUID) row.get("topic_id")), "message.restored", rooms.broadcastView(messageId));
        UUID authorId = (UUID) row.get("author_id");
        events.publishEvent(new pt.vclubroom.community.events.CommunityContentRestored(authorId, "MESSAGE",
            Long.toString(messageId), (String) row.get("topic"), (String) row.get("slug"), undo, hiddenAt, now));
        var details = new java.util.LinkedHashMap<String, Object>();
        details.put("authorId", authorId.toString());
        if (why != null) {
            details.put("reason", why);
        }
        if (undo) {
            details.put("undo", true);
        }
        audit.record(actor.userId(), "ROOM_MESSAGE_RESTORED", "ROOM_MESSAGE", Long.toString(messageId), (String) row.get("topic"),
            details);
    }

    /** Stripped, a blank one none; too long: 400 in the dialog's words (Rust's notify::removal::TooLong). */
    private static String tidy(String value, int max, String code, String message) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String v = value.strip();
        if (v.codePointCount(0, v.length()) > max) {
            throw new pt.vclubroom.shared.error.InvalidRequestException(code, message);
        }
        return v;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<ContentRef> post(UUID postId) {
        return jdbc.queryForList("select author_id, body, media_ids, root_id, deleted_at, hidden_at from community.posts where id = :id",
                new MapSqlParameterSource("id", postId)).stream().findFirst()
            .map(r -> new ContentRef((UUID) r.get("author_id"), excerpt((String) r.get("body")),
                AppLinks.communityThread(r.get("root_id") == null ? postId : (UUID) r.get("root_id")),
                r.get("deleted_at") != null || r.get("hidden_at") != null, (String) r.get("body"), uuids(r.get("media_ids")), null,
                r.get("hidden_at") != null));                                                   // #365 (F365-1): a moderator hid it
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<ContentRef> roomMessage(long messageId) {
        return jdbc.queryForList("select author_id, body, media_ids, edited_at, deleted_at, hidden_at from community.room_messages where id = :id",
                new MapSqlParameterSource("id", messageId)).stream().findFirst()
            .map(r -> new ContentRef((UUID) r.get("author_id"), excerpt((String) r.get("body")), null,
                r.get("deleted_at") != null || r.get("hidden_at") != null, (String) r.get("body"), uuids(r.get("media_ids")),
                r.get("edited_at") == null ? null : ((java.sql.Timestamp) r.get("edited_at")).toInstant(),
                r.get("hidden_at") != null));                                                   // #365 (F365-1)
    }

    /** A uuid[] column as a list (#1237). */
    private static java.util.List<UUID> uuids(Object array) {
        try {
            return array == null ? java.util.List.of() : java.util.List.of((UUID[]) ((java.sql.Array) array).getArray());
        } catch (java.sql.SQLException e) {
            throw new IllegalStateException(e);
        }
    }

    private void requireModerator(Actor actor) {
        if (!isModerator(actor.userId(), actor.admin())) {
            throw new ForbiddenException("NOT_A_COMMUNITY_MODERATOR", "Only community moderators can remove this.");
        }
    }

    private static String excerpt(String body) {
        if (body == null) {
            return null;
        }
        return body.length() <= 140 ? body : body.substring(0, 139) + "…";
    }
}
