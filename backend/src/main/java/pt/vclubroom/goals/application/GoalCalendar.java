package pt.vclubroom.goals.application;

import java.sql.Date;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.goals.events.GoalItemDueSoon;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.security.Actor;

/**
 * Goals across time (E36-S02): deadlines for the calendars, my Today strip, and the reminder on the morning an item is
 * due (09:00 Lisbon, NT-T6), to joiners who haven't finished it, once per item.
 */
@Service
public class GoalCalendar {

    public record Deadline(UUID goalId, UUID itemId, String goalTitle, String itemTitle, LocalDate dueOn, UUID clubId,
                           String clubSlug, String clubName) { }

    /** One row of the Today strip: a challenge to check in to, or my next item due soon. */
    public record TodayEntry(UUID goalId, String goalTitle, UUID clubId, String clubSlug, String clubName, String kind,
                             boolean checkedIn, int currentStreak, UUID itemId, String itemTitle, LocalDate dueOn) { }

    private final NamedParameterJdbcTemplate jdbc;
    private final ClubAuthorization members;
    private final ClubCatalog clubs;
    private final ApplicationEventPublisher events;
    private final java.time.Clock clock;

    GoalCalendar(NamedParameterJdbcTemplate jdbc, ClubAuthorization members, ClubCatalog clubs, ApplicationEventPublisher events,
                 java.time.Clock clock) {
        this.jdbc = jdbc;
        this.members = members;
        this.clubs = clubs;
        this.events = events;
        this.clock = clock;
    }

    /** Every dated item of a club's current goals, for its members' club calendar. */
    @Transactional(readOnly = true)
    public List<Deadline> ofClub(Actor actor, UUID clubId, LocalDate from, LocalDate to) {
        if (!actor.admin() && !members.isActiveMember(clubId, actor.userId())) {
            throw new ForbiddenException("GOALS_MEMBERS_ONLY", "Only the club's members see its goals.");
        }
        return deadlines("g.club_id = :club", new MapSqlParameterSource("club", clubId), from, to);
    }

    /** Dated items of the goals I joined, across my clubs, for my personal calendar. */
    @Transactional(readOnly = true)
    public List<Deadline> mine(UUID me, LocalDate from, LocalDate to) {
        Set<UUID> myClubs = members.clubIdsOf(me);                      // only clubs I'm still in, even before cleanup
        if (myClubs.isEmpty()) {
            return List.of();
        }
        return deadlines("g.club_id in (:clubs) and exists (select 1 from goals.joins j where j.goal_id = g.id and j.user_id = :me)",
            new MapSqlParameterSource("me", me).addValue("clubs", myClubs), from, to);
    }

    private List<Deadline> deadlines(String where, MapSqlParameterSource params, LocalDate from, LocalDate to) {
        var rows = jdbc.queryForList("select g.id as goal_id, g.title as goal_title, g.club_id, i.id as item_id, i.title, i.due_on "
            + "from goals.items i join goals.goals g on g.id = i.goal_id where g.archived_at is null and i.due_on between :from and :to and "
            + where + " order by i.due_on, i.position", params.addValue("from", Date.valueOf(from)).addValue("to", Date.valueOf(to)));
        Map<UUID, ClubSnapshot> clubById = clubs.findByIds(rows.stream().map(r -> (UUID) r.get("club_id")).collect(Collectors.toSet()));
        return rows.stream().filter(r -> clubById.containsKey((UUID) r.get("club_id"))).map(r -> {
            ClubSnapshot c = clubById.get((UUID) r.get("club_id"));
            return new Deadline((UUID) r.get("goal_id"), (UUID) r.get("item_id"), (String) r.get("goal_title"), (String) r.get("title"),
                ((Date) r.get("due_on")).toLocalDate(), c.id(), c.slug(), c.name());
        }).toList();
    }

