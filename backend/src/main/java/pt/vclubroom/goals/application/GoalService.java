package pt.vclubroom.goals.application;

import java.sql.Date;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.goals.application.GoalViews.GoalChange;
import pt.vclubroom.goals.application.GoalViews.GoalView;
import pt.vclubroom.goals.application.GoalViews.ItemView;
import pt.vclubroom.goals.application.GoalViews.NewGoal;
import pt.vclubroom.goals.application.GoalViews.NewItem;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;

/**
 * Club goals (E36-S01). Members see their club's goals; holders of Manage goals create, edit, feature and archive them.
 * Personal goals: members join, then tick items for themselves, and only joiners count. Shared goals: any member ticks
 * an item for everyone. Finishers are shown; who hasn't finished never is. Writes need an active club.
 */
@Service
public class GoalService {

    static final int MAX_ITEMS = 50;
    static final int FACES = 5;

    private final NamedParameterJdbcTemplate jdbc;
    private final ClubAuthorization members;
    private final ClubCatalog clubs;
    private final UserDirectory users;
    private final Clock clock;

    private final GoalAchievements achievements;

    private final pt.vclubroom.space.api.SpaceAccessPolicy spaces;

    GoalService(NamedParameterJdbcTemplate jdbc, ClubAuthorization members, ClubCatalog clubs, UserDirectory users, Clock clock,
                GoalAchievements achievements, pt.vclubroom.space.api.SpaceAccessPolicy spaces) {
        this.spaces = spaces;
        this.achievements = achievements;
        this.jdbc = jdbc;
        this.members = members;
        this.clubs = clubs;
        this.users = users;
        this.clock = clock;
    }

    private record Goal(UUID id, UUID clubId, String title, String description, String kind, String progress, UUID threadPostId,
                        boolean featured, boolean archived, Instant createdAt, String cadence, boolean leaderboard, boolean announceFinish) { }

    private record Item(UUID id, UUID goalId, String title, LocalDate dueOn, int position, boolean sharedDone, UUID doneBy,
                        Instant doneAt) { }

    /** A club's goals, the featured one first, then the newest; archived ones only when asked. */
    @Transactional(readOnly = true)
    public List<GoalView> ofClub(Actor actor, UUID clubId, boolean archived) {
        requireMember(actor, clubId);
        List<Goal> goals = jdbc.query("""
                select * from goals.goals where club_id = :club and (archived_at is null) <> :archived
                order by featured desc, created_at desc""",
            new MapSqlParameterSource("club", clubId).addValue("archived", archived), (rs, n) -> goal(rs));
        return views(actor, goals);
    }

    @Transactional(readOnly = true)
    public GoalView get(Actor actor, UUID goalId) {
        Goal goal = find(goalId);
        requireMember(actor, goal.clubId());
        return views(actor, List.of(goal)).getFirst();
    }

