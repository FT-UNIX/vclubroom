package pt.vclubroom.conversation.application;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.conversation.events.DirectMessageSent;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.realtime.api.RealtimePublisher;
import pt.vclubroom.shared.error.ConflictException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.social.api.Friends;

/**
 * Direct messages (E27-S01). Someone may message me if we're friends, or if I accept messages from members of my
 * clubs and we share one; never across a block either way. A refusal reads the same whatever the reason, so it never
 * reveals a block. A conversation whose people can no longer message each other stays readable but read-only.
 * Messages are private to the current participants and pushed only to their own queues; someone added to a group sees
 * it from when they joined (E27-S03).
 */
@Service
public class ConversationService {

    static final int MAX_BODY = 4000;
    static final int PAGE = 50;
    static final int MAX_ATTACHMENTS = 10;
    static final int UNREAD_CAP = 100;
    static final String QUEUE = "/queue/conversations";
    static final int MAX_PEOPLE = 20;
    static final int MAX_TITLE = 80;

    private final JdbcTemplate jdbc;
    private final UserDirectory users;
    private final Blocks blocks;
    private final Friends friends;
    private final ClubAuthorization clubs;
    private final RealtimePublisher realtime;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final pt.vclubroom.social.api.Presence presence;
    private final pt.vclubroom.shared.realtime.TypingThrottle typing;
    private final pt.vclubroom.media.api.MediaCatalog media;

    ConversationService(JdbcTemplate jdbc, UserDirectory users, Blocks blocks, Friends friends, ClubAuthorization clubs,
                        RealtimePublisher realtime, ApplicationEventPublisher events, Clock clock,
                        pt.vclubroom.social.api.Presence presence, pt.vclubroom.media.api.MediaCatalog media) {
        this.presence = presence;
        this.media = media;
        this.typing = new pt.vclubroom.shared.realtime.TypingThrottle(clock);
        this.jdbc = jdbc;
        this.users = users;
        this.blocks = blocks;
        this.friends = friends;
        this.clubs = clubs;
        this.realtime = realtime;
        this.events = events;
        this.clock = clock;
    }

    private record Message(long id, UUID conversationId, UUID authorId, String body, Instant createdAt, Instant editedAt,
                           Instant deletedAt, boolean system, Long replyToId, List<UUID> mediaIds, UUID clientNonce) { }

    // --- who may message whom -------------------------------------------------------------------------------------

    /** Whether from may message to: friends, or a shared club when to accepts that; never across a block. */
    @Transactional(readOnly = true)
    public boolean mayMessage(UUID from, UUID to) {
        if (from.equals(to) || blocks.eitherBlocked(from, to)) {
            return false;
        }
        if (friends.areFriends(from, to)) {
            return true;
        }
        if (!settings(to).fromClubMembers()) {
            return false;
        }
        Set<UUID> mine = new HashSet<>(clubs.clubIdsOf(from));
        mine.retainAll(clubs.clubIdsOf(to));
        return !mine.isEmpty();
    }

    /**
     * #1351 (PV-5): why from may not message to (call it only when they may not): FRIENDS_ONLY when to takes messages
     * from friends only, NO_SHARED_CLUB when also from people in their clubs but they share none. Null across a block,
     * which must never show, and for oneself or a friend.
     */
    @Transactional(readOnly = true)
    public String whyNot(UUID from, UUID to) {
        if (from.equals(to) || blocks.eitherBlocked(from, to) || friends.areFriends(from, to)) {
            return null;
        }
        return settings(to).fromClubMembers() ? "NO_SHARED_CLUB" : "FRIENDS_ONLY";
    }

    @Transactional(readOnly = true)
    public MessagingSettings settings(UUID me) {
        return jdbc.query("select from_club_members from conversation.settings where user_id = ?",
                (rs, n) -> new MessagingSettings(rs.getBoolean(1)), me).stream().findFirst()
            .orElse(new MessagingSettings(false));
    }

    @Transactional
    public MessagingSettings changeSettings(UUID me, boolean fromClubMembers) {
        jdbc.update("""
            insert into conversation.settings (user_id, from_club_members) values (?, ?)
            on conflict (user_id) do update set from_club_members = excluded.from_club_members""", me, fromClubMembers);
        return new MessagingSettings(fromClubMembers);
    }

    // --- conversations --------------------------------------------------------------------------------------------

    /**
     * One person: finds or starts my direct conversation with them. Several (E27-S03): starts a group of up to
     * MAX_PEOPLE, everyone in it someone who would accept a message from me, with an optional title.
     */
    @Transactional
    public ConversationView start(UUID me, List<UUID> userIds, String title) {
        Set<UUID> others = userIds == null ? Set.of() : userIds.stream().filter(id -> id != null && !id.equals(me))
            .collect(Collectors.toSet());
        if (others.isEmpty() || others.size() > MAX_PEOPLE - 1) {
            throw new InvalidRequestException("CONVERSATION_PEOPLE_INVALID",
                "Choose between 1 and " + (MAX_PEOPLE - 1) + " people to message.");
        }
        if (others.size() > 1) {
            return startGroup(me, others, title);
        }
        UUID other = others.iterator().next();
        if (users.findById(other).isEmpty() || !mayMessage(me, other)) {
            throw notAllowed();
        }
        String key = directKey(me, other);
        UUID id = jdbc.query("select id from conversation.conversations where direct_key = ?",
            (rs, n) -> rs.getObject(1, UUID.class), key).stream().findFirst().orElse(null);
        if (id == null) {
            UUID fresh = UUID.randomUUID();
            Timestamp now = now();
            jdbc.update("""
                insert into conversation.conversations (id, kind, direct_key, created_by, created_at) values (?, 'DIRECT', ?, ?, ?)
                on conflict (direct_key) do nothing""", fresh, key, me, now);
            id = jdbc.queryForObject("select id from conversation.conversations where direct_key = ?", UUID.class, key);
            for (UUID person : List.of(me, other)) {
                jdbc.update("""
                    insert into conversation.participants (conversation_id, user_id, joined_at) values (?, ?, ?)
                    on conflict do nothing""", id, person, now);
            }
        }
        return view(me, id);
    }

