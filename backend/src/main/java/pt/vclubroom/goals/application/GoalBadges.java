package pt.vclubroom.goals.application;

import io.swagger.v3.oas.annotations.media.Schema;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;

/** Badges on profiles (E36-S03), per club; "Show my badges on my profile" is on unless the person turned it off. */
@Service
public class GoalBadges {

    /**
     * goalTitle and cadence: the goal that earned it, while it exists (for words like "7 days in a row: Code 30 min").
     * The club and goal fields are null for a viewer who may not know the club (#1092); the schema says so (#1340).
     */
    public record Badge(String kind,
                        @Schema(types = {"string", "null"}, format = "uuid") UUID clubId,
                        @Schema(types = {"string", "null"}) String clubSlug,
                        @Schema(types = {"string", "null"}) String clubName,
                        Instant earnedAt,
                        @Schema(types = {"string", "null"}) String goalTitle,
                        @Schema(types = {"string", "null"}) String cadence) { }

    /** shown: whether the person shows them (only told to themselves; others just get an empty list when hidden). */
    public record Badges(Boolean shown, List<Badge> badges) { }

    private final NamedParameterJdbcTemplate jdbc;
    private final ClubCatalog clubs;

    GoalBadges(NamedParameterJdbcTemplate jdbc, ClubCatalog clubs) {
        this.jdbc = jdbc;
        this.clubs = clubs;
    }

    @Transactional(readOnly = true)
    public Badges of(UUID viewer, UUID person) {
        boolean me = viewer.equals(person);
        boolean shown = shown(person);
        if (!shown && !me) {
            return new Badges(null, List.of());
        }
        var rows = jdbc.queryForList("""
            select b.club_id, b.kind, b.earned_at, g.title as goal_title, g.cadence from goals.badges b
            left join goals.goals g on g.id = b.goal_id where b.user_id = :p order by b.earned_at""",
            new MapSqlParameterSource("p", person));
        Map<UUID, ClubSnapshot> byId = clubs.findByIds(rows.stream().map(r -> (UUID) r.get("club_id")).collect(Collectors.toSet()));
        java.util.Set<UUID> known = me ? byId.keySet() : known(viewer, person, byId.keySet());
        java.util.Set<UUID> member = me ? byId.keySet() : memberOf(viewer, known);   // #1246 R9V-5: goals are members-only
        List<Badge> badges = rows.stream().filter(r -> byId.containsKey((UUID) r.get("club_id"))).map(r -> {
            ClubSnapshot c = byId.get((UUID) r.get("club_id"));
            boolean named = known.contains(c.id());                    // #1092: else "A club badge", nothing named
            return new Badge((String) r.get("kind"), named ? c.id() : null, named ? c.slug() : null, named ? c.name() : null,
                ((Timestamp) r.get("earned_at")).toInstant(), member.contains(c.id()) ? (String) r.get("goal_title") : null,
                (String) r.get("cadence"));
        }).toList();
        return new Badges(me ? shown : null, badges);
    }

    @Transactional
    public Badges show(UUID me, boolean shown) {
        jdbc.update("insert into goals.badge_settings (user_id, shown) values (:me, :shown) on conflict (user_id) do update set shown = :shown",
            new MapSqlParameterSource("me", me).addValue("shown", shown));
        return of(me, me);
    }

    /**
     * #1092 (PS-1): the clubs a viewer may know, exactly as a profile's club list decides (ProfileService): active, and
     * shared with the viewer or owned by the person. When hidden clubs come, both rules change together.
     */
    private java.util.Set<UUID> known(UUID viewer, UUID person, java.util.Set<UUID> clubIds) {
        if (clubIds.isEmpty()) {
            return java.util.Set.of();
        }
        return new java.util.HashSet<>(jdbc.queryForList("""
            select c.id from club.clubs c where c.id in (:clubs) and c.status = 'ACTIVE' and (
              exists (select 1 from membership.memberships m where m.club_id = c.id and m.user_id = :viewer and m.status = 'ACTIVE')
              or exists (select 1 from membership.memberships m join membership.membership_roles mr on mr.membership_id = m.id
                         join membership.club_roles r on r.id = mr.role_id
                         where m.club_id = c.id and m.user_id = :person and m.status = 'ACTIVE' and r.system_role = 'OWNER'))""",
            new MapSqlParameterSource("clubs", clubIds).addValue("viewer", viewer).addValue("person", person), UUID.class));
    }

    private java.util.Set<UUID> memberOf(UUID viewer, java.util.Set<UUID> clubIds) {
        if (clubIds.isEmpty()) {
            return java.util.Set.of();
        }
        return new java.util.HashSet<>(jdbc.queryForList("""
            select m.club_id from membership.memberships m where m.club_id in (:clubs) and m.user_id = :viewer and m.status = 'ACTIVE'""",
            new MapSqlParameterSource("clubs", clubIds).addValue("viewer", viewer), UUID.class));
    }

    private boolean shown(UUID person) {
        return jdbc.queryForList("select shown from goals.badge_settings where user_id = :p", new MapSqlParameterSource("p", person),
            Boolean.class).stream().findFirst().orElse(true);
    }
}