    @Transactional
    public GoalView create(Actor actor, UUID clubId, NewGoal request) {
        requireManager(actor, clubId);
        String title = text(request == null ? null : request.title(), 120, "GOAL_TITLE", "A goal needs a title of up to 120 characters.");
        String kind = request.kind() == null ? "MILESTONES" : request.kind();
        String progress = request.progress() == null ? "PERSONAL" : request.progress();
        if (!Set.of("MILESTONES", "CHECKLIST", "CHALLENGE").contains(kind)) {
            throw new InvalidRequestException("GOAL_KIND_INVALID", "Pick what kind of goal this is: milestones, a checklist or a challenge.");
        }
        boolean challenge = "CHALLENGE".equals(kind);
        String cadence = challenge ? (request.cadence() == null ? "DAILY" : request.cadence()) : null;
        if (challenge && !Set.of("DAILY", "WEEKLY").contains(cadence)) {
            throw new InvalidRequestException("GOAL_CADENCE_INVALID", "Pick how often people check in: every day or every week.");
        }
        if (challenge) {
            progress = "PERSONAL";                                  // everyone keeps their own streak
        }
        if (!Set.of("PERSONAL", "SHARED").contains(progress)) {
            throw new InvalidRequestException("GOAL_PROGRESS_INVALID", "Progress is personal or shared.");
        }
        List<NewItem> items = challenge || request.items() == null ? List.of() : request.items();
        if (!challenge && (items.isEmpty() || items.size() > MAX_ITEMS)) {
            throw new InvalidRequestException("GOAL_ITEMS", "A goal has 1 to " + MAX_ITEMS + " items.");
        }
        UUID id = UUID.randomUUID();
        jdbc.update("""
            insert into goals.goals (id, club_id, title, description, kind, progress, cadence, created_by, created_at)
            values (:id, :club, :title, :description, :kind, :progress, :cadence, :by, :at)""",
            new MapSqlParameterSource("id", id).addValue("club", clubId).addValue("title", title)
                .addValue("description", optional(request.description(), 1000)).addValue("kind", kind).addValue("progress", progress).addValue("cadence", cadence)
                .addValue("by", actor.userId()).addValue("at", Timestamp.from(clock.instant())));
        for (int i = 0; i < items.size(); i++) {
            NewItem item = items.get(i);
            jdbc.update("insert into goals.items (id, goal_id, title, due_on, position) values (:id, :goal, :title, :due, :pos)",
                new MapSqlParameterSource("id", UUID.randomUUID()).addValue("goal", id)
                    .addValue("title", text(item == null ? null : item.title(), 160, "GOAL_ITEM_TITLE", "Each item needs a title of up to 160 characters."))
                    .addValue("due", item.dueOn() == null ? null : Date.valueOf(item.dueOn())).addValue("pos", i));
        }
        return get(actor, id);
    }

    /**
     * #1518: a goal's thread is a published post of its own club, of the club's current era, that the manager reads: its
     * milestones write system comments there, so any other post would carry them into another club or a private space.
     */
    private void requireThreadInClub(Actor actor, UUID clubId, UUID postId) {
        var club = clubs.require(clubId);
        List<UUID> channel = jdbc.queryForList("""
            select channel_id from forum.posts
            where id = :post and club_id = :club and era = :era and status = 'PUBLISHED' and deleted_at is null""",
            new MapSqlParameterSource("post", postId).addValue("club", clubId).addValue("era", club.currentEra()), UUID.class);
        if (channel.isEmpty() || !spaces.filterReadableChannels(actor, channel).contains(channel.getFirst())) {
            throw new InvalidRequestException("THREAD_INVALID",
                "That post isn't in " + club.name() + ". Pick one of " + club.name() + "'s posts.");
        }
    }

    /** Rename, describe, feature (one per club), archive, or link its discussion thread. */
    @Transactional
    public GoalView change(Actor actor, UUID goalId, GoalChange change) {
        Goal goal = find(goalId);
        requireManager(actor, goal.clubId());
        if (change.threadPostId() != null && !change.threadPostId().equals(goal.threadPostId())) {
            requireThreadInClub(actor, goal.clubId(), change.threadPostId());
        }
        if (change.featured() != null && change.featured()) {
            jdbc.update("update goals.goals set featured = false where club_id = :club", new MapSqlParameterSource("club", goal.clubId()));
        }
        jdbc.update("""
            update goals.goals set title = :title, description = :description, featured = :featured, thread_post_id = :thread,
                   leaderboard = :leaderboard, announce_finish = :announce,
                   archived_at = case when :archived then coalesce(archived_at, :at) else null end
            where id = :id""",
            new MapSqlParameterSource("id", goalId)
                .addValue("title", change.title() == null ? goal.title() : text(change.title(), 120, "GOAL_TITLE", "A goal needs a title of up to 120 characters."))
                .addValue("description", change.description() == null ? goal.description() : optional(change.description(), 1000))
                .addValue("featured", change.archived() != null && change.archived() ? false : change.featured() == null ? goal.featured() : change.featured())
                .addValue("thread", change.threadPostId() == null ? goal.threadPostId() : change.threadPostId())
                .addValue("leaderboard", change.leaderboard() == null ? goal.leaderboard() : leaderboardAllowed(goal, change.leaderboard()))
                .addValue("announce", change.announceFinish() == null ? goal.announceFinish() : change.announceFinish())
                .addValue("archived", change.archived() == null ? goal.archived() : change.archived())
                .addValue("at", Timestamp.from(clock.instant())));
        return get(actor, goalId);
    }

