package pt.vclubroom.notification.application;

import java.time.ZoneId;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Component;

/** #1325 (TZ-1): each person's "your time" (notification.settings.time_zone, set in Rust; null is Lisbon's). */
@Component
class PersonZones {

    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(PersonZones.class);

    /** Zones already logged as unknown: once each, not on every reminder. */
    private final Set<String> unknown = java.util.concurrent.ConcurrentHashMap.newKeySet();

    private final NamedParameterJdbcTemplate jdbc;

    PersonZones(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** The people grouped by their zone: null for those on Lisbon's time (the default), in one query. */
    Map<ZoneId, Set<UUID>> byZone(Collection<UUID> people) {
        Map<ZoneId, Set<UUID>> out = new HashMap<>();
        if (people.isEmpty()) {
            return out;
        }
        Map<UUID, ZoneId> chosen = new HashMap<>();
        jdbc.query("select user_id, time_zone from notification.settings where user_id in (:ids) and time_zone is not null",
            new MapSqlParameterSource("ids", people), rs -> {
                String zone = rs.getString("time_zone");
                try {
                    chosen.put(rs.getObject("user_id", UUID.class), ZoneId.of(zone));
                } catch (java.time.DateTimeException e) {
                    // a zone this JVM doesn't know: Lisbon's, as for anyone who never chose
                    if (unknown.add(zone)) {
                        log.warn("Time zone {} is unknown here; people who chose it get Lisbon's time", zone);
                    }
                }
            });
        for (UUID person : people) {
            out.computeIfAbsent(chosen.get(person), z -> new HashSet<>()).add(person);
        }
        return out;
    }
}
