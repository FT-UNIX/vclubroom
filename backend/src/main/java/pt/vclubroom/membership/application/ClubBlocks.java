package pt.vclubroom.membership.application;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** #1142: who is blocked from which club (membership.club_blocks). */
@Component
public class ClubBlocks {

    record Block(UUID userId, UUID blockedBy, Instant blockedAt, String reason) { }

    private final JdbcTemplate jdbc;

    ClubBlocks(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    boolean isBlocked(UUID clubId, UUID userId) {
        return Boolean.TRUE.equals(jdbc.queryForObject(
            "select exists (select 1 from membership.club_blocks where club_id = ? and user_id = ?)", Boolean.class, clubId, userId));
    }

    /** Blocks (again: the latest reason and moderator win). */
    void block(UUID clubId, UUID userId, UUID by, Instant at, String reason, String note) {
        jdbc.update("""
            insert into membership.club_blocks (club_id, user_id, blocked_by, blocked_at, reason, note) values (?, ?, ?, ?, ?, ?)
            on conflict (club_id, user_id) do update set blocked_by = excluded.blocked_by, blocked_at = excluded.blocked_at,
                reason = excluded.reason, note = excluded.note""",
            clubId, userId, by, Timestamp.from(at), reason, note);
    }

    /** Who among these people is blocked from the club. */
    java.util.Set<UUID> among(UUID clubId, java.util.Collection<UUID> userIds) {
        if (userIds.isEmpty()) {
            return java.util.Set.of();
        }
        return new java.util.HashSet<>(jdbc.queryForList("select user_id from membership.club_blocks where club_id = ? and user_id = any(?)",
            UUID.class, clubId, userIds.toArray(UUID[]::new)));
    }

    /** The block, if there is one. */
    java.util.Optional<Block> find(UUID clubId, UUID userId) {
        return jdbc.query("select user_id, blocked_by, blocked_at, reason from membership.club_blocks where club_id = ? and user_id = ?",
            (rs, n) -> new Block(rs.getObject("user_id", UUID.class), rs.getObject("blocked_by", UUID.class),
                rs.getTimestamp("blocked_at").toInstant(), rs.getString("reason")), clubId, userId).stream().findFirst();
    }

    /** Whether there was a block to lift. */
    boolean unblock(UUID clubId, UUID userId) {
        return jdbc.update("delete from membership.club_blocks where club_id = ? and user_id = ?", clubId, userId) > 0;
    }

    /** The club's blocks, newest first. */
    List<Block> of(UUID clubId) {
        return jdbc.query("""
            select user_id, blocked_by, blocked_at, reason from membership.club_blocks where club_id = ?
            order by blocked_at desc, user_id""",
            (rs, n) -> new Block(rs.getObject("user_id", UUID.class), rs.getObject("blocked_by", UUID.class),
                rs.getTimestamp("blocked_at").toInstant(), rs.getString("reason")), clubId);
    }
}
