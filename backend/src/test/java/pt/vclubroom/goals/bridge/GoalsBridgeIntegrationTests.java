package pt.vclubroom.goals.bridge;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.awaitility.Awaitility;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.membership.events.MemberLeft;

/**
 * Goals in Rust, their listeners here (E61-S06): an event Rust raises in the outbox reaches Java's listener as the
 * Spring event it always took; someone leaving a club is told to Rust.
 */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class GoalsBridgeIntegrationTests {

    @Autowired
    NamedParameterJdbcTemplate jdbc;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    ApplicationEventPublisher events;

    @Test
    void aReminderFromRustBecomesANotification() {
        UUID person = UUID.randomUUID();
        UUID item = UUID.randomUUID();
        String payload = """
            {"clubId":"%s","clubSlug":"dune-club","goalId":"%s","goalTitle":"Read Dune","itemId":"%s","itemTitle":"Part 1",
             "dueOn":"2026-12-11","recipients":["%s"]}""".formatted(UUID.randomUUID(), UUID.randomUUID(), item, person);
        jdbc.update("insert into outbox.messages (id, target, kind, payload) values (:id, 'java', :kind, cast(:payload as jsonb))",
            new MapSqlParameterSource("id", UUID.randomUUID()).addValue("kind", GoalsBridge.ITEM_DUE_SOON).addValue("payload", payload));
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() -> {
            List<String> titles = jdbc.queryForList(
                "select title from notification.notifications where recipient_id = :p and dedup_key = :key",
                new MapSqlParameterSource("p", person).addValue("key", "GOAL_DUE_SOON:" + item), String.class);
            assertThat(titles).containsExactly("Part 1 is due tomorrow");
        });
    }

    @Test
    void someoneLeavingAClubIsToldToRust() {
        UUID club = UUID.randomUUID();
        UUID person = UUID.randomUUID();
        tx.executeWithoutResult(s -> events.publishEvent(new MemberLeft(club, person, UUID.randomUUID(), "LEFT", person, Instant.now())));
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() -> {
            List<String> rows = jdbc.queryForList("""
                select payload->>'userId' from outbox.messages
                where target = 'rust' and kind = :kind and payload->>'clubId' = :club""",
                new MapSqlParameterSource("kind", GoalsBridge.MEMBER_LEFT).addValue("club", club.toString()), String.class);
            assertThat(rows).containsExactly(person.toString());
        });
    }
}