    private ConversationView startGroup(UUID me, Set<UUID> others, String title) {
        for (UUID other : others) {
            if (users.findById(other).isEmpty() || !mayMessage(me, other)) {
                throw notAllowed();
            }
        }
        for (UUID other : others) {
            requireNoBlockWith(other, others);                          // #1203: not just with me, with everyone
        }
        UUID id = UUID.randomUUID();
        Timestamp now = now();
        jdbc.update("insert into conversation.conversations (id, kind, title, created_by, created_at) values (?, 'GROUP', ?, ?, ?)",
            id, cleanedTitle(title), me, now);
        for (UUID person : concat(me, others)) {
            jdbc.update("insert into conversation.participants (conversation_id, user_id, joined_at) values (?, ?, ?)", id, person, now);
        }
        return view(me, id);
    }

    // --- groups (E27-S03) -----------------------------------------------------------------------------------------

    /** Anyone in a group may add someone who would accept a message from them, up to MAX_PEOPLE. */
    @Transactional
    public ConversationView addPerson(UUID me, UUID conversationId, UUID userId) {
        requireGroup(me, conversationId);
        Set<UUID> current = otherParticipants(me, conversationId);
        if (userId == null || userId.equals(me) || current.contains(userId)) {
            return view(me, conversationId);
        }
        if (current.size() + 1 >= MAX_PEOPLE) {
            throw new ConflictException("GROUP_FULL", "A group has at most " + MAX_PEOPLE + " people.");
        }
        if (users.findById(userId).isEmpty() || !mayMessage(me, userId)) {
            throw notAllowed();
        }
        requireNoBlockWith(userId, current);                            // #1203: anyone in the group, either way
        if (hasLeft(conversationId, userId)) {                          // #1203 (PF-2): they left, so they choose
            invite(me, conversationId, userId);
            return view(me, conversationId);
        }
        jdbc.update("""
            insert into conversation.participants (conversation_id, user_id, joined_at) values (?, ?, ?)
            on conflict (conversation_id, user_id) do update set left_at = null, joined_at = excluded.joined_at,
                last_read_message_id = null""", conversationId, userId, now());
        String added = name(userId);                                   // #335: the new-member rule, said where it applies
        systemLine(me, conversationId, name(me) + " added " + added + ". " + added + " can see messages from now on.");
        pushUpdated(concat(me, otherParticipants(me, conversationId)), conversationId);
        return view(me, conversationId);
    }

    /** Leaving is always allowed; removing someone else is for whoever started the group. */
    @Transactional
    public void removePerson(UUID me, UUID conversationId, UUID userId) {
        Map<String, Object> c = requireGroup(me, conversationId);
        boolean leaving = me.equals(userId);
        if (!leaving && !me.equals(c.get("created_by"))) {
            throw new ForbiddenException("NOT_GROUP_CREATOR", "Only whoever started this group can remove people.");
        }
        if (!leaving && !otherParticipants(me, conversationId).contains(userId)) {
            throw new NotFoundException("PARTICIPANT_NOT_FOUND", "They're not in this conversation.");
        }
        Set<UUID> before = concat(me, otherParticipants(me, conversationId));
        systemLine(me, conversationId, leaving ? name(me) + " left" : name(me) + " removed " + name(userId));
        jdbc.update("update conversation.participants set left_at = ? where conversation_id = ? and user_id = ?",
            now(), conversationId, userId);
        if (!leaving) {                                                 // #1203: told, without who did it
            events.publishEvent(new pt.vclubroom.conversation.events.GroupRemoved(conversationId, (String) c.get("title"), userId));
        }
        pushUpdated(before, conversationId);                            // the one who left or was removed hears too
    }

    // --- #1203: blocks inside groups, and invitations back ------------------------------------------------------------

    static final int DECLINES_BEFORE_PAUSE = 2;
    static final java.time.Duration INVITE_PAUSE = java.time.Duration.ofDays(30);

    /** Nobody already in (or joining) the group has a block with person, either way; never says who blocked whom. */
    private void requireNoBlockWith(UUID person, Collection<UUID> group) {
        for (UUID other : group) {
            if (!other.equals(person) && blocks.eitherBlocked(person, other)) {
                throw new ForbiddenException("GROUP_ADD_NOT_ALLOWED", name(person) + " can't be added to this group.");
            }
        }
    }

