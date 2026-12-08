package pt.vclubroom.report.bridge;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.List;
import java.util.UUID;
import org.awaitility.Awaitility;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.application.UserProvisioningService;
import pt.vclubroom.identity.domain.FortyTwoProfile;
import pt.vclubroom.TestRequests;

/** The community rules in Rust, the notice here (E61-S06): new rules Rust publishes reach notification's listener. */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class CommunityRulesBridgeIntegrationTests {

    @Autowired
    NamedParameterJdbcTemplate jdbc;

    @Autowired
    UserProvisioningService provisioning;

    @Test
    void rulesRustPublishesAreToldToEveryone() {
        String login = "rb" + TestRequests.suffix().replaceAll("[^a-z0-9]", "");
        UUID ana = provisioning.provisionFromFortyTwo(new FortyTwoProfile(System.nanoTime(), login, null, "Rules " + login, null, 2024,
            "march", false, false, List.of("Lisboa"), List.of())).id();
        int version = 100_000 + (int) (Math.random() * 100_000);
        jdbc.update("insert into outbox.messages (id, target, kind, payload) values (:id, 'java', :kind, cast(:payload as jsonb))",
            new MapSqlParameterSource("id", UUID.randomUUID()).addValue("kind", CommunityRulesBridge.PUBLISHED)
                .addValue("payload", "{\"version\":%d,\"note\":\"Kinder.\",\"tellEveryone\":true}".formatted(version)));
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() -> {
            List<String> bodies = jdbc.queryForList(
                "select body from notification.notifications where recipient_id = :ana and dedup_key = :key",
                new MapSqlParameterSource("ana", ana).addValue("key", "COMMUNITY_RULES_UPDATED:" + version), String.class);
            assertThat(bodies).containsExactly("What changed: Kinder.");
        });
    }
}