    /**
     * Check in to a challenge for the current period (a club day, or the club week), or undo it within the same period.
     * Checking in joins the challenge.
     */
    @Transactional
    public GoalView checkIn(Actor actor, UUID goalId, boolean done) {
        Goal goal = find(goalId);
        requireMember(actor, goal.clubId());
        requireWritable(goal);
        if (!"CHALLENGE".equals(goal.kind())) {
            throw new BusinessRuleException("GOAL_NOT_A_CHALLENGE", "Only challenges have check-ins.");
        }
        LocalDate period = Streaks.periodOf(ClubDay.today(clock), goal.cadence());
        var params = new MapSqlParameterSource("goal", goalId).addValue("me", actor.userId()).addValue("period", Date.valueOf(period))
            .addValue("at", Timestamp.from(clock.instant()));
        if (done) {
            jdbc.update("insert into goals.joins (goal_id, user_id, joined_at) values (:goal, :me, :at) on conflict do nothing", params);
            jdbc.update("insert into goals.checkins (goal_id, user_id, period, at) values (:goal, :me, :period, :at) on conflict do nothing", params);
            Set<LocalDate> mine = Set.copyOf(jdbc.queryForList("select period from goals.checkins where goal_id = :goal and user_id = :me",
                params, Date.class).stream().map(Date::toLocalDate).toList());
            achievements.checkedIn(goal.clubId(), goal.id(), actor.userId(),
                Streaks.summarize(mine, ClubDay.today(clock), goal.cadence(), 1).current(), clock.instant());     // E36-S03
        } else {
            jdbc.update("delete from goals.checkins where goal_id = :goal and user_id = :me and period = :period", params);
        }
        return get(actor, goalId);
    }

    /** Managers delete a goal, with its items and progress. */
    @Transactional
    public void delete(Actor actor, UUID goalId) {
        Goal goal = find(goalId);
        requireManager(actor, goal.clubId());
        jdbc.update("delete from goals.goals where id = :id", new MapSqlParameterSource("id", goalId));
    }

    /** Join a goal (only joiners count, and only they tick shared items), or leave it: my ticks go with me. */
    @Transactional
    public GoalView join(Actor actor, UUID goalId, boolean join) {
        Goal goal = find(goalId);
        requireMember(actor, goal.clubId());
        requireWritable(goal);
        var params = new MapSqlParameterSource("goal", goalId).addValue("me", actor.userId()).addValue("at", Timestamp.from(clock.instant()));
        if (join) {
            jdbc.update("insert into goals.joins (goal_id, user_id, joined_at) values (:goal, :me, :at) on conflict do nothing", params);
        } else {
            jdbc.update("delete from goals.joins where goal_id = :goal and user_id = :me", params);
            jdbc.update("delete from goals.progress where user_id = :me and item_id in (select id from goals.items where goal_id = :goal)", params);
            jdbc.update("delete from goals.checkins where user_id = :me and goal_id = :goal", params);
        }
        return get(actor, goalId);
    }

