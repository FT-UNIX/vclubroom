package pt.vclubroom.social.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.calendar.events.EventScheduled;
import pt.vclubroom.club.events.ClubApproved;
import pt.vclubroom.forum.events.PostPublished;
import pt.vclubroom.membership.events.MemberJoined;

/**
 * The activity log behind the feed (E30-S01): a row per join, post, event and new club, from the events the other
 * modules publish. Who sees a row is decided when the feed is read. A redelivered event records nothing new.
 */
@Component
public class ActivityRecorder {

    static final Duration KEPT = Duration.ofDays(90);

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final pt.vclubroom.club.api.ClubCatalog clubs;
    private final ActivitySharingService sharing;

    ActivityRecorder(JdbcTemplate jdbc, Clock clock, pt.vclubroom.club.api.ClubCatalog clubs, ActivitySharingService sharing) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.clubs = clubs;
        this.sharing = sharing;
    }

    /**
     * Founding a club is its NEW_CLUB activity, not a join. U-20: a join to a club that isn't open is private (friends
     * don't see it) unless the person shares those joins; decided now, so the setting never reveals earlier joins. It's
     * also kept as a closed join, so turning the setting off later hides it again (#1351, PV-3).
     */
    @ApplicationModuleListener
    void on(MemberJoined e) {
        if (!"FOUNDED".equals(e.via())) {
            boolean open = clubs.findByIds(java.util.Set.of(e.clubId())).values().stream()
                .anyMatch(c -> c.joinPolicy() == pt.vclubroom.club.api.JoinPolicy.OPEN);
            boolean hidden = !open && !sharing.sharesClosedClubJoins(e.userId());
            record("JOINED_CLUB", e.userId(), e.clubId(), null, e.membershipId(), null, null, e.occurredAt(), hidden, !open);
        }
    }

    @ApplicationModuleListener
    void on(PostPublished e) {
        record("POSTED", e.authorId(), e.clubId(), e.spaceId(), e.postId(), e.title(), e.excerpt(), e.occurredAt());
    }

    @ApplicationModuleListener
    void on(EventScheduled e) {
        record("SCHEDULED_EVENT", e.createdBy(), e.clubId(), e.spaceId(), e.eventId(), e.title(), null, e.occurredAt());
    }

    @ApplicationModuleListener
    void on(ClubApproved e) {
        record("NEW_CLUB", e.founderId(), e.clubId(), null, e.clubId(), e.name(), null, e.occurredAt());
    }

    /**
     * Daily: the feed only goes back so far. #1246 (R9V-4): rows whose post was deleted or removed, whose event was
     * cancelled or whose join ended go too, so their old title and excerpt aren't kept (the feed already hides them).
     * Harmless on every backend instance.
     */
    @Scheduled(cron = "${app.social.activity-prune-cron:0 17 4 * * *}")
    @Transactional
    public void prune() {
        jdbc.update("delete from social.activities where at < ?", Timestamp.from(clock.instant().minus(KEPT)));
        jdbc.update("""
            delete from social.activities a where
                 (a.kind = 'POSTED' and not exists (select 1 from forum.posts p where p.id = a.target_id and p.status = 'PUBLISHED'))
              or (a.kind = 'SCHEDULED_EVENT'
                  and not exists (select 1 from calendar.events e where e.id = a.target_id and e.status = 'SCHEDULED'))
              or (a.kind = 'JOINED_CLUB'
                  and not exists (select 1 from membership.memberships m where m.id = a.target_id and m.status = 'ACTIVE'))""");
    }

    private void record(String kind, UUID actorId, UUID clubId, UUID spaceId, UUID targetId, String title, String excerpt, Instant at) {
        record(kind, actorId, clubId, spaceId, targetId, title, excerpt, at, false, false);
    }

    private void record(String kind, UUID actorId, UUID clubId, UUID spaceId, UUID targetId, String title, String excerpt,
                        Instant at, boolean privateJoin, boolean closedJoin) {
        if (actorId == null || clubId == null || targetId == null) {
            return;
        }
        jdbc.update("""
            insert into social.activities (id, kind, actor_id, club_id, space_id, target_id, title, excerpt, at, private_join,
                                           closed_join)
            values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (kind, target_id) do nothing""",
            UUID.randomUUID(), kind, actorId, clubId, spaceId, targetId, clip(title, 200), clip(excerpt, 300),
            Timestamp.from(at == null ? clock.instant() : at), privateJoin, closedJoin);
    }

    private static String clip(String text, int max) {
        return text == null || text.length() <= max ? text : text.substring(0, max - 1) + "…";
    }
}
