package pt.vclubroom.group;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import java.time.Duration;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.application.UserProvisioningService;
import pt.vclubroom.identity.domain.FortyTwoProfile;

/** Campus groups synced at every 42 login (E13-S04), through the real provisioning: created once, joined and left. */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class CampusGroupSyncIntegrationTests {

    @Autowired
    UserProvisioningService provisioning;

    @Autowired
    JdbcTemplate jdbc;

    private static FortyTwoProfile profile(long ftId, String login, String month, List<String> campuses, List<String> cursus, boolean alumni) {
        return new FortyTwoProfile(ftId, login, null, "A Student", null, 2025, month, alumni, false, campuses, cursus);
    }

    /** The synced campus groups this person is in, by slug. */
    private List<String> groupsOf(UUID userId) {
        return jdbc.queryForList("""
            select g.slug from groups.group_members m join groups.groups g on g.id = m.group_id
            where m.user_id = ? and g.source = 'SYNCED' order by g.slug""", String.class, userId);
    }

    @Test
    void aLoginPutsTheStudentInTheGroupsOfTheirProfileAndTheNextOneFollowsChanges() {
        long ftId = System.nanoTime();
        String login = "sync-" + TestRequests.suffix();
        UUID id = provisioning.provisionFromFortyTwo(profile(ftId, login, "september", List.of("Lisboa"), List.of("42cursus"), false)).id();
        await().atMost(Duration.ofSeconds(10)).until(() -> groupsOf(id).size() == 3);
        assertThat(groupsOf(id)).containsExactly("campus-lisboa", "cursus-42cursus", "pool-2025-september");
        assertThat(jdbc.queryForObject("select name from groups.groups where slug = 'pool-2025-september'", String.class))
            .isEqualTo("Pool September 2025");

        provisioning.provisionFromFortyTwo(profile(ftId, login, "september", List.of("Lisboa", "Porto"), List.of("42cursus"), true));
        await().atMost(Duration.ofSeconds(10)).until(() -> groupsOf(id).size() == 5);
        assertThat(groupsOf(id)).containsExactly("alumni", "campus-lisboa", "campus-porto", "cursus-42cursus", "pool-2025-september");

        provisioning.provisionFromFortyTwo(new FortyTwoProfile(ftId, login, null, "A Student", null, 2025, "september", true,
            false, List.of("Porto"), List.of(), null, 58L));                                // moved campus: a known one (F401-1)
        await().atMost(Duration.ofSeconds(10)).until(() -> groupsOf(id).size() == 1);
        assertThat(groupsOf(id)).containsExactly("campus-porto");                  // #1323: Lisboa's groups are Lisboa's
    }

    /**
     * #1323 (F401-1): 42 sending no primary campus keeps the groups, Staff and Alumni facts as they were, and tells admins
     * in the audit log; only a known campus outside 42 Lisboa takes them away.
     */
    @Test
    void anUnknownCampusKeepsWhatTheyHadAndOnlyAKnownOtherCampusTakesItAway() throws Exception {
        long ftId = System.nanoTime();
        String login = "nocampus-" + TestRequests.suffix();
        UUID id = provisioning.provisionFromFortyTwo(staffAndAlumni(ftId, login, 38L)).id();
        await().atMost(Duration.ofSeconds(10)).until(() -> groupsOf(id).size() == 4);
        List<String> before = groupsOf(id);
        assertThat(before).containsExactly("alumni", "campus-lisboa", "cursus-42cursus", "pool-2025-september");

        provisioning.provisionFromFortyTwo(staffAndAlumni(ftId, login, null));                // no is_primary entry
        Thread.sleep(1000);
        assertThat(groupsOf(id)).isEqualTo(before);
        assertThat(jdbc.queryForObject("select ft_staff and ft_alumni and ft_campus_id = 38 from identity.users where id = ?",
            Boolean.class, id)).isTrue();
        assertThat(jdbc.queryForObject("""
            select details ->> 'summary' from audit.entries where action = 'FORTY_TWO_NO_PRIMARY_CAMPUS' and target_id = ?""",
            String.class, id.toString())).isEqualTo("42 sent no primary campus for @" + login + "; kept their groups and labels.");

        provisioning.provisionFromFortyTwo(staffAndAlumni(ftId, login, 58L));                 // known, and not Lisboa
        await().atMost(Duration.ofSeconds(10)).until(() -> groupsOf(id).size() == 1);
        assertThat(groupsOf(id)).containsExactly("campus-porto");
        assertThat(jdbc.queryForObject("select not ft_staff and not ft_alumni and ft_campus_id = 58 from identity.users where id = ?",
            Boolean.class, id)).isTrue();
    }

    private static FortyTwoProfile staffAndAlumni(long ftId, String login, Long campusId) {
        List<String> campus = campusId == null ? List.of("Lisboa", "Porto") : campusId == 38L ? List.of("Lisboa") : List.of("Porto");
        return new FortyTwoProfile(ftId, login, null, "Sam Staff", null, 2025, "september", true, true, campus,
            List.of("42cursus"), true, campusId);
    }

    /** #1323 (G-2, FD-13b): a student from another campus joins only their campus's group, and is neither staff nor alumni. */
    @Test
    void aPortoStudentJoinsCampusPortoOnly() {
        UUID id = provisioning.provisionFromFortyTwo(new FortyTwoProfile(System.nanoTime(), "porto-" + TestRequests.suffix(), null,
            "A Student", null, 2025, "september", true, true, List.of("Porto"), List.of("42cursus"), true, 58L)).id();
        await().atMost(Duration.ofSeconds(10)).until(() -> groupsOf(id).size() == 1);
        assertThat(groupsOf(id)).containsExactly("campus-porto");
        assertThat(jdbc.queryForObject("select not ft_staff and not ft_alumni and ft_campus_id = 58 from identity.users where id = ?",
            Boolean.class, id)).isTrue();
    }

    @Test
    void groupsAreSharedAndManualOnesAreLeftAlone() {
        jdbc.update("""
            insert into groups.groups (id, scope, name, slug, source, created_at) values (gen_random_uuid(), 'CAMPUS', 'Tutors', ?, 'MANUAL', now())
            on conflict do nothing""", "cursus-tutors");                                 // a manual group with a synced-looking slug
        UUID ada = provisioning.provisionFromFortyTwo(profile(System.nanoTime(), "ada-" + TestRequests.suffix(), "march",
            List.of("Lisboa"), List.of("tutors"), false)).id();
        UUID bob = provisioning.provisionFromFortyTwo(profile(System.nanoTime(), "bob-" + TestRequests.suffix(), "march",
            List.of("Lisboa"), List.of(), false)).id();

        await().atMost(Duration.ofSeconds(10)).until(() -> groupsOf(ada).size() == 2 && groupsOf(bob).size() == 2);
        assertThat(groupsOf(ada)).containsExactly("campus-lisboa", "pool-2025-march");      // not the manual "cursus-tutors"
        assertThat(jdbc.queryForObject("select count(*) from groups.groups where slug = 'campus-lisboa'", Integer.class)).isOne();
        assertThat(jdbc.queryForObject("""
            select count(*) from groups.group_members m join groups.groups g on g.id = m.group_id where g.slug = 'cursus-tutors'""",
            Integer.class)).isZero();
    }
}