    /** Tick or untick an item: for me (personal; ticking joins the goal), or for everyone (shared). */
    @Transactional
    public GoalView tick(Actor actor, UUID itemId, boolean done) {
        Item item = jdbc.query("select * from goals.items where id = :id", new MapSqlParameterSource("id", itemId), (rs, n) -> item(rs))
            .stream().findFirst().orElseThrow(() -> new NotFoundException("GOAL_ITEM_NOT_FOUND", "This goal item isn't available."));
        Goal goal = find(item.goalId());
        requireMember(actor, goal.clubId());
        requireWritable(goal);
        var params = new MapSqlParameterSource("item", itemId).addValue("goal", goal.id()).addValue("me", actor.userId())
            .addValue("at", Timestamp.from(clock.instant()));
        if ("SHARED".equals(goal.progress())) {
            boolean joined = Boolean.TRUE.equals(jdbc.queryForObject(
                "select exists (select 1 from goals.joins where goal_id = :goal and user_id = :me)", params, Boolean.class));
            if (!joined && !members.hasPermission(goal.clubId(), actor, ClubPermission.GOALS_MANAGE)) {
                throw new ForbiddenException("GOAL_JOIN_FIRST", "Join this goal to tick its items.");
            }
            jdbc.update(done ? "update goals.items set done_at = coalesce(done_at, :at), done_by = coalesce(done_by, :me) where id = :item"
                : "update goals.items set done_at = null, done_by = null where id = :item", params);
        } else if (done) {
            jdbc.update("insert into goals.joins (goal_id, user_id, joined_at) values (:goal, :me, :at) on conflict do nothing", params);
            jdbc.update("insert into goals.progress (item_id, user_id, done_at) values (:item, :me, :at) on conflict do nothing", params);
        } else {
            jdbc.update("delete from goals.progress where item_id = :item and user_id = :me", params);
        }
        if (done) {                                                                       // E36-S03: markers, finishes, badges
            achievements.itemDone(goal.clubId(), goal.id(), goal.title(), goal.kind(), goal.progress(), goal.threadPostId(),
                goal.announceFinish(), item.id(), item.title(), actor.userId(), clock.instant(), ClubDay.today(clock));
        }
        return get(actor, goal.id());
    }

