package pt.vclubroom.social.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.shared.error.ConflictException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.social.api.Friends;
import pt.vclubroom.social.events.FriendRequestAccepted;
import pt.vclubroom.social.events.FriendRequestSent;

/**
 * Friends (E26-S01). Declining is silent: the request leaves the recipient's list and its sender keeps seeing it as
 * waiting. Asking someone who already asked me accepts their request. I can't ask someone I blocked; asking someone
 * who blocked me looks the same as any waiting request but never reaches them (E25-S01: a block stays silent).
 * Friendships are stored once per pair, the smaller id first as Postgres orders uuids (least/greatest in SQL).
 */
@Service
public class FriendService implements Friends {

    /** Outgoing requests waiting at once, declined ones included (their senders can't tell). */
    static final int MAX_WAITING = 50;

    private final JdbcTemplate jdbc;
    private final UserDirectory users;
    private final Blocks blocks;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    FriendService(JdbcTemplate jdbc, UserDirectory users, Blocks blocks, ApplicationEventPublisher events, Clock clock) {
        this.jdbc = jdbc;
        this.users = users;
        this.blocks = blocks;
        this.events = events;
        this.clock = clock;
    }

    /** cancelled: a declined request its sender withdrew. It stays, so a decline isn't undone by asking again. */
    private record Request(UUID id, UUID senderId, UUID recipientId, boolean declined, boolean cancelled) { }

    /** Asks userId to be friends; returns where we stand afterwards (REQUESTED, or FRIENDS when they had asked me). */
    @Transactional
    public FriendshipView send(UUID me, UUID userId) {
        if (me.equals(userId)) {
            throw new InvalidRequestException("CANNOT_FRIEND_YOURSELF", "You can't send a friend request to yourself.");
        }
        if (users.findById(userId).isEmpty()) {
            throw new NotFoundException("USER_NOT_FOUND", "We couldn't find that person.");
        }
        if (blocks.hasBlocked(me, userId)) {                         // my own block: I know about it
            throw new ForbiddenException("FRIEND_REQUEST_NOT_ALLOWED", "You blocked this person. Unblock them to send a friend request.");
        }
        // Their block stays silent (E25-S01): the request is made, but as if they had declined it at once, so it never
        // reaches them and looks to me exactly like any request waiting for an answer.
        boolean blockedByThem = blocks.hasBlocked(userId, me);
        if (areFriends(me, userId)) {
            return FriendshipView.FRIENDS;
        }
        Optional<Request> theirs = request(userId, me).filter(r -> !r.cancelled() && !blockedByThem);
        if (theirs.isPresent()) {
            befriend(theirs.get(), me);
            return FriendshipView.FRIENDS;
        }
        Optional<Request> mine = request(me, userId);
        if (mine.isPresent() && !mine.get().cancelled()) {
            return new FriendshipView("REQUESTED", mine.get().id());
        }
        Integer waiting = jdbc.queryForObject(
            "select count(*) from social.friend_requests where sender_id = ? and cancelled_at is null", Integer.class, me);
        if (waiting != null && waiting >= MAX_WAITING) {
            throw new ConflictException("TOO_MANY_FRIEND_REQUESTS",
                "You have " + MAX_WAITING + " friend requests waiting. Cancel some before sending more.");
        }
        if (mine.isPresent()) {                // they declined it before: waiting again for me, still declined, nobody told
            jdbc.update("update social.friend_requests set cancelled_at = null where id = ?", mine.get().id());
            return new FriendshipView("REQUESTED", mine.get().id());
        }
        UUID id = UUID.randomUUID();
        int inserted = jdbc.update("""
            insert into social.friend_requests (id, sender_id, recipient_id, created_at, declined_at) values (?, ?, ?, ?, ?)
            on conflict (sender_id, recipient_id) do nothing""", id, me, userId, now(), blockedByThem ? now() : null);
        if (inserted == 0) {   // a double click raced us: the first one stands
            return new FriendshipView("REQUESTED", request(me, userId).map(Request::id).orElse(null));
        }
        if (!blockedByThem) {
            events.publishEvent(new FriendRequestSent(id, me, userId));
        }
        return new FriendshipView("REQUESTED", id);
    }

    @Transactional
    public void accept(UUID me, UUID requestId) {
        Request request = byId(requestId).filter(r -> r.recipientId().equals(me) && !r.cancelled())
            .orElseThrow(() -> new NotFoundException("FRIEND_REQUEST_NOT_FOUND", "This friend request doesn't exist any more."));
        if (blocks.eitherBlocked(me, request.senderId())) {
            throw new ForbiddenException("FRIEND_REQUEST_NOT_ALLOWED", "You can't accept this friend request.");
        }
        befriend(request, me);
    }

    /** Silent: the sender isn't told and keeps seeing the request as waiting. */
    @Transactional
    public void decline(UUID me, UUID requestId) {
        int updated = jdbc.update("update social.friend_requests set declined_at = coalesce(declined_at, ?) where id = ? and recipient_id = ?",
            now(), requestId, me);
        if (updated == 0) {
            throw new NotFoundException("FRIEND_REQUEST_NOT_FOUND", "This friend request doesn't exist any more.");
        }
    }

