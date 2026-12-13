package pt.vclubroom.identity.infrastructure.security;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.domain.FortyTwoProfile;

/**
 * Translates the raw /v2/me attribute map into our FortyTwoProfile.
 * Anti-corruption layer: 42's JSON shape never leaks past this class.
 */
@Component
class FortyTwoProfileMapper {

    FortyTwoProfile map(Map<String, Object> a) {
        long ftId = ((Number) a.get("id")).longValue();
        String login = (String) a.get("login");
        String displayName = a.get("displayname") instanceof String s && !s.isBlank() ? s : login;
        Long campusId = primaryCampus(a.get("campus_users"), a.get("campus"));
        return new FortyTwoProfile(
            ftId,
            login,
            (String) a.get("email"),
            displayName,
            avatar(a.get("image")),
            parseInt(a.get("pool_year")),
            (String) a.get("pool_month"),
            Boolean.TRUE.equals(a.get("alumni?")),
            Boolean.TRUE.equals(a.get("staff?")),
            campusNames(a.get("campus"), campusId),
            cursusSlugs(a.get("cursus_users")),
            active(a.get("cursus_users"), Boolean.TRUE.equals(a.get("staff?")), Instant.now()),
            campusId);
    }

    private static String avatar(Object image) {
        if (image instanceof Map<?, ?> img) {
            if (img.get("versions") instanceof Map<?, ?> versions && versions.get("medium") instanceof String medium) {
                return medium;
            }
            if (img.get("link") instanceof String link) {
                return link;
            }
        }
        return null;
    }

    private static Integer parseInt(Object value) {
        if (value instanceof Number n) {
            return n.intValue();
        }
        if (value instanceof String s && !s.isBlank()) {
            return Integer.valueOf(s.trim());
        }
        return null;
    }

    /**
     * #1323 (C-1): the person's primary campus, by 42's id: the campus_users entry with is_primary. /v2/me's "campus"
     * lists every campus they ever had (past and exchange ones too), so it only decides when it holds exactly one.
     */
    static Long primaryCampus(Object campusUsers, Object campus) {
        if (campusUsers instanceof Collection<?> list) {
            for (Object o : list) {
                if (o instanceof Map<?, ?> m && Boolean.TRUE.equals(m.get("is_primary")) && m.get("campus_id") instanceof Number id) {
                    return id.longValue();
                }
            }
        }
        if (campus instanceof Collection<?> list && list.size() == 1 && list.iterator().next() instanceof Map<?, ?> m
            && m.get("id") instanceof Number id) {
            return id.longValue();
        }
        return null;
    }

    /** The primary campus's name only (its "Campus {name}" group); none when it's unknown. */
    static List<String> campusNames(Object campus, Long campusId) {
        if (campusId == null || !(campus instanceof Collection<?> list)) {
            return List.of();
        }
        return list.stream()
            .filter(Map.class::isInstance)
            .map(m -> (Map<?, ?>) m)
            .filter(m -> m.get("id") instanceof Number id && id.longValue() == campusId)
            .map(m -> m.get("name"))
            .filter(String.class::isInstance)
            .map(String.class::cast)
            .toList();
    }

    /**
     * E28-S02 (ft_active): a cursus is still running when it hasn't ended and isn't blackholed (each null or in the
     * future). Staff count as active. No cursus at all: unknown (null).
     */
    static Boolean active(Object cursusUsers, boolean staff, Instant now) {
        if (staff) {
            return true;
        }
        if (!(cursusUsers instanceof Collection<?> list) || list.isEmpty()) {
            return null;
        }
        return list.stream().filter(Map.class::isInstance).map(Map.class::cast)
            .anyMatch(cu -> notPast(cu.get("end_at"), now) && notPast(cu.get("blackholed_at"), now));
    }

    private static boolean notPast(Object when, Instant now) {
        if (!(when instanceof String text) || text.isBlank()) {
            return true;
        }
        try {
            return OffsetDateTime.parse(text).toInstant().isAfter(now);
        } catch (DateTimeParseException e) {
            return true;                                                // unreadable: don't count it against them
        }
    }

    private static List<String> cursusSlugs(Object cursusUsers) {
        if (!(cursusUsers instanceof Collection<?> list)) {
            return List.of();
        }
        return list.stream()
            .filter(Map.class::isInstance)
            .map(cu -> ((Map<?, ?>) cu).get("cursus"))
            .filter(Map.class::isInstance)
            .map(c -> ((Map<?, ?>) c).get("slug"))
            .filter(String.class::isInstance)
            .map(String.class::cast)
            .toList();
    }
}
