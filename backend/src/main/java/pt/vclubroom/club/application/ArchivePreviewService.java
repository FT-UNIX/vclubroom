package pt.vclubroom.club.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubStatus;
import pt.vclubroom.club.persistence.ClubRepository;
import pt.vclubroom.club.spi.ClubManagementGuard;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;

/**
 * The archive confirm's counts (#1393). One read of the tables of the areas an archival reaches: membership's (Java),
 * the calendar's and the goals' (Rust), which club can't ask through an API, so it counts them itself. A goal is running
 * until its end date's club day is over (Lisbon, from 04:00), as goals decide it.
 */
@Service
public class ArchivePreviewService {

    private final NamedParameterJdbcTemplate jdbc;
    private final ClubRepository clubs;
    private final ClubManagementGuard guard;
    private final UserDirectory users;
    private final Clock clock;

    ArchivePreviewService(NamedParameterJdbcTemplate jdbc, ClubRepository clubs, ClubManagementGuard guard,
                          UserDirectory users, Clock clock) {
        this.jdbc = jdbc;
        this.clubs = clubs;
        this.guard = guard;
        this.users = users;
        this.clock = clock;
    }

    /** For an admin, or one of the club's owners. Only an active club can be archived, so only its preview is asked for. */
    @Transactional(readOnly = true)
    public ArchivePreview preview(Actor actor, UUID clubId) {
        var club = clubs.findById(clubId).orElseThrow(() -> new NotFoundException("CLUB_NOT_FOUND", "This club isn't available."));
        if (!actor.admin() && !guard.isOwner(clubId, actor.userId())) {
            throw new ForbiddenException("NOT_CLUB_OWNER", "Only the club's owners can do this.");
        }
        if (club.status() != ClubStatus.ACTIVE) {
            throw new pt.vclubroom.shared.error.BusinessRuleException("CLUB_NOT_ACTIVE",
                "Club is " + club.status() + ", expected ACTIVE.");
        }
        var p = new MapSqlParameterSource("club", clubId).addValue("me", actor.userId())
            .addValue("now", Timestamp.from(clock.instant()));
        var counts = jdbc.queryForMap("""
            select
              (select count(*) from membership.memberships
                where club_id = :club and status = 'ACTIVE' and user_id <> :me) as members,
              (select count(*) from calendar.events
                where club_id = :club and status = 'SCHEDULED' and starts_at > :now) as events,
              (select count(distinct r.user_id) from calendar.rsvps r join calendar.events e on e.id = r.event_id
                where e.club_id = :club and e.status = 'SCHEDULED' and e.starts_at > :now and r.status = 'GOING') as going,
              (select count(*) from membership.invite_links
                where club_id = :club and revoked_at is null and expires_at > :now
                  and (max_uses is null or uses < max_uses)) as links,
              (select count(*) from membership.join_requests where club_id = :club and status = 'PENDING') as requests,
              (select count(*) from membership.ownership_invitations
                where club_id = :club and status = 'PENDING' and expires_at > :now) as invitations,
              (select count(*) from goals.goals g where g.club_id = :club and g.archived_at is null
                and (not exists (select 1 from goals.items i where i.goal_id = g.id)
                     or exists (select 1 from goals.items i where i.goal_id = g.id and (i.due_on is null
                       or i.due_on >= ((cast(:now as timestamptz) at time zone 'Europe/Lisbon') - interval '4 hours')::date)))
              ) as goals""", p);   // still running: as goals.rs ended(), not every item due with the last one's day over
        List<UUID> owners = jdbc.queryForList("""
            select m.user_id from membership.memberships m
            join membership.membership_roles mr on mr.membership_id = m.id
            join membership.club_roles r on r.id = mr.role_id
            where m.club_id = :club and m.status = 'ACTIVE' and r.system_role = 'OWNER' and m.user_id <> :me""",
            p, UUID.class);
        List<UserSummary> coOwners = users.findByIds(owners).values().stream()
            .sorted(Comparator.comparing(UserSummary::displayName, Comparator.nullsLast(String.CASE_INSENSITIVE_ORDER))).toList();
        return new ArchivePreview(count(counts.get("members")), count(counts.get("events")), count(counts.get("going")),
            count(counts.get("goals")), count(counts.get("requests")), count(counts.get("invitations")), count(counts.get("links")),
            coOwners);
    }

    private static long count(Object value) {
        return value == null ? 0 : ((Number) value).longValue();
    }
}
