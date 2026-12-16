package pt.vclubroom.identity.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.identity.events.UserBlocked;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * Blocking (E25-S01): one-way and silent, the blocked person isn't told. The app collapses their content for the
 * blocker from the blocker's own list; modules that let people reach each other ask Blocks.
 */
@Service
public class BlockService implements Blocks {

    private final JdbcTemplate jdbc;
    private final UserRepository users;
    private final UserDirectoryService directory;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    BlockService(JdbcTemplate jdbc, UserRepository users, UserDirectoryService directory, ApplicationEventPublisher events,
                 Clock clock) {
        this.jdbc = jdbc;
        this.users = users;
        this.directory = directory;
        this.events = events;
        this.clock = clock;
    }

    /** Idempotent: blocking twice changes nothing. */
    @Transactional
    public void block(UUID me, UUID userId) {
        if (me.equals(userId)) {
            throw new InvalidRequestException("CANNOT_BLOCK_YOURSELF", "You can't block yourself.");
        }
        if (!users.existsById(userId)) {
            throw new NotFoundException("USER_NOT_FOUND", "We couldn't find that person.");
        }
        int inserted = jdbc.update("insert into identity.blocks (blocker_id, blocked_id, created_at) values (?, ?, ?) on conflict do nothing",
            me, userId, Timestamp.from(clock.instant()));
        if (inserted > 0) {
            events.publishEvent(new UserBlocked(me, userId));   // friendships and friend requests end (E26)
        }
    }

    @Transactional
    public void unblock(UUID me, UUID userId) {
        jdbc.update("delete from identity.blocks where blocker_id = ? and blocked_id = ?", me, userId);
    }

    /** The people I blocked, newest first. */
    @Transactional(readOnly = true)
    public List<BlockedPerson> list(UUID me) {
        List<Map<String, Object>> rows = jdbc.queryForList(
            "select blocked_id, created_at from identity.blocks where blocker_id = ? order by created_at desc", me);
        Map<UUID, UserSummary> people = directory.findByIds(rows.stream().map(r -> (UUID) r.get("blocked_id")).toList());
        return rows.stream()
            .filter(r -> people.containsKey((UUID) r.get("blocked_id")))
            .map(r -> new BlockedPerson(people.get((UUID) r.get("blocked_id")), ((Timestamp) r.get("created_at")).toInstant()))
            .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public boolean hasBlocked(UUID by, UUID who) {
        return Boolean.TRUE.equals(jdbc.queryForObject(
            "select exists (select 1 from identity.blocks where blocker_id = ? and blocked_id = ?)", Boolean.class, by, who));
    }

    @Override
    @Transactional(readOnly = true)
    public java.util.Set<UUID> blockedBy(UUID by) {
        return java.util.Set.copyOf(jdbc.queryForList("select blocked_id from identity.blocks where blocker_id = ?", UUID.class, by));
    }

    @Override
    @Transactional(readOnly = true)
    public java.util.Set<UUID> blockersOf(UUID who) {
        return java.util.Set.copyOf(jdbc.queryForList("select blocker_id from identity.blocks where blocked_id = ?", UUID.class, who));
    }

    @Override
    @Transactional(readOnly = true)
    public boolean eitherBlocked(UUID a, UUID b) {
        return hasBlocked(a, b) || hasBlocked(b, a);
    }
}
