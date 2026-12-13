package pt.vclubroom.identity.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import pt.vclubroom.identity.domain.FortyTwoProfile;

class FortyTwoProfileMapperTests {

    /** Trimmed GET https://api.intra.42.fr/v2/me response: real field names and types (pool_year is a string). */
    private static final String ME_JSON = """
        {
          "id": 123456,
          "login": "jdoe",
          "email": "jdoe@student.42lisboa.com",
          "displayname": "John Doe",
          "image": {
            "link": "https://cdn.intra.42.fr/users/abc/jdoe.jpg",
            "versions": {"large": "https://cdn.intra.42.fr/users/abc/large_jdoe.jpg",
                         "medium": "https://cdn.intra.42.fr/users/abc/medium_jdoe.jpg"}
          },
          "pool_month": "september",
          "pool_year": "2023",
          "staff?": false,
          "alumni?": true,
          "campus": [{"id": 38, "name": "Lisboa"}],
          "campus_users": [{"campus_id": 38, "is_primary": true}],
          "cursus_users": [{"cursus": {"id": 9, "slug": "c-piscine"}}, {"cursus": {"id": 21, "slug": "42cursus"}}]
        }
        """;

    private final FortyTwoProfileMapper mapper = new FortyTwoProfileMapper();

    @Test
    void mapsTheV2MeResponse() throws Exception {
        FortyTwoProfile p = mapper.map(new ObjectMapper().readValue(ME_JSON, new TypeReference<Map<String, Object>>() { }));

        assertThat(p.ftId()).isEqualTo(123456L);
        assertThat(p.login()).isEqualTo("jdoe");
        assertThat(p.email()).isEqualTo("jdoe@student.42lisboa.com");
        assertThat(p.displayName()).isEqualTo("John Doe");
        assertThat(p.avatarUrl()).isEqualTo("https://cdn.intra.42.fr/users/abc/medium_jdoe.jpg");
        assertThat(p.poolYear()).isEqualTo(2023);
        assertThat(p.poolMonth()).isEqualTo("september");
        assertThat(p.alumni()).isTrue();
        assertThat(p.staff()).isFalse();
        assertThat(p.campusNames()).containsExactly("Lisboa");
        assertThat(p.cursusSlugs()).containsExactly("c-piscine", "42cursus");
    }

    /** #1323 (C-1): the primary campus from campus_users, by id; past and exchange campuses don't count. */
    @Test
    void thePrimaryCampusIsTheOneMarkedPrimary() {
        List<Object> campus = List.of(Map.of("id", 38, "name", "Lisboa"), Map.of("id", 1, "name", "Paris"));
        List<Object> campusUsers = List.of(Map.of("campus_id", 1, "is_primary", false), Map.of("campus_id", 38, "is_primary", true));
        assertThat(FortyTwoProfileMapper.primaryCampus(campusUsers)).isEqualTo(38L);
        assertThat(FortyTwoProfileMapper.campusNames(campus, 38L)).containsExactly("Lisboa");
        assertThat(FortyTwoProfileMapper.primaryCampus(List.of())).isNull();           // two campuses, none marked
        assertThat(FortyTwoProfileMapper.campusNames(campus, null)).isEmpty();
        assertThat(FortyTwoProfileMapper.primaryCampus(null)).isNull();      // a lone "campus" entry doesn't decide (C-5)
    }

    /**
     * #1323 (C-5, as 42's API answers): 42 Lisboa is the primary campus_users entry with campus_id 38, and staff counts
     * only on a staff account whose primary campus that is.
     */
    @Test
    void lisboaIsThePrimaryCampusAndStaffCountsThereOnly() {
        FortyTwoProfile student = home(account("student", false, Map.of("campus_id", 38, "is_primary", true)));
        assertThat(student.campusId()).isEqualTo(38L);
        assertThat(student.campusNames()).containsExactly("Lisboa");
        assertThat(student.staff()).isFalse();

        FortyTwoProfile portoStaff = home(account("admin", true, Map.of("campus_id", 58, "is_primary", true)));
        assertThat(portoStaff.campusId()).isEqualTo(58L);
        assertThat(portoStaff.campusNames()).containsExactly("Porto");
        assertThat(portoStaff.staff()).isFalse();                                  // staff, but not 42 Lisboa's

        FortyTwoProfile lisboaStaff = home(account("admin", true, Map.of("campus_id", 38, "is_primary", true)));
        assertThat(lisboaStaff.staff()).isTrue();

        FortyTwoProfile both = home(account("admin", true, Map.of("campus_id", 58, "is_primary", false),
            Map.of("campus_id", 38, "is_primary", true)));
        assertThat(both.campusId()).isEqualTo(38L);
        assertThat(both.campusNames()).containsExactly("Lisboa");
        assertThat(both.staff()).isTrue();
    }

    private FortyTwoProfile home(Map<String, Object> account) {
        return mapper.map(account).forCampus(FortyTwoProfile.LISBOA_CAMPUS_ID);
    }

    @SafeVarargs
    private static Map<String, Object> account(String kind, boolean staff, Map<String, Object>... campusUsers) {
        return Map.of("id", 9, "login", "acc-" + kind, "displayname", "Someone", "kind", kind, "staff?", staff,
            "campus", List.of(Map.of("id", 38, "name", "Lisboa"), Map.of("id", 58, "name", "Porto")),
            "campus_users", List.of(campusUsers));
    }

    @Test
    void toleratesMissingOptionalFields() {
        FortyTwoProfile p = mapper.map(Map.of("id", 7, "login", "minimal", "displayname", " "));

        assertThat(p.displayName()).isEqualTo("minimal");   // blank display name falls back to the login
        assertThat(p.avatarUrl()).isNull();
        assertThat(p.poolYear()).isNull();
        assertThat(p.campusNames()).isEmpty();
        assertThat(p.cursusSlugs()).isEmpty();
    }

    /** E28-S02 (ft_active): a cursus not ended and not blackholed; staff count; no cursus: unknown. */
    @Test
    void aCursusStillRunningMakesThemActive() {
        java.time.Instant now = java.time.Instant.parse("2026-12-01T12:00:00Z");
        Map<String, Object> ended = Map.of("end_at", "2025-06-30T00:00:00.000Z");
        Map<String, Object> blackholed = new java.util.HashMap<>(Map.of("blackholed_at", "2026-11-01T00:00:00.000Z"));
        blackholed.put("end_at", null);
        Map<String, Object> running = new java.util.HashMap<>(Map.of("blackholed_at", "2027-03-01T00:00:00.000Z"));
        running.put("end_at", null);
        org.assertj.core.api.Assertions.assertThat(FortyTwoProfileMapper.active(List.of(ended, blackholed), false, now)).isFalse();
        org.assertj.core.api.Assertions.assertThat(FortyTwoProfileMapper.active(List.of(ended, running), false, now)).isTrue();
        org.assertj.core.api.Assertions.assertThat(FortyTwoProfileMapper.active(List.of(ended), true, now)).isTrue();   // staff
        org.assertj.core.api.Assertions.assertThat(FortyTwoProfileMapper.active(List.of(), false, now)).isNull();
        org.assertj.core.api.Assertions.assertThat(FortyTwoProfileMapper.active(null, false, now)).isNull();
    }
}