    private boolean hasLeft(UUID conversationId, UUID userId) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
            select exists (select 1 from conversation.participants where conversation_id = ? and user_id = ? and left_at is not null)""",
            Boolean.class, conversationId, userId));
    }

    private void invite(UUID me, UUID conversationId, UUID userId) {
        Integer declines = jdbc.queryForObject("""
            select count(*) from conversation.group_invites
            where conversation_id = ? and user_id = ? and accepted = false and decided_at > ?""",
            Integer.class, conversationId, userId, Timestamp.from(clock.instant().minus(INVITE_PAUSE)));
        if (declines != null && declines >= DECLINES_BEFORE_PAUSE) {
            throw new ConflictException("GROUP_INVITE_PAUSED", name(userId) + " can't be invited to this group right now.");
        }
        int added = jdbc.update("""
            insert into conversation.group_invites (id, conversation_id, user_id, invited_by, invited_at) values (?, ?, ?, ?, ?)
            on conflict (conversation_id, user_id) where decided_at is null do nothing""",
            UUID.randomUUID(), conversationId, userId, me, now());
        if (added > 0) {
            UUID inviteId = jdbc.queryForObject("""
                select id from conversation.group_invites where conversation_id = ? and user_id = ? and decided_at is null""",
                UUID.class, conversationId, userId);
            events.publishEvent(new pt.vclubroom.conversation.events.GroupInvited(inviteId, conversationId,
                jdbc.queryForObject("select title from conversation.conversations where id = ?", String.class, conversationId), me, userId));
            realtime.toUser(userId, QUEUE, "conversation.invited", Map.of("conversationId", conversationId));
            pushUpdated(concat(me, otherParticipants(me, conversationId)), conversationId);
        }
    }

    /** #1203: the groups I've been asked back into, newest first. */
    @Transactional(readOnly = true)
    public List<GroupInviteView> invites(UUID me) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
            select i.id, i.conversation_id, c.title, i.invited_by, i.invited_at from conversation.group_invites i
            join conversation.conversations c on c.id = i.conversation_id
            where i.user_id = ? and i.decided_at is null order by i.invited_at desc""", me);
        Map<UUID, UserSummary> people = users.findByIds(rows.stream().map(r -> (UUID) r.get("invited_by")).collect(Collectors.toSet()));
        return rows.stream().map(r -> new GroupInviteView((UUID) r.get("id"), (UUID) r.get("conversation_id"), (String) r.get("title"),
            people.get((UUID) r.get("invited_by")), ((Timestamp) r.get("invited_at")).toInstant())).toList();
    }

    /** #1203: Join. The group's rules apply as they are now: room left, nobody in it blocked either way. */
    @Transactional
    public ConversationView acceptInvite(UUID me, UUID inviteId) {
        Map<String, Object> invite = pendingInvite(me, inviteId);
        UUID conversationId = (UUID) invite.get("conversation_id");
        jdbc.queryForList("select id from conversation.conversations where id = ? for update", conversationId);   // #1539
        Set<UUID> current = otherParticipants(me, conversationId);
        if (current.size() >= MAX_PEOPLE) {                             // #1539: with me, the 20th may still join
            throw new ConflictException("GROUP_FULL", "A group has at most " + MAX_PEOPLE + " people.");
        }
        for (UUID other : current) {
            if (blocks.eitherBlocked(me, other)) {
                throw new ForbiddenException("GROUP_JOIN_NOT_ALLOWED", "You can't join this group.");
            }
        }
        decide(inviteId, true);
        jdbc.update("""
            update conversation.participants set left_at = null, joined_at = ?, last_read_message_id = null
            where conversation_id = ? and user_id = ?""", now(), conversationId, me);
        systemLine(me, conversationId, name(me) + " joined and can see messages from now on.");
        pushUpdated(concat(me, otherParticipants(me, conversationId)), conversationId);
        return view(me, conversationId);
    }

    /** #1203: No thanks. Whoever asked isn't told; two within 30 days stop further invitations to this group. */
    @Transactional
    public void declineInvite(UUID me, UUID inviteId) {
        Map<String, Object> invite = pendingInvite(me, inviteId);
        decide(inviteId, false);
        pushUpdated(otherParticipants(me, (UUID) invite.get("conversation_id")), (UUID) invite.get("conversation_id"));
    }

    private Map<String, Object> pendingInvite(UUID me, UUID inviteId) {
        return jdbc.queryForList("""
            select * from conversation.group_invites where id = ? and user_id = ? and decided_at is null for update""", inviteId, me)
            .stream().findFirst()
            .orElseThrow(() -> new NotFoundException("GROUP_INVITE_NOT_FOUND", "This invitation has been answered or withdrawn."));
    }

    private void decide(UUID inviteId, boolean accepted) {
        jdbc.update("update conversation.group_invites set decided_at = ?, accepted = ? where id = ?", now(), accepted, inviteId);
    }

    @Transactional
    public ConversationView rename(UUID me, UUID conversationId, String title) {
        requireGroup(me, conversationId);
        String cleaned = cleanedTitle(title);
        jdbc.update("update conversation.conversations set title = ? where id = ?", cleaned, conversationId);
        systemLine(me, conversationId, cleaned == null ? name(me) + " removed the conversation's name"
            : name(me) + " named the conversation “" + cleaned + "”");
        pushUpdated(concat(me, otherParticipants(me, conversationId)), conversationId);
        return view(me, conversationId);
    }

    static final int MAX_DESCRIPTION = 200;

    /** E38-S04: anyone in a group sets or removes its picture (an image uploaded for it); a line says so. */
    @Transactional
    public ConversationView changePicture(UUID me, UUID conversationId, UUID mediaId) {
        requireGroup(me, conversationId);
        if (mediaId != null) {
            media.attach(List.of(mediaId), me, pt.vclubroom.media.api.MediaPurpose.GROUP_PICTURE);
        }
        jdbc.update("update conversation.conversations set picture_id = ? where id = ?", mediaId, conversationId);
        systemLine(me, conversationId, name(me) + (mediaId == null ? " removed the picture" : " changed the picture"));
        pushUpdated(concat(me, otherParticipants(me, conversationId)), conversationId);
        return view(me, conversationId);
    }

    /** E38-S04: anyone in a group sets or clears its short description; a line says so. */
    @Transactional
    public ConversationView describe(UUID me, UUID conversationId, String description) {
        requireGroup(me, conversationId);
        String text = description == null || description.isBlank() ? null : description.strip();
        if (text != null && text.length() > MAX_DESCRIPTION) {
            throw new InvalidRequestException("CONVERSATION_DESCRIPTION_INVALID", "A description has at most " + MAX_DESCRIPTION + " characters.");
        }
        jdbc.update("update conversation.conversations set description = ? where id = ?", text, conversationId);
        systemLine(me, conversationId, name(me) + (text == null ? " removed the description" : " changed the description"));
        pushUpdated(concat(me, otherParticipants(me, conversationId)), conversationId);
        return view(me, conversationId);
    }

    /**
     * #1539: the group's row is locked first, so adding, removing and joining are decided one after the other: two
     * at once can't both see room for the 20th person, nor work from a list the other just changed.
     */
    private Map<String, Object> requireGroup(UUID me, UUID conversationId) {
        requireParticipant(me, conversationId);
        Map<String, Object> c = jdbc.queryForMap("select * from conversation.conversations where id = ? for update", conversationId);
        if (!"GROUP".equals(c.get("kind"))) {
            throw new InvalidRequestException("NOT_A_GROUP", "This is a conversation between two people.");
        }
        return c;
    }

    /** A line the app writes in a group: pushed like a message, never notified, never edited. */
    private void systemLine(UUID me, UUID conversationId, String text) {
        Timestamp now = now();
        Long id = jdbc.queryForObject("""
            insert into conversation.messages (conversation_id, author_id, body, created_at, system) values (?, ?, ?, ?, true)
            returning id""", Long.class, conversationId, me, text, now);
        jdbc.update("update conversation.conversations set last_message_at = ? where id = ?", now, conversationId);
        pushMessage(me, otherParticipants(me, conversationId), "message.created", id);
    }

    private void pushUpdated(Set<UUID> people, UUID conversationId) {
        Map<String, Object> payload = Map.of("conversationId", conversationId);
        people.forEach(person -> realtime.toUser(person, QUEUE, "conversation.updated", payload));
    }

    private String name(UUID userId) {
        return users.findById(userId).map(u -> u.displayName() != null && !u.displayName().isBlank() ? u.displayName() : u.login())
            .orElse("Someone");
    }

    private static Set<UUID> concat(UUID me, Set<UUID> others) {
        Set<UUID> all = new HashSet<>(others);
        all.add(me);
        return all;
    }

    private static String cleanedTitle(String title) {
        if (title == null || title.isBlank()) {
            return null;
        }
        String t = title.strip();
        if (t.length() > MAX_TITLE) {
            throw new InvalidRequestException("CONVERSATION_TITLE_INVALID", "A name has at most " + MAX_TITLE + " characters.");
        }
        return t;
    }

    /** My conversations, the most recently active first (ones without messages yet: by when they started). */
    @Transactional(readOnly = true)
    public List<ConversationView> mine(UUID me) {
        List<UUID> ids = jdbc.query("""
            select c.id from conversation.conversations c
            join conversation.participants p on p.conversation_id = c.id and p.user_id = ? and p.left_at is null
            order by coalesce(c.last_message_at, c.created_at) desc limit 200""", (rs, n) -> rs.getObject(1, UUID.class), me);
        return ids.stream().map(id -> view(me, id)).toList();
    }

    @Transactional(readOnly = true)
    public ConversationView one(UUID me, UUID conversationId) {
        requireParticipant(me, conversationId);
        return view(me, conversationId);
    }

    // --- messages -------------------------------------------------------------------------------------------------

    /** A page of messages, oldest first, before the given message id (null: the latest page). */
    @Transactional(readOnly = true)
    public List<DirectMessageView> messages(UUID me, UUID conversationId, Long before) {
        requireParticipant(me, conversationId);
        List<Message> page = jdbc.query("""
            select * from conversation.messages where conversation_id = ? and (?::bigint is null or id < ?::bigint)
              and created_at >= (select joined_at from conversation.participants where conversation_id = ? and user_id = ?)
            order by id desc limit ?""", ConversationService::message, conversationId, before, before, conversationId, me, PAGE);
        List<Message> ascending = new ArrayList<>(page);
        java.util.Collections.reverse(ascending);
        return views(ascending, me);
    }

    @Transactional
    public DirectMessageView send(UUID me, UUID conversationId, String body) {
        return send(me, conversationId, body, null, List.of(), null);
    }

    @Transactional
    public DirectMessageView send(UUID me, UUID conversationId, String body, Long replyToId, List<UUID> mediaIds) {
        return send(me, conversationId, body, replyToId, mediaIds, null);
    }

    /**
     * E38-S01: replyToId, a message of this conversation that mine answers (null: none). E38-S02: up to 10 attachments
     * uploaded for chat; a message needs text or an attachment. E58: clientNonce, made by the app before sending and the
     * same on every retry (null: none, as from older clients); a retry answers the message it already created.
     */
    @Transactional
    public DirectMessageView send(UUID me, UUID conversationId, String body, Long replyToId, List<UUID> mediaIds, UUID clientNonce) {
        requireParticipant(me, conversationId);
        Optional<Message> existing = byNonce(conversationId, me, clientNonce);
        if (existing.isPresent()) {
            return views(List.of(existing.get()), me).getFirst();          // a retry: the same message, not a new one
        }
        List<UUID> attached = mediaIds == null ? List.of() : mediaIds.stream().distinct().toList();
        if (attached.size() > MAX_ATTACHMENTS) {
            throw new InvalidRequestException("TOO_MANY_ATTACHMENTS", "Up to " + MAX_ATTACHMENTS + " attachments per message.");
        }
        String text = attached.isEmpty() || (body != null && !body.isBlank()) ? cleaned(body) : "";
        requireMentionsOfParticipants(me, conversationId, text);
        if (replyToId != null && byId(replyToId).filter(m -> m.conversationId().equals(conversationId) && !m.system() && readersOf(m).contains(me)).isEmpty()) {
            throw new InvalidRequestException("REPLY_NOT_FOUND", "The message you're replying to isn't in this conversation.");
        }
        Set<UUID> others = otherParticipants(me, conversationId);
        if (!canWrite(me, conversationId, others)) {
            throw notAllowed();
        }
        media.attach(attached, me, pt.vclubroom.media.api.MediaPurpose.CHAT_ATTACHMENT);       // BR-19, as in club chat
        Timestamp now = now();
        String files = attached.stream().map(UUID::toString).collect(Collectors.joining(",", "{", "}"));   // uuid[] literal
        Long id = jdbc.query("""
            insert into conversation.messages (conversation_id, author_id, body, created_at, reply_to_id, media_ids, client_nonce)
            values (?, ?, ?, ?, ?, cast(? as uuid[]), ?)
            on conflict (conversation_id, author_id, client_nonce) where client_nonce is not null do nothing returning id""",
            (rs, n) -> rs.getLong(1), conversationId, me, text, now, replyToId, files, clientNonce).stream().findFirst().orElse(null);
        if (id == null) {                                                   // the same retry, at the same moment
            return views(List.of(byNonce(conversationId, me, clientNonce).orElseThrow()), me).getFirst();
        }
        jdbc.update("update conversation.conversations set last_message_at = ? where id = ?", now, conversationId);
        jdbc.update("""
            update conversation.participants set last_read_message_id = ?, last_read_at = ? where conversation_id = ? and user_id = ?""",
            id, now, conversationId, me);                                 // what I write, I've read
        DirectMessageView view = pushMessage(me, others, "message.created", id);
        Map<String, Object> c = jdbc.queryForMap("select kind, title from conversation.conversations where id = ?", conversationId);
        boolean group = "GROUP".equals(c.get("kind"));
        Set<UUID> mentioned = group ? Mentions.in(text).stream().filter(others::contains).collect(Collectors.toSet()) : Set.of();
        events.publishEvent(new DirectMessageSent(id, conversationId, me, others, group, (String) c.get("title"), mentioned));
        return view;
    }

    @Transactional
    public DirectMessageView edit(UUID me, long messageId, String body) {
        Message message = ownMessage(me, messageId);
        Set<UUID> others = otherParticipants(me, message.conversationId());
        if (!canWrite(me, message.conversationId(), others)) {
            throw notAllowed();
        }
        String text = cleaned(body);
        requireMentionsOfParticipants(me, message.conversationId(), text);
        jdbc.update("update conversation.messages set body = ?, edited_at = ? where id = ?", text, now(), messageId);
        return pushMessage(me, others, "message.updated", messageId);
    }

    /** Always allowed for my own messages, even when the conversation became read-only. */
    @Transactional
    public void delete(UUID me, long messageId) {
        Message message = ownMessage(me, messageId);
        jdbc.update("update conversation.messages set deleted_at = coalesce(deleted_at, ?) where id = ?", now(), messageId);
        pushMessage(me, otherParticipants(me, message.conversationId()), "message.deleted", messageId);
    }

    /**
     * E38-S01: my reaction with any one emoji on a message of a conversation I'm in (not on the app's own lines). Allowed
     * while I may read it, as in club chat; every participant gets the message again, as they see it.
     */
    @Transactional
    public DirectMessageView react(UUID me, long messageId, String emoji, boolean add) {
        Message message = byId(messageId).orElseThrow(() -> new NotFoundException("MESSAGE_NOT_FOUND", "This message isn't available."));
        requireParticipant(me, message.conversationId());
        if (!readersOf(message).contains(me)) {
            throw new NotFoundException("MESSAGE_NOT_FOUND", "This message isn't available.");           // from before I joined
        }
        if (message.system() || message.deletedAt() != null) {
            throw new InvalidRequestException("CANNOT_REACT", "You can't react to this message.");
        }
        if (emoji == null || !pt.vclubroom.shared.text.Emoji.isSingle(emoji)) {
            throw new InvalidRequestException("REACTION_INVALID", "Pick one emoji.");
        }
        if (add) {
            jdbc.update("""
                insert into conversation.reactions (message_id, user_id, emoji, created_at) values (?, ?, ?, ?)
                on conflict do nothing""", messageId, me, emoji, now());
        } else {
            jdbc.update("delete from conversation.reactions where message_id = ? and user_id = ? and emoji = ?", messageId, me, emoji);
        }
        return pushMessage(me, otherParticipants(me, message.conversationId()), "message.updated", messageId);
    }

    /** Where I stopped reading: the last message I was shown (never moves back, never past the latest). */
    @Transactional
    public void markRead(UUID me, UUID conversationId, Long lastSeenMessageId) {
        requireParticipant(me, conversationId);
        if (lastSeenMessageId == null) {
            return;
        }
        jdbc.update("""
            update conversation.participants set last_read_message_id = greatest(coalesce(last_read_message_id, 0),
                (select max(id) from conversation.messages where conversation_id = ? and id <= ?)), last_read_at = ?
            where conversation_id = ? and user_id = ?""", conversationId, lastSeenMessageId, now(), conversationId, me);
    }

    // --- helpers --------------------------------------------------------------------------------------------------

    private ConversationView view(UUID me, UUID conversationId) {
        Map<String, Object> c = jdbc.queryForMap("select * from conversation.conversations where id = ?", conversationId);
        Set<UUID> others = otherParticipants(me, conversationId);
        Map<UUID, UserSummary> people = users.findByIds(others);
        Long lastRead = jdbc.queryForObject("""
            select last_read_message_id from conversation.participants where conversation_id = ? and user_id = ?""",
            Long.class, conversationId, me);
        String iBlocked = uuidArray(blocks.blockedBy(me));            // #1203: their lines don't count or preview for me
        DirectMessageView last = jdbc.query("""
            select * from conversation.messages where conversation_id = ? and created_at >= (select joined_at from conversation.participants where conversation_id = ? and user_id = ?)
              and (system or author_id <> all(?::uuid[]))
            order by id desc limit 1""", ConversationService::message, conversationId, conversationId, me, iBlocked).stream().findFirst().map(m -> views(List.of(m), me).getFirst()).orElse(null);
        Integer unread = jdbc.queryForObject("""
            select count(*) from (select 1 from conversation.messages where conversation_id = ? and author_id <> ?
                                  and deleted_at is null and not system and id > coalesce(?::bigint, 0)
                                  and author_id <> all(?::uuid[])
                                  and created_at >= (select joined_at from conversation.participants where conversation_id = ? and user_id = ?) limit ?) u""",
            Integer.class, conversationId, me, lastRead, iBlocked, conversationId, me, UNREAD_CAP);
        Timestamp lastAt = (Timestamp) c.get("last_message_at");
        return new ConversationView(conversationId, (String) c.get("kind"), (String) c.get("title"),
            others.stream().map(people::get).filter(java.util.Objects::nonNull).toList(), last,
            unread == null ? 0 : unread, lastRead, canWrite((String) c.get("kind"), me, others), lastAt == null ? null : lastAt.toInstant(),
            (UUID) c.get("created_by"), c.get("picture_id") == null ? null : media.resolve(List.of((UUID) c.get("picture_id"))).get((UUID) c.get("picture_id")),
            (String) c.get("description"), "GROUP".equals(c.get("kind")) && others.stream().anyMatch(o -> blocks.hasBlocked(me, o)),
            invited(conversationId), others.stream().filter(o -> !blocks.eitherBlocked(me, o)).toList());
    }

    private static String uuidArray(Collection<UUID> ids) {
        return ids.stream().map(UUID::toString).collect(Collectors.joining(",", "{", "}"));
    }

    private List<UserSummary> invited(UUID conversationId) {
        List<UUID> ids = jdbc.queryForList("""
            select user_id from conversation.group_invites where conversation_id = ? and decided_at is null order by invited_at""",
            UUID.class, conversationId);
        Map<UUID, UserSummary> people = users.findByIds(ids);
        return ids.stream().map(people::get).filter(java.util.Objects::nonNull).toList();
    }

    /**
     * A direct conversation: while we may still message each other. A group: while I'm in it and someone else is (a
     * blocked person's lines collapse for the blocker instead).
     */
    private boolean canWrite(String kind, UUID me, Set<UUID> others) {
        if (others.isEmpty()) {
            return false;
        }
        return "GROUP".equals(kind) || others.stream().allMatch(other -> mayMessage(me, other));
    }

    private boolean canWrite(UUID me, UUID conversationId, Set<UUID> others) {
        return canWrite(jdbc.queryForObject("select kind from conversation.conversations where id = ?", String.class, conversationId),
            me, others);
    }

    /** E40-S01: who's typing in a conversation; their message, when it arrives, ends it. */
    public record TypingView(UUID conversationId, UserSummary user) { }

    /**
     * E40-S01: I'm typing here. Pushed to the others (never across a block) unless I'm Invisible or turned it off, at
     * most every two seconds.
     */
    @Transactional(readOnly = true)
    public void typing(UUID me, UUID conversationId) {
        requireParticipant(me, conversationId);
        if (!typing.allow(me, conversationId) || !presence.showsTyping(me)) {
            return;
        }
        UserSummary who = users.findById(me).orElse(null);
        if (who == null) {
            return;
        }
        TypingView view = new TypingView(conversationId, who);
        otherParticipants(me, conversationId).stream().filter(other -> !blocks.eitherBlocked(me, other))
            .forEach(other -> realtime.toUser(other, QUEUE, "conversation.typing", view));
    }

    /** E38-S03: only people in the conversation can be mentioned (myself included, harmlessly). */
    private void requireMentionsOfParticipants(UUID me, UUID conversationId, String text) {
        Set<UUID> mentioned = Mentions.in(text);
        if (mentioned.isEmpty()) {
            return;
        }
        Set<UUID> people = otherParticipants(me, conversationId);
        people.add(me);
        if (!people.containsAll(mentioned)) {
            throw new InvalidRequestException("MENTION_NOT_IN_CONVERSATION", "You can only mention people in this conversation.");
        }
    }

    private void requireParticipant(UUID me, UUID conversationId) {
        Boolean in = jdbc.queryForObject("""
            select exists (select 1 from conversation.participants where conversation_id = ? and user_id = ? and left_at is null)""",
            Boolean.class, conversationId, me);
        if (!Boolean.TRUE.equals(in)) {
            throw new NotFoundException("CONVERSATION_NOT_FOUND", "This conversation isn't available.");
        }
    }

    /** Who reads this message: the people in its conversation who were in it when it was written (as messages() pages). */
    private Set<UUID> readersOf(Message message) {
        return new HashSet<>(jdbc.query("""
            select user_id from conversation.participants where conversation_id = ? and left_at is null and joined_at <= ?""",
            (rs, n) -> rs.getObject(1, UUID.class), message.conversationId(), Timestamp.from(message.createdAt())));
    }

    private Set<UUID> otherParticipants(UUID me, UUID conversationId) {
        return new HashSet<>(jdbc.query("""
            select user_id from conversation.participants where conversation_id = ? and user_id <> ? and left_at is null""",
            (rs, n) -> rs.getObject(1, UUID.class), conversationId, me));
    }

    private Message ownMessage(UUID me, long messageId) {
        Message message = byId(messageId).orElseThrow(() -> new NotFoundException("MESSAGE_NOT_FOUND", "This message isn't available."));
        requireParticipant(me, message.conversationId());
        if (!message.authorId().equals(me) || message.deletedAt() != null || message.system()) {
            throw new ForbiddenException("NOT_YOUR_MESSAGE", "You can only change your own messages.");
        }
        return message;
    }

    private Optional<Message> byNonce(UUID conversationId, UUID authorId, UUID clientNonce) {
        if (clientNonce == null) {
            return Optional.empty();
        }
        return jdbc.query("select * from conversation.messages where conversation_id = ? and author_id = ? and client_nonce = ?",
            ConversationService::message, conversationId, authorId, clientNonce).stream().findFirst();
    }

    private Optional<Message> byId(long id) {
        return jdbc.query("select * from conversation.messages where id = ?", ConversationService::message, id).stream().findFirst();
    }

    /** Pushes a message to me (my other tabs and devices) and the others, each as they see it (E38-S01); mine back. */
    private DirectMessageView pushMessage(UUID me, Collection<UUID> others, String type, long messageId) {
        Message message = byId(messageId).orElseThrow();
        DirectMessageView mine = views(List.of(message), me).getFirst();
        realtime.toUser(me, QUEUE, type, mine);
        Set<UUID> readers = readersOf(message);                         // not those who joined after it was written
        others.stream().filter(readers::contains)
            .forEach(other -> realtime.toUser(other, QUEUE, type, views(List.of(message), other).getFirst()));
        return mine;
    }

    private static final int REPLY_PREVIEW = 140;

    private List<DirectMessageView> views(List<Message> messages, UUID viewer) {
        if (messages.isEmpty()) {
            return List.of();
        }
        // #1405: what the viewer may read starts when they joined; a reply's preview too. Not a participant: nothing.
        Instant joinedAt = jdbc.query("select joined_at from conversation.participants where conversation_id = ? and user_id = ?",
            (rs, n) -> rs.getTimestamp(1).toInstant(), messages.getFirst().conversationId(), viewer).stream().findFirst()
            .orElse(Instant.MAX);
        Map<Long, Message> quoted = new HashMap<>();
        List<Long> replyIds = messages.stream().map(Message::replyToId).filter(java.util.Objects::nonNull).distinct().toList();
        if (!replyIds.isEmpty()) {
            jdbc.query("select * from conversation.messages where id = any(?)", ConversationService::message,
                (Object) replyIds.toArray(Long[]::new)).forEach(m -> quoted.put(m.id(), m));
        }
        Map<UUID, pt.vclubroom.media.api.MediaView> files = media.resolve(messages.stream()
            .filter(m -> m.deletedAt() == null).flatMap(m -> m.mediaIds().stream()).toList());
        Set<UUID> authorIds = messages.stream().map(Message::authorId).collect(Collectors.toSet());
        messages.stream().filter(m -> m.deletedAt() == null).forEach(m -> authorIds.addAll(Mentions.in(m.body())));
        quoted.values().stream().filter(q -> !q.createdAt().isBefore(joinedAt)).forEach(q -> authorIds.add(q.authorId()));
        Map<UUID, UserSummary> authors = users.findByIds(authorIds);

        // Reactions: counted without people across a block from the viewer (as elsewhere), and the viewer's own.
        Set<UUID> iBlocked = blocks.blockedBy(viewer);                 // #1203: fromBlocked, for collapsing their lines
        Set<UUID> hidden = new HashSet<>(iBlocked);
        hidden.addAll(blocks.blockersOf(viewer));
        Map<Long, Map<String, Long>> counts = new HashMap<>();
        Map<Long, List<String>> mine = new HashMap<>();
        List<Long> ids = messages.stream().map(Message::id).toList();
        if (!ids.isEmpty()) {
            jdbc.query("select message_id, user_id, emoji from conversation.reactions where message_id = any(?) order by created_at",
                rs -> {
                    long id = rs.getLong(1);
                    UUID who = rs.getObject(2, UUID.class);
                    String emoji = rs.getString(3);
                    if (who.equals(viewer)) {
                        mine.computeIfAbsent(id, k -> new ArrayList<>()).add(emoji);
                    }
                    if (!hidden.contains(who)) {
                        counts.computeIfAbsent(id, k -> new java.util.LinkedHashMap<>()).merge(emoji, 1L, Long::sum);
                    }
                }, (Object) ids.toArray(Long[]::new));
        }
        return messages.stream().map(m -> {
            Message q = m.replyToId() == null ? null : quoted.get(m.replyToId());
            boolean before = q != null && q.createdAt().isBefore(joinedAt);
            DirectMessageView.ReplyPreview reply = q == null ? null : before
                ? new DirectMessageView.ReplyPreview(q.id(), null, null, false, true)      // nothing of it, not even a deletion
                : new DirectMessageView.ReplyPreview(q.id(), authors.get(q.authorId()),
                    q.deletedAt() == null ? preview(Mentions.plain(q.body(), authors)) : null, q.deletedAt() != null, false);
            List<UserSummary> mentions = m.deletedAt() != null ? List.of()
                : Mentions.in(m.body()).stream().map(authors::get).filter(java.util.Objects::nonNull).toList();
            return new DirectMessageView(m.id(), m.conversationId(), authors.get(m.authorId()),
                m.deletedAt() == null ? m.body() : null, m.createdAt(), m.editedAt(), m.deletedAt() != null, m.system(), reply,
                counts.getOrDefault(m.id(), Map.of()), mine.getOrDefault(m.id(), List.of()),
                m.deletedAt() != null ? List.of() : m.mediaIds().stream().map(files::get).filter(java.util.Objects::nonNull).toList(),
                mentions, m.clientNonce(), !m.system() && iBlocked.contains(m.authorId()));
        }).toList();
    }

    private static String preview(String body) {
        return body == null || body.length() <= REPLY_PREVIEW ? body : body.substring(0, REPLY_PREVIEW - 1) + "…";
    }

    private static Message message(ResultSet rs, int n) throws SQLException {
        Timestamp edited = rs.getTimestamp("edited_at");
        Timestamp deleted = rs.getTimestamp("deleted_at");
        return new Message(rs.getLong("id"), rs.getObject("conversation_id", UUID.class), rs.getObject("author_id", UUID.class),
            rs.getString("body"), rs.getTimestamp("created_at").toInstant(), edited == null ? null : edited.toInstant(),
            deleted == null ? null : deleted.toInstant(), rs.getBoolean("system"), (Long) rs.getObject("reply_to_id", Long.class),
            uuids(rs.getArray("media_ids")), rs.getObject("client_nonce", UUID.class));
    }

    private static List<UUID> uuids(java.sql.Array array) throws SQLException {
        if (array == null) {
            return List.of();
        }
        Object[] values = (Object[]) array.getArray();
        return java.util.Arrays.stream(values).map(v -> v instanceof UUID u ? u : UUID.fromString(v.toString())).toList();
    }

    private static String cleaned(String body) {
        String text = body == null ? "" : body.strip();
        if (text.isEmpty() || text.length() > MAX_BODY) {
            throw new InvalidRequestException("MESSAGE_BODY_INVALID", "Write a message of up to " + MAX_BODY + " characters.");
        }
        return text;
    }

    /** The same answer whatever the reason (not friends, their setting, or a block either way). */
    private static ForbiddenException notAllowed() {
        return new ForbiddenException("MESSAGE_NOT_ALLOWED", "You can't message this person.");
    }

    /** Postgres orders uuids bytewise, Java's compareTo by signed longs: compare the strings, which sort like the bytes. */
    private static String directKey(UUID a, UUID b) {
        String x = a.toString();
        String y = b.toString();
        return x.compareTo(y) < 0 ? x + ":" + y : y + ":" + x;
    }

    private Timestamp now() {
        return Timestamp.from(Instant.now(clock));
    }
}