    private List<GoalView> views(Actor actor, List<Goal> goals) {
        if (goals.isEmpty()) {
            return List.of();
        }
        List<UUID> ids = goals.stream().map(Goal::id).toList();
        Map<UUID, List<Item>> items = jdbc.query("select * from goals.items where goal_id in (:ids) order by position",
            new MapSqlParameterSource("ids", ids), (rs, n) -> item(rs)).stream().collect(Collectors.groupingBy(Item::goalId));
        Map<UUID, Integer> joiners = new HashMap<>();
        Set<UUID> joined = new HashSet<>();
        jdbc.query("select goal_id, count(*) as n, bool_or(user_id = :me) as mine from goals.joins where goal_id in (:ids) group by goal_id",
            new MapSqlParameterSource("ids", ids).addValue("me", actor.userId()), rs -> {
                joiners.put(rs.getObject("goal_id", UUID.class), rs.getInt("n"));
                if (rs.getBoolean("mine")) {
                    joined.add(rs.getObject("goal_id", UUID.class));
                }
            });
        List<UUID> itemIds = items.values().stream().flatMap(List::stream).map(Item::id).toList();
        Map<UUID, List<UUID>> finishers = new HashMap<>();
        if (!itemIds.isEmpty()) {
            jdbc.query("""
                select p.item_id, p.user_id from goals.progress p join goals.items i on i.id = p.item_id
                join goals.joins j on j.goal_id = i.goal_id and j.user_id = p.user_id
                where p.item_id in (:items) order by p.done_at""", new MapSqlParameterSource("items", itemIds),
                rs -> { finishers.computeIfAbsent(rs.getObject("item_id", UUID.class), k -> new ArrayList<>()).add(rs.getObject("user_id", UUID.class)); });
        }
        Set<UUID> faces = finishers.values().stream().flatMap(l -> l.stream().limit(FACES)).collect(Collectors.toSet());
        items.values().stream().flatMap(List::stream).map(Item::doneBy).filter(java.util.Objects::nonNull).forEach(faces::add);
        Map<UUID, UserSummary> people = faces.isEmpty() ? Map.of() : users.findByIds(faces);
        Map<UUID, Boolean> manager = new HashMap<>();
        Map<UUID, Set<LocalDate>> myCheckins = new HashMap<>();
        Map<UUID, Integer> checkedInNow = new HashMap<>();
        List<UUID> challengeIds = goals.stream().filter(g -> "CHALLENGE".equals(g.kind())).map(Goal::id).toList();
        LocalDate clubDay = ClubDay.today(clock);
        if (!challengeIds.isEmpty()) {
            jdbc.query("select goal_id, period from goals.checkins where goal_id in (:ids) and user_id = :me",
                new MapSqlParameterSource("ids", challengeIds).addValue("me", actor.userId()),
                rs -> { myCheckins.computeIfAbsent(rs.getObject("goal_id", UUID.class), k -> new HashSet<>()).add(rs.getDate("period").toLocalDate()); });
            for (Goal g : goals) {
                if ("CHALLENGE".equals(g.kind())) {
                    checkedInNow.put(g.id(), jdbc.queryForObject("""
                        select count(*) from goals.checkins c join goals.joins j on j.goal_id = c.goal_id and j.user_id = c.user_id
                        where c.goal_id = :goal and c.period = :period""",
                        new MapSqlParameterSource("goal", g.id()).addValue("period", Date.valueOf(Streaks.periodOf(clubDay, g.cadence()))), Integer.class));
                }
            }
        }
        List<GoalView> views = new ArrayList<>();
        for (Goal g : goals) {
            boolean personal = "PERSONAL".equals(g.progress());
            List<ItemView> itemViews = items.getOrDefault(g.id(), List.of()).stream().map(i -> {
                List<UUID> done = finishers.getOrDefault(i.id(), List.of());
                return new ItemView(i.id(), i.title(), i.dueOn(), i.position(),
                    personal ? done.contains(actor.userId()) : i.sharedDone(), personal ? done.size() : i.sharedDone() ? 1 : 0,
                    personal ? done.stream().limit(FACES).map(people::get).filter(java.util.Objects::nonNull).toList() : List.of(),
                    personal || i.doneBy() == null ? null : people.get(i.doneBy()), personal ? null : i.doneAt());
            }).toList();
            int myDone = (int) itemViews.stream().filter(ItemView::doneByMe).count();
            boolean canManage = manager.computeIfAbsent(g.clubId(), c -> members.hasPermission(c, actor, ClubPermission.GOALS_MANAGE));
            views.add(new GoalView(g.id(), g.clubId(), g.title(), g.description(), g.kind(), g.progress(), g.threadPostId(), g.featured(),
                g.archived(), ended(g, items.getOrDefault(g.id(), List.of())), g.createdAt(), itemViews.size(), myDone, joiners.getOrDefault(g.id(), 0), joined.contains(g.id()), canManage, itemViews,
                g.cadence(), "CHALLENGE".equals(g.kind()) ? challenge(g, myCheckins.getOrDefault(g.id(), Set.of()), checkedInNow.getOrDefault(g.id(), 0), clubDay) : null,
                g.leaderboard(), g.announceFinish(), false));
        }
        return views;
    }

    private static GoalViews.Challenge challenge(Goal g, Set<LocalDate> mine, int checkedInCount, LocalDate clubDay) {
        Streaks.Summary s = Streaks.summarize(mine, clubDay, g.cadence(), "WEEKLY".equals(g.cadence()) ? 8 : 14);
        return new GoalViews.Challenge(mine.contains(Streaks.periodOf(clubDay, g.cadence())), checkedInCount, s.current(), s.longest(), s.recent());
    }

    /** Leaderboards are for challenges only, never for shared goals (E36-S03). */
    private static boolean leaderboardAllowed(Goal goal, boolean on) {
        if (on && !"CHALLENGE".equals(goal.kind())) {
            throw new InvalidRequestException("GOAL_LEADERBOARD_CHALLENGES_ONLY", "Only challenges can have a leaderboard.");
        }
        return on;
    }

