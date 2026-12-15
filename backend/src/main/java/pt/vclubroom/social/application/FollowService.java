package pt.vclubroom.social.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.social.api.Follows;

/**
 * Followers (E32-S07): follow anyone without being friends; friends stay as they are (messages, the For you feed). A
 * block in either direction prevents following, and blocking ends follows both ways (BlockListener).
 */
@Service
public class FollowService implements Follows {

    private final NamedParameterJdbcTemplate jdbc;
    private final Blocks blocks;
    private final UserDirectory users;
    private final Clock clock;

    FollowService(NamedParameterJdbcTemplate jdbc, Blocks blocks, UserDirectory users, Clock clock) {
        this.jdbc = jdbc;
        this.blocks = blocks;
        this.users = users;
        this.clock = clock;
    }

    @Transactional
    public FollowStats follow(UUID me, UUID them) {
        if (me.equals(them)) {
            throw new InvalidRequestException("CANNOT_FOLLOW_YOURSELF", "You can't follow yourself.");
        }
        if (users.findById(them).isEmpty() || blocks.eitherBlocked(me, them)) {
            throw new NotFoundException("USER_NOT_FOUND", "We couldn't find that person.");
        }
        jdbc.update("insert into social.follows (follower_id, followee_id, created_at) values (:me, :them, :at) on conflict do nothing",
            new MapSqlParameterSource("me", me).addValue("them", them).addValue("at", Timestamp.from(clock.instant())));
        return stats(me, them);
    }

    @Transactional
    public FollowStats unfollow(UUID me, UUID them) {
        jdbc.update("delete from social.follows where follower_id = :me and followee_id = :them",
            new MapSqlParameterSource("me", me).addValue("them", them));
        return stats(me, them);
    }

    @Transactional(readOnly = true)
    public FollowStats stats(UUID me, UUID them) {
        Set<UUID> hidden = new HashSet<>(blocks.blockedBy(me));
        hidden.addAll(blocks.blockersOf(me));
        var p = new MapSqlParameterSource("me", me).addValue("them", them).addValue("viewer", me).addValue("hidden", array(hidden));
        boolean visible = canSeeLists(me, them);
        // #1351 (PV-1): the counts are the lists' totals: no one blocked either way, no one whose lists hide them from me.
        return jdbc.queryForObject("""
            select (select count(*) from social.follows f where f.followee_id = :them
                      and not f.follower_id = any(cast(:hidden as uuid[])) and %s) as followers,
                   (select count(*) from social.follows f where f.follower_id = :them
                      and not f.followee_id = any(cast(:hidden as uuid[])) and %s) as following,
                   exists (select 1 from social.follows where follower_id = :me and followee_id = :them) as mine"""
                .formatted(listsShown("f.follower_id"), listsShown("f.followee_id")), p,
            (rs, n) -> new FollowStats(visible ? rs.getLong("followers") : null, visible ? rs.getLong("following") : null,
                rs.getBoolean("mine"), visible));
    }

    public static final int PAGE = 30;
    public static final List<String> VISIBILITIES = List.of("EVERYONE", "FOLLOWED", "ONLY_ME");

    /**
     * E42-S07: someone's followers (followers = true) or who they follow, newest first, 30 at a time from before (the
     * last page's nextBefore), filtered by name or handle. People blocked either way with the viewer never show, and
     * neither does anyone whose own lists are hidden from the viewer (#1351, PV-1), in the rows and the total. A block
     * between viewer and owner just leaves the pair out, never USER_NOT_FOUND (PV-2). Paged, filtered and searched in
     * SQL (#513).
     */
    @Transactional(readOnly = true)
    public FollowList list(UUID viewer, UUID owner, boolean followers, String before, String query) {
        if (users.findById(owner).isEmpty()) {
            throw new NotFoundException("USER_NOT_FOUND", "We couldn't find that person.");
        }
        if (!canSeeLists(viewer, owner)) {
            throw new ForbiddenException("FOLLOW_LISTS_PRIVATE", "This person keeps these lists private.");
        }
        String person = followers ? "follower_id" : "followee_id";
        String side = followers ? "followee_id" : "follower_id";
        Set<UUID> hidden = new HashSet<>(blocks.blockedBy(viewer));
        hidden.addAll(blocks.blockersOf(viewer));
        String q = query == null ? "" : query.strip();
        var p = new MapSqlParameterSource("owner", owner).addValue("hidden", array(hidden)).addValue("viewer", viewer)
            .addValue("searching", !q.isEmpty())
            .addValue("matching", array(q.isEmpty() ? Set.of() : users.idsMatching(q)));
        String where = "where f." + side + " = :owner"
            + " and not f." + person + " = any(cast(:hidden as uuid[]))"
            + " and (not :searching or f." + person + " = any(cast(:matching as uuid[])))"
            + " and " + listsShown("f." + person);
        int total = jdbc.queryForObject("select count(*) from social.follows f " + where, p, Integer.class);
        Row after = parse(before);
        p.addValue("at", after == null ? null : Timestamp.from(after.since())).addValue("person", after == null ? null : after.person());
        List<Row> rows = jdbc.query("select f." + person + " as person, f.created_at from social.follows f " + where
                + " and (cast(:at as timestamptz) is null or (f.created_at, f." + person + ") < (cast(:at as timestamptz), cast(:person as uuid)))"
                + " order by f.created_at desc, f." + person + " desc limit " + (PAGE + 1),
            p, (rs, n) -> new Row(rs.getObject("person", UUID.class), rs.getTimestamp("created_at").toInstant()));
        List<Row> page = rows.subList(0, Math.min(PAGE, rows.size()));
        Map<UUID, UserSummary> people = users.findByIds(page.stream().map(Row::person).toList());
        Set<UUID> ids = people.keySet();
        Set<UUID> followMe = ids.isEmpty() ? Set.of() : Set.copyOf(jdbc.queryForList(
            "select follower_id from social.follows where followee_id = :viewer and follower_id in (:ids)",
            new MapSqlParameterSource("viewer", viewer).addValue("ids", ids), UUID.class));
        Set<UUID> iFollow = ids.isEmpty() ? Set.of() : Set.copyOf(jdbc.queryForList(
            "select followee_id from social.follows where follower_id = :viewer and followee_id in (:ids)",
            new MapSqlParameterSource("viewer", viewer).addValue("ids", ids), UUID.class));
        List<FollowList.Entry> items = page.stream().filter(r -> people.containsKey(r.person()))
            .map(r -> new FollowList.Entry(people.get(r.person()), r.since(), followMe.contains(r.person()), iFollow.contains(r.person())))
            .toList();
        String next = rows.size() > PAGE ? cursor(page.getLast()) : null;
        return new FollowList(items, next, total);
    }

