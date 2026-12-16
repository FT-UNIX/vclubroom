package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * #1236 RD-5 (AN-3), #1610 (U-321): "Clubroom has been updated" shows once to accounts made before 1.5 first started, until its
 * Dismiss; never before that moment or to newer accounts. And #1603's one-off migration.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class UpdateCardIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    pt.vclubroom.identity.application.ReleaseStarts releases;

    @Autowired
    JdbcTemplate jdbc;

    @AfterEach
    void noRelease() {
        started(null);
    }

    /** As if 1.5 had first started then (null: not yet). */
    private void started(Instant at) {
        jdbc.update("delete from identity.release_starts where release = '1.5'");
        if (at != null) {
            jdbc.update("insert into identity.release_starts (release, first_started_at) values ('1.5', ?)", java.sql.Timestamp.from(at));
        }
        ((java.util.Map<?, ?>) ReflectionTestUtils.getField(releases, "known")).clear();
    }

    private User account(Instant created) {
        String login = "uc-" + TestRequests.suffix();
        return users.save(User.createLocal(login, "Una", login + "@example.test", "{noop}x", PlatformRole.USER, created));
    }

    @Test
    void theUpdateCardShowsOnceToAccountsFromBeforeTheRelease() throws Exception {
        Instant release = Instant.now().minus(Duration.ofHours(1));
        User older = account(release.minus(Duration.ofDays(30)));
        User newer = account(Instant.now());
        mvc.perform(get("/api/me").with(user(older.id(), false))).andExpect(jsonPath("$.updateCardDue").value(false));   // not yet

        started(Instant.now().plus(Duration.ofHours(1)));                              // FP-1: a moment still ahead
        mvc.perform(get("/api/me").with(user(older.id(), false))).andExpect(jsonPath("$.updateCardDue").value(false));
        started(release);
        mvc.perform(get("/api/me").with(user(older.id(), false))).andExpect(jsonPath("$.updateCardDue").value(true));
        mvc.perform(get("/api/me").with(user(newer.id(), false))).andExpect(jsonPath("$.updateCardDue").value(false));
        for (int i = 0; i < 2; i++) {                                                   // dismissing again changes nothing
            mvc.perform(post("/api/me/update-card/dismiss").with(user(older.id(), false)).with(xsrf(mvc)))
                .andExpect(status().isNoContent());
        }
        mvc.perform(get("/api/me").with(user(older.id(), false))).andExpect(jsonPath("$.updateCardDue").value(false));
    }

    /** The code review on #1607: a malformed value stops the backend at startup, in words; blank means none. */
    @Test
    void aMalformedCutoverStopsTheStartInWords() {
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> pt.vclubroom.shared.config.Cutover.parse("next friday"))
            .isInstanceOf(IllegalStateException.class)
            .hasMessage("CLUBROOM_CUTOVER_AT must be an instant like 2026-12-20T10:00:00Z, not \"next friday\"");
        assertThat(pt.vclubroom.shared.config.Cutover.parse("  ")).isNull();
        assertThat(pt.vclubroom.shared.config.Cutover.parse(" 2026-12-20T10:00:00Z ")).isEqualTo(Instant.parse("2026-12-20T10:00:00Z"));
    }

    /** #1603 (owner): admins disabled before U-242 become members, disabled as admins, with a "Clubroom setup" entry. */
    @Test
    void theOneOffMigrationMakesDisabledAdminsMembers() throws Exception {
        String login = "olddis-" + TestRequests.suffix();
        UUID id = users.save(User.createLocal(login, "Old Admin", login + "@example.test", "{noop}x", PlatformRole.ADMIN,
            Instant.now())).id();
        jdbc.update("update identity.users set status = 'DISABLED', disabled_as_admin = false where id = ?", id);
        String sql = new String(java.util.Objects.requireNonNull(getClass().getResourceAsStream(
            "/db/migration/identity/V202612170900__identity_disabled_admins_are_members.sql")).readAllBytes(),
            java.nio.charset.StandardCharsets.UTF_8);
        jdbc.execute(sql);
        assertThat(jdbc.queryForObject("select platform_role || '|' || disabled_as_admin from identity.users where id = ?",
            String.class, id)).isEqualTo("USER|true");
        assertThat(jdbc.queryForObject("""
            select actor_id::text || '|' || action || '|' || (details ->> 'withDisable') from audit.entries where target_id = ?""",
            String.class, id.toString())).isEqualTo("00000000-0000-0000-0000-000000000000|ADMIN_REMOVED|true");
        mvc.perform(get("/api/admin/audit").param("target", id.toString()).with(user(UUID.randomUUID(), true)))   // named
            .andExpect(jsonPath("$.items[0].actorLabel").value("Clubroom setup"));
    }
}