    /**
     * A challenge's leaderboard (E36-S03), when its managers switched it on: ranked by current streak, then longest, then
     * earliest join. People who hide themselves are left out before ranking, so they don't visibly shift anyone.
     */
    @Transactional(readOnly = true)
    public GoalViews.Leaderboard leaderboard(Actor actor, UUID goalId) {
        Goal goal = find(goalId);
        requireMember(actor, goal.clubId());
        if (!"CHALLENGE".equals(goal.kind()) || !goal.leaderboard()) {
            throw new BusinessRuleException("GOAL_LEADERBOARD_OFF", "This challenge has no leaderboard.");
        }
        LocalDate clubDay = ClubDay.today(clock);
        record Row(UUID user, Instant joinedAt, boolean hidden, Streaks.Summary streaks) { }
        var joins = jdbc.queryForList("select user_id, joined_at, hide_from_leaderboard from goals.joins where goal_id = :g",
            new MapSqlParameterSource("g", goalId));
        Map<UUID, Set<LocalDate>> checkins = new HashMap<>();
        jdbc.query("select user_id, period from goals.checkins where goal_id = :g", new MapSqlParameterSource("g", goalId),
            rs -> { checkins.computeIfAbsent(rs.getObject("user_id", UUID.class), k -> new HashSet<>()).add(rs.getDate("period").toLocalDate()); });
        List<Row> rows = joins.stream().map(j -> new Row((UUID) j.get("user_id"), ((Timestamp) j.get("joined_at")).toInstant(),
                (Boolean) j.get("hide_from_leaderboard"),
                Streaks.summarize(checkins.getOrDefault((UUID) j.get("user_id"), Set.of()), clubDay, goal.cadence(), 1)))
            .toList();
        List<Row> ranked = rows.stream().filter(r -> !r.hidden())
            .sorted(java.util.Comparator.comparingInt((Row r) -> -r.streaks().current())
                .thenComparingInt(r -> -r.streaks().longest()).thenComparing(Row::joinedAt))
            .toList();
        Row mine = rows.stream().filter(r -> r.user().equals(actor.userId())).findFirst().orElse(null);
        Map<UUID, UserSummary> people = users.findByIds(java.util.stream.Stream.concat(ranked.stream().limit(5), java.util.stream.Stream.ofNullable(mine))
            .map(Row::user).distinct().toList());
        List<GoalViews.LeaderboardEntry> top = new java.util.ArrayList<>();
        for (int i = 0; i < Math.min(5, ranked.size()); i++) {
            Row r = ranked.get(i);
            top.add(new GoalViews.LeaderboardEntry(i + 1, people.get(r.user()), r.streaks().current(), r.streaks().longest(), r.user().equals(actor.userId())));
        }
        GoalViews.LeaderboardEntry me = null;
        if (mine != null && top.stream().noneMatch(GoalViews.LeaderboardEntry::me)) {
            int index = ranked.indexOf(mine);
            me = new GoalViews.LeaderboardEntry(mine.hidden() ? null : index + 1, people.get(mine.user()), mine.streaks().current(),
                mine.streaks().longest(), true);
        }
        return new GoalViews.Leaderboard(top, me, mine != null && mine.hidden(), 0);
    }

    /** Hide myself from (or show myself on) a challenge's leaderboard. */
    @Transactional
    public GoalViews.Leaderboard hideFromLeaderboard(Actor actor, UUID goalId, boolean hide) {
        Goal goal = find(goalId);
        requireMember(actor, goal.clubId());
        int changed = jdbc.update("update goals.joins set hide_from_leaderboard = :hide where goal_id = :g and user_id = :me",
            new MapSqlParameterSource("hide", hide).addValue("g", goalId).addValue("me", actor.userId()));
        if (changed == 0) {
            throw new BusinessRuleException("GOAL_NOT_JOINED", "Join this challenge first.");
        }
        return leaderboard(actor, goalId);
    }

