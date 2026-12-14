package pt.vclubroom.ops.application;

import java.time.Clock;
import java.time.Duration;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * #1251 (AR-2): the counts behind Needs you, read straight from each area's tables, as Health reads the event
 * publications: a count needs no area's rules, and ops depends on none of them for it.
 */
@Service
public class NeedsYouService {

    /** U-182 A: "We usually answer within 2 days"; a request waiting longer than this needs an admin. */
    static final Duration WAITING = Duration.ofDays(1);

    private final JdbcTemplate jdbc;
    private final Clock clock;

    NeedsYouService(JdbcTemplate jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public NeedsYou of(UUID viewer) {
        long reports = count("""
            select count(distinct (target_type, target_id)) from report.reports
            where status = 'OPEN' and target_type not in ('COMMUNITY_POST', 'ROOM_MESSAGE')
              and target_author_id is distinct from ?""", viewer);         // MO-9: never your own; Community has moderators
        long approvals = count("select count(*) from club.clubs where status = 'PENDING_APPROVAL'");
        long revivals = count("select count(*) from club.revival_requests where status = 'PENDING'");
        long noOwner = count("""
            select count(*) from club.clubs c where c.status = 'ACTIVE' and not exists (
                select 1 from membership.club_roles r
                join membership.membership_roles mr on mr.role_id = r.id
                join membership.memberships m on m.id = mr.membership_id and m.status = 'ACTIVE'
                where r.club_id = c.id and r.system_role = 'OWNER'
                  and m.user_id not in (select user_id from membership.disabled_accounts))""");   // as ClubOwnerDirectory
        long lockedOut = count("""
            select count(*) from support.tickets where type = 'CANT_LOG_IN' and cant_log_in_reason = 'LOST_42'
              and status not in ('RESOLVED', 'DECLINED', 'DUPLICATE')""");
        long helpWaiting = count("""
            select count(*) from support.tickets where status in ('RECEIVED', 'OPEN') and updated_at < ?
              and not (type = 'CANT_LOG_IN' and cant_log_in_reason is not distinct from 'LOST_42')""",
            java.sql.Timestamp.from(clock.instant().minus(WAITING)));          // a locked-out request counts once
        return new NeedsYou(reports, 0 /* MO-11 reviews, #1216 */, approvals, revivals, noOwner,
            0 /* "Offer to run", U-245/U-246 */, lockedOut, helpWaiting, 0 /* AW-9's deletion marker */);
    }

    private long count(String sql, Object... args) {
        Long n = jdbc.queryForObject(sql, Long.class, args);
        return n == null ? 0 : n;
    }
}