    private record Row(UUID person, Instant since) { }

    /** Where a page ends: the follow's time and the person, unique within a list. */
    private static String cursor(Row row) {
        return row.since() + "|" + row.person();
    }

    /** A Postgres array literal, bound as text and cast in the query (as the feed does). */
    private static String array(Set<UUID> ids) {
        return "{" + ids.stream().map(UUID::toString).collect(java.util.stream.Collectors.joining(",")) + "}";
    }

    /** A cursor this list gave out; anything else starts from the top. */
    private static Row parse(String cursor) {
        if (cursor == null || cursor.isBlank()) {
            return null;
        }
        int bar = cursor.indexOf('|');
        try {
            return new Row(UUID.fromString(cursor.substring(bar + 1)), Instant.parse(cursor.substring(0, bar)));
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** E42-S07: "Remove follower": they stop following me, without a block and without being told. */
    @Transactional
    public void removeFollower(UUID me, UUID follower) {
        jdbc.update("delete from social.follows where follower_id = :follower and followee_id = :me",
            new MapSqlParameterSource("me", me).addValue("follower", follower));
    }

    /** E42-S08: who can see my lists and counts. */
    @Transactional(readOnly = true)
    public String listVisibility(UUID owner) {
        return jdbc.queryForList("select list_visibility from social.follow_privacy where user_id = :me",
            new MapSqlParameterSource("me", owner), String.class).stream().findFirst().orElse("EVERYONE");
    }

    @Transactional
    public String chooseListVisibility(UUID me, String visibility) {
        if (visibility == null || !VISIBILITIES.contains(visibility)) {
            throw new InvalidRequestException("FOLLOW_VISIBILITY_INVALID", "Choose who can see who you follow: EVERYONE, FOLLOWED or ONLY_ME.");
        }
        jdbc.update("""
            insert into social.follow_privacy (user_id, list_visibility) values (:me, :v)
            on conflict (user_id) do update set list_visibility = excluded.list_visibility""",
            new MapSqlParameterSource("me", me).addValue("v", visibility));
        return visibility;
    }

    /** Me always; others as the owner chose: everyone, the people the owner follows, or nobody. Admins are no exception. */
    /**
     * #1351 (PV-1): whether the person in column (someone in a list) lets :viewer see their follows: the viewer
     * themselves, EVERYONE (or no choice), or FOLLOWED when they follow the viewer. ONLY_ME hides them from others.
     */
    static String listsShown(String column) {
        return "(" + column + " = :viewer or coalesce((select fp.list_visibility from social.follow_privacy fp where fp.user_id = "
            + column + "), 'EVERYONE') = 'EVERYONE' or (coalesce((select fp.list_visibility from social.follow_privacy fp where"
            + " fp.user_id = " + column + "), 'EVERYONE') = 'FOLLOWED' and exists (select 1 from social.follows fv where"
            + " fv.follower_id = " + column + " and fv.followee_id = :viewer)))";
    }

    boolean canSeeLists(UUID viewer, UUID owner) {
        if (viewer.equals(owner)) {
            return true;
        }
        return switch (listVisibility(owner)) {
            case "FOLLOWED" -> Boolean.TRUE.equals(jdbc.queryForObject(
                "select exists (select 1 from social.follows where follower_id = :owner and followee_id = :viewer)",
                new MapSqlParameterSource("owner", owner).addValue("viewer", viewer), Boolean.class));
            case "ONLY_ME" -> false;
            default -> true;
        };
    }

    /** Blocking ends follows both ways, silently. */
    @Transactional
    public void separate(UUID a, UUID b) {
        jdbc.update("delete from social.follows where (follower_id = :a and followee_id = :b) or (follower_id = :b and followee_id = :a)",
            new MapSqlParameterSource("a", a).addValue("b", b));
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> followeesOf(UUID follower) {
        return Set.copyOf(jdbc.queryForList("select followee_id from social.follows where follower_id = :me",
            new MapSqlParameterSource("me", follower), UUID.class));
    }
}