    private Goal find(UUID id) {
        return jdbc.query("select * from goals.goals where id = :id", new MapSqlParameterSource("id", id), (rs, n) -> goal(rs))
            .stream().findFirst().orElseThrow(() -> new NotFoundException("GOAL_NOT_FOUND", "This goal isn't available."));
    }

    private void requireMember(Actor actor, UUID clubId) {
        if (!actor.admin() && !members.isActiveMember(clubId, actor.userId())) {
            throw new ForbiddenException("GOALS_MEMBERS_ONLY", "Only the club's members see its goals.");
        }
    }

    private void requireManager(Actor actor, UUID clubId) {
        if (!members.hasPermission(clubId, actor, ClubPermission.GOALS_MANAGE)) {
            throw new ForbiddenException("PERMISSION_DENIED",                                      // #1768
                "You need the “Manage goals” permission in "
                    + clubs.findById(clubId).filter(pt.vclubroom.club.api.ClubSnapshot::isActive)   // a pending one stays unnamed
                        .map(pt.vclubroom.club.api.ClubSnapshot::name).orElse("this club") + " for this.",
                java.util.Map.of("permission", ClubPermission.GOALS_MANAGE.name()));
        }
        if (!clubs.require(clubId).isActive()) {
            throw new BusinessRuleException("CLUB_NOT_ACTIVE", "This club is archived: its goals can't change.");
        }
    }

    private void requireWritable(Goal goal) {
        List<Item> items = jdbc.query("select * from goals.items where goal_id = :goal", new MapSqlParameterSource("goal", goal.id()),
            (rs, n) -> item(rs));
        if (ended(goal, items) || !clubs.require(goal.clubId()).isActive()) {
            throw new BusinessRuleException("GOAL_ENDED", "This goal has ended.");
        }
    }

    /** Ended by a manager, or every item has a due date and the last one's club day is over (04:00 Lisbon the day after). */
    private boolean ended(Goal goal, List<Item> items) {
        if (goal.archived()) {
            return true;
        }
        if (items.isEmpty() || items.stream().anyMatch(i -> i.dueOn() == null)) {
            return false;
        }
        LocalDate today = ClubDay.today(clock);
        return items.stream().map(Item::dueOn).max(LocalDate::compareTo).orElseThrow().isBefore(today);
    }

    private static String text(String value, int max, String code, String message) {
        String clean = value == null ? "" : value.strip();
        if (clean.isEmpty() || clean.length() > max) {
            throw new InvalidRequestException(code, message);
        }
        return clean;
    }

    private static String optional(String value, int max) {
        String clean = value == null ? null : value.strip();
        if (clean != null && clean.length() > max) {
            throw new InvalidRequestException("GOAL_DESCRIPTION", "A description has up to " + max + " characters.");
        }
        return clean == null || clean.isEmpty() ? null : clean;
    }

    private static Goal goal(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new Goal(rs.getObject("id", UUID.class), rs.getObject("club_id", UUID.class), rs.getString("title"), rs.getString("description"),
            rs.getString("kind"), rs.getString("progress"), rs.getObject("thread_post_id", UUID.class), rs.getBoolean("featured"),
            rs.getTimestamp("archived_at") != null, rs.getTimestamp("created_at").toInstant(), rs.getString("cadence"),
            rs.getBoolean("leaderboard"), rs.getBoolean("announce_finish"));
    }

    private static Item item(java.sql.ResultSet rs) throws java.sql.SQLException {
        java.sql.Date due = rs.getDate("due_on");
        return new Item(rs.getObject("id", UUID.class), rs.getObject("goal_id", UUID.class), rs.getString("title"),
            due == null ? null : due.toLocalDate(), rs.getInt("position"), rs.getTimestamp("done_at") != null,
            rs.getObject("done_by", UUID.class), rs.getTimestamp("done_at") == null ? null : rs.getTimestamp("done_at").toInstant());
    }
}
