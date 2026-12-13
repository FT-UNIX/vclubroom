package pt.vclubroom.identity.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Duration;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;

import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.FortyTwoApp;
import pt.vclubroom.identity.events.FortyTwoAppRecovered;
import pt.vclubroom.identity.events.FortyTwoAppRefused;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/** #1363: Log in with 42's failures say why, and 42 refusing our app is noticed, shown and told to admins. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
@RecordApplicationEvents
class FortyTwoAppIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    FortyTwoApp app;

    @Autowired
    FortyTwoAppCheck probe;

    @Autowired
    UserRepository users;

    @Autowired
    UserDirectory directory;

    @Autowired
    StringRedisTemplate redis;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    ApplicationEvents events;

    @BeforeEach
    void forget() {
        redis.delete(java.util.List.of("fortytwo-app", "fortytwo-app:rejected-logins", "fortytwo-app:alerted"));
    }

    /** LG-1: a callback with no login under way (the session's gone) says expired, not a bare error. */
    @Test
    void aCallbackWithNoLoginUnderWayIsAnExpiredAttempt() throws Exception {
        mvc.perform(get("/login/oauth2/code/fortytwo").param("code", "x").param("state", "y"))
            .andExpect(status().is3xxRedirection()).andExpect(header().string("Location", "/login?error=expired"));
        mvc.perform(get("/login/oauth2/code/fortytwo").param("error", "access_denied").param("state", "y"))
            .andExpect(header().string("Location", "/login?error=expired"));     // nothing saved to match it against
    }

    /** LG-3, LG-6: three app_rejected logins in 5 minutes trip it; cancelled ones never count. */
    @Test
    void threeRefusedLoginsTripItAndAdminsAreToldOnce() {
        for (int i = 0; i < 5; i++) {
            probe.loginFailed("cancelled");
        }
        probe.loginFailed("app_rejected");
        probe.loginFailed("app_rejected");
        assertThat(app.status()).isEmpty();
        probe.loginFailed("app_rejected");
        assertThat(app.status()).get().extracting(FortyTwoApp.Status::state).isEqualTo(FortyTwoApp.State.REFUSED);
        probe.loginFailed("app_rejected");
        assertThat(events.stream(FortyTwoAppRefused.class)).hasSize(1);

        probe.record(FortyTwoApp.State.DOWN);
        probe.record(FortyTwoApp.State.REFUSED);                                 // within the hour: no second alert
        assertThat(events.stream(FortyTwoAppRefused.class)).hasSize(1);
    }

    /** LG-2, AC-15: admins get the locked notice at once; recovering rewrites its bell item, with no new email. */
    @Test
    void adminsAreToldAndTheBellItemSaysWhenItWasFixed() {
        String login = "ft-admin-" + System.nanoTime();
        users.save(User.createLocal(login, "Ada Admin", login + "@example.test", "{noop}x", PlatformRole.ADMIN, java.time.Instant.now()));
        probe.record(FortyTwoApp.State.WORKING);
        probe.record(FortyTwoApp.State.REFUSED);
        var since = app.status().orElseThrow().since();
        String key = "FORTY_TWO_APP_REJECTED:" + since;
        await().atMost(Duration.ofSeconds(10)).until(() -> count(key) > 0);
        assertThat(jdbc.queryForObject("""
            select bool_and(n.title = '42 is refusing Clubroom''s app' and n.body like 'Since __:__, nobody can log in with 42%'
                            and n.link = '/admin/settings#forty-two-app' and n.email_requested)
            from notification.notifications n where n.dedup_key = ?""", Boolean.class, key)).isTrue();
        assertThat(count(key)).isEqualTo(directory.adminIds().size());

        probe.record(FortyTwoApp.State.WORKING);
        assertThat(events.stream(FortyTwoAppRecovered.class)).singleElement()
            .satisfies(e -> assertThat(e.refusedSince()).isEqualTo(since));
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select bool_and(body like 'Fixed at __:__.') from notification.notifications where dedup_key = ?", Boolean.class, key));
    }

    private int count(String key) {
        return jdbc.queryForObject("select count(*) from notification.notifications where dedup_key = ?", Integer.class, key);
    }
}