    /** My Today strip: challenges first (not checked in yet before done), then items due within two weeks. */
    @Transactional(readOnly = true)
    public List<TodayEntry> today(UUID me) {
        LocalDate clubDay = ClubDay.today(clock);
        var joined = jdbc.queryForList("""
            select g.id, g.title, g.club_id, g.kind, g.cadence from goals.goals g join goals.joins j on j.goal_id = g.id
            where j.user_id = :me and g.archived_at is null""", new MapSqlParameterSource("me", me));
        Set<UUID> myClubs = members.clubIdsOf(me);                      // only clubs I'm still in, even before cleanup
        joined = joined.stream().filter(r -> myClubs.contains((UUID) r.get("club_id"))).toList();
        Map<UUID, ClubSnapshot> clubById = clubs.findByIds(joined.stream().map(r -> (UUID) r.get("club_id")).collect(Collectors.toSet()));
        List<TodayEntry> entries = new java.util.ArrayList<>();
        for (var g : joined) {
            ClubSnapshot club = clubById.get((UUID) g.get("club_id"));
            if (club == null || !club.isActive()) {
                continue;
            }
            UUID goalId = (UUID) g.get("id");
            if ("CHALLENGE".equals(g.get("kind"))) {
                String cadence = (String) g.get("cadence");
                Set<LocalDate> mine = Set.copyOf(jdbc.queryForList("select period from goals.checkins where goal_id = :g and user_id = :me",
                    new MapSqlParameterSource("g", goalId).addValue("me", me), Date.class).stream().map(Date::toLocalDate).toList());
                Streaks.Summary s = Streaks.summarize(mine, clubDay, cadence, 1);
                entries.add(new TodayEntry(goalId, (String) g.get("title"), club.id(), club.slug(), club.name(), "CHALLENGE",
                    mine.contains(Streaks.periodOf(clubDay, cadence)), s.current(), null, null, null));
            } else {
                jdbc.queryForList("""
                    select i.id, i.title, i.due_on from goals.items i where i.goal_id = :g and i.due_on between :today and :until
                      and not exists (select 1 from goals.progress p where p.item_id = i.id and p.user_id = :me) and i.done_at is null
                    order by i.due_on, i.position limit 1""",
                    new MapSqlParameterSource("g", goalId).addValue("me", me).addValue("today", Date.valueOf(clubDay))
                        .addValue("until", Date.valueOf(clubDay.plusDays(14)))).forEach(i -> entries.add(new TodayEntry(goalId, (String) g.get("title"),
                    club.id(), club.slug(), club.name(), (String) g.get("kind"), false, 0, (UUID) i.get("id"), (String) i.get("title"),
                    ((Date) i.get("due_on")).toLocalDate())));
            }
        }
        entries.sort(java.util.Comparator.comparing((TodayEntry e) -> e.itemId() != null)
            .thenComparing(TodayEntry::checkedIn)
            .thenComparing(e -> e.dueOn() == null ? LocalDate.MAX : e.dueOn()));
        return entries;
    }

    /**
     * 09:00 Lisbon (the design lead, NT-T6: the whole day to check in, clear of GO-4's 20:00 reminder): for personal
     * goals, items due today (a club day; NT-T6, as the Rust worker) go to the joiners who
     * haven't finished them. The notification's dedup key makes it once per item and person, even if the job runs twice.
     */
    @Scheduled(cron = "${app.goals.reminder-cron:0 0 9 * * *}", zone = "Europe/Lisbon")
    @Transactional
    public void remindDueToday() {
        remind(ClubDay.today(clock));
    }

    @Transactional
    public void remind(LocalDate due) {
        var items = jdbc.queryForList("""
            select i.id, i.title, g.id as goal_id, g.title as goal_title, g.club_id from goals.items i join goals.goals g on g.id = i.goal_id
            where i.due_on = :due and g.progress = 'PERSONAL' and g.archived_at is null""", new MapSqlParameterSource("due", Date.valueOf(due)));
        for (var i : items) {
            ClubSnapshot club = clubs.findById((UUID) i.get("club_id")).orElse(null);
            if (club == null || !club.isActive()) {
                continue;
            }
            Set<UUID> stillMembers = members.activeMemberIds(club.id());
            Set<UUID> pending = Set.copyOf(jdbc.queryForList("""
                select j.user_id from goals.joins j where j.goal_id = :g
                  and not exists (select 1 from goals.progress p where p.item_id = :item and p.user_id = j.user_id)""",
                new MapSqlParameterSource("g", i.get("goal_id")).addValue("item", i.get("id")), UUID.class));
            pending = pending.stream().filter(stillMembers::contains).collect(Collectors.toSet());
            if (!pending.isEmpty()) {
                events.publishEvent(new GoalItemDueSoon(club.id(), club.slug(), club.name(), (UUID) i.get("goal_id"), (String) i.get("goal_title"),
                    (UUID) i.get("id"), (String) i.get("title"), due, pending));
            }
        }
    }
}