    @Transactional
    public void cancel(UUID me, UUID requestId) {
        // A declined one is only hidden from its sender: deleting it would let them ask (and reach the person) again.
        int kept = jdbc.update("""
            update social.friend_requests set cancelled_at = ? where id = ? and sender_id = ? and declined_at is not null
            and cancelled_at is null""", now(), requestId, me);
        if (kept == 0 && jdbc.update("delete from social.friend_requests where id = ? and sender_id = ? and declined_at is null",
                requestId, me) == 0) {
            throw new NotFoundException("FRIEND_REQUEST_NOT_FOUND", "This friend request doesn't exist any more.");
        }
    }

    /** Idempotent and silent. */
    @Transactional
    public void unfriend(UUID me, UUID userId) {
        jdbc.update("delete from social.friendships where user_a = least(?::uuid, ?::uuid) and user_b = greatest(?::uuid, ?::uuid)",
            me, userId, me, userId);
    }

    /** Ends everything between two people, both ways (UserBlocked). */
    @Transactional
    public void separate(UUID a, UUID b) {
        unfriend(a, b);
        jdbc.update("delete from social.friend_requests where (sender_id = ? and recipient_id = ?) or (sender_id = ? and recipient_id = ?)",
            a, b, b, a);
    }

    @Transactional(readOnly = true)
    public FriendRequestsView requests(UUID me) {
        List<Map<String, Object>> received = jdbc.queryForList("""
            select id, sender_id as person, created_at from social.friend_requests
            where recipient_id = ? and declined_at is null order by created_at desc""", me);
        List<Map<String, Object>> sent = jdbc.queryForList("""
            select id, recipient_id as person, created_at from social.friend_requests
            where sender_id = ? and cancelled_at is null order by created_at desc""", me);
        Map<UUID, UserSummary> people = users.findByIds(java.util.stream.Stream.concat(received.stream(), sent.stream())
            .map(r -> (UUID) r.get("person")).toList());
        return new FriendRequestsView(requestViews(received, people), requestViews(sent, people));
    }

    @Transactional(readOnly = true)
    public List<FriendView> friends(UUID me) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
            select case when user_a = ? then user_b else user_a end as person, since from social.friendships
            where user_a = ? or user_b = ? order by since desc""", me, me, me);
        Map<UUID, UserSummary> people = users.findByIds(rows.stream().map(r -> (UUID) r.get("person")).toList());
        return rows.stream()
            .filter(r -> people.containsKey((UUID) r.get("person")))
            .map(r -> new FriendView(people.get((UUID) r.get("person")), ((Timestamp) r.get("since")).toInstant()))
            .toList();
    }

    @Transactional(readOnly = true)
    public FriendshipView friendship(UUID me, UUID userId) {
        if (areFriends(me, userId)) {
            return FriendshipView.FRIENDS;
        }
        Optional<Request> mine = request(me, userId).filter(r -> !r.cancelled());
        if (mine.isPresent()) {
            return new FriendshipView("REQUESTED", mine.get().id());
        }
        return request(userId, me).filter(r -> !r.declined())
            .map(r -> new FriendshipView("RECEIVED", r.id()))
            .orElse(FriendshipView.NONE);
    }

    @Override
    @Transactional(readOnly = true)
    public boolean areFriends(UUID a, UUID b) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
            select exists (select 1 from social.friendships
                           where user_a = least(?::uuid, ?::uuid) and user_b = greatest(?::uuid, ?::uuid))""",
            Boolean.class, a, b, a, b));
    }

    private void befriend(Request request, UUID acceptedBy) {
        UUID a = request.senderId();
        UUID b = request.recipientId();
        jdbc.update("""
            insert into social.friendships (user_a, user_b, since) values (least(?::uuid, ?::uuid), greatest(?::uuid, ?::uuid), ?)
            on conflict do nothing""", a, b, a, b, now());
        jdbc.update("delete from social.friend_requests where (sender_id = ? and recipient_id = ?) or (sender_id = ? and recipient_id = ?)",
            a, b, b, a);
        events.publishEvent(new FriendRequestAccepted(request.id(), request.senderId(), acceptedBy));
    }

    private Optional<Request> request(UUID sender, UUID recipient) {
        return jdbc.query("select id, sender_id, recipient_id, declined_at, cancelled_at from social.friend_requests where sender_id = ? and recipient_id = ?",
            (rs, n) -> new Request(rs.getObject("id", UUID.class), rs.getObject("sender_id", UUID.class),
                rs.getObject("recipient_id", UUID.class), rs.getTimestamp("declined_at") != null,
                rs.getTimestamp("cancelled_at") != null), sender, recipient)
            .stream().findFirst();
    }

    private Optional<Request> byId(UUID id) {
        return jdbc.query("select id, sender_id, recipient_id, declined_at, cancelled_at from social.friend_requests where id = ?",
            (rs, n) -> new Request(rs.getObject("id", UUID.class), rs.getObject("sender_id", UUID.class),
                rs.getObject("recipient_id", UUID.class), rs.getTimestamp("declined_at") != null,
                rs.getTimestamp("cancelled_at") != null), id)
            .stream().findFirst();
    }

    private static List<FriendRequestView> requestViews(List<Map<String, Object>> rows, Map<UUID, UserSummary> people) {
        return rows.stream()
            .filter(r -> people.containsKey((UUID) r.get("person")))
            .map(r -> new FriendRequestView((UUID) r.get("id"), people.get((UUID) r.get("person")),
                ((Timestamp) r.get("created_at")).toInstant()))
            .toList();
    }

    private Timestamp now() {
        return Timestamp.from(Instant.now(clock));
    }
}
