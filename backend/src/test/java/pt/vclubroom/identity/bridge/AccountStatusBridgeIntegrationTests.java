package pt.vclubroom.identity.bridge;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.awaitility.Awaitility;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.domain.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * #597 B1a: an account an admin disables or enables in Rust (its admin users routes) reaches Java's modules through the
 * outbox, raised as AccountDisabled / AccountEnabled: membership keeps its disabled-accounts row as before, and the
 * disable goes on to Rust's posts and calendar as before. The payloads are the ones Rust writes.
 */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class AccountStatusBridgeIntegrationTests {

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    UserRepository users;

    private void fromRust(String kind, String payload) {
        jdbc.update("insert into outbox.messages (id, target, kind, payload) values (?, 'java', ?, cast(? as jsonb))",
            UUID.randomUUID(), kind, payload);
    }

    private int disabledRows(UUID user) {
        return jdbc.queryForObject("select count(*) from membership.disabled_accounts where user_id = ?", Integer.class, user);
    }

    @Test
    void aDisableAndAnEnableFromRustReachJavasModules() {
        UUID me = users.save(User.createLocal("brg-" + TestRequests.suffix(), "Bri", null, "{noop}x", PlatformRole.USER,
            Instant.now())).id();
        UUID admin = UUID.randomUUID();
        fromRust("identity.account_disabled", "{\"userId\":\"" + me + "\",\"by\":\"" + admin
            + "\",\"at\":\"2026-12-14T20:00:00.123456Z\",\"removePostsSince\":\"2026-12-13T20:00:00.123456Z\"}");
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() -> {
            assertThat(disabledRows(me)).isEqualTo(1);
            assertThat(jdbc.queryForObject("select count(*) from outbox.messages where target = 'rust' and kind = 'identity.account_disabled'"
                + " and payload->>'userId' = ? and payload->>'removePostsSince' is not null", Integer.class, me.toString())).isEqualTo(1);
        });

        fromRust("identity.account_enabled", "{\"userId\":\"" + me + "\",\"by\":\"" + admin + "\",\"at\":\"2026-12-14T20:05:00Z\"}");
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() -> assertThat(disabledRows(me)).isZero());
    }
}
