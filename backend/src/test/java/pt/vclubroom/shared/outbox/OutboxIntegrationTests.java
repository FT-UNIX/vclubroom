package pt.vclubroom.shared.outbox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.awaitility.Awaitility;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.transaction.IllegalTransactionStateException;
import org.springframework.transaction.support.TransactionTemplate;
import pt.vclubroom.TestcontainersConfiguration;

/**
 * The outbox between the backends (E61-S03), Java's side: rows the Rust backend writes for Java become BridgeEvents
 * for Modulith listeners, and OutboxWriter writes rows for Rust. The probe goes round: a probe.ping from "Rust" comes
 * back as a probe.pong for Rust.
 */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class OutboxIntegrationTests {

    @Autowired
    NamedParameterJdbcTemplate jdbc;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    OutboxWriter writer;

    private UUID rowForJava(String kind, String payload) {
        UUID id = UUID.randomUUID();
        jdbc.update("insert into outbox.messages (id, target, kind, payload) values (:id, 'java', :kind, cast(:payload as jsonb))",
            new MapSqlParameterSource("id", id).addValue("kind", kind).addValue("payload", payload));
        return id;
    }

    private Map<String, Object> row(UUID id) {
        return jdbc.queryForMap("select attempts, delivered_at, dead_at from outbox.messages where id = :id",
            new MapSqlParameterSource("id", id));
    }

    @Test
    void aProbeFromRustReachesAJavaListenerWhichAnswersRust() {
        String nonce = "n-" + UUID.randomUUID();
        UUID ping = rowForJava("probe.ping", "{\"nonce\": \"" + nonce + "\"}");
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() -> {
            List<String> pongs = jdbc.queryForList(
                "select payload->>'nonce' from outbox.messages where target = 'rust' and kind = 'probe.pong' and payload->>'nonce' = :nonce",
                new MapSqlParameterSource("nonce", nonce), String.class);
            assertThat(pongs).containsExactly(nonce);
        });
        Map<String, Object> delivered = row(ping);
        assertThat(delivered.get("delivered_at")).isNotNull();
        assertThat(delivered.get("attempts")).isEqualTo(1);
    }

    @Test
    void kindsNobodyListensToAreDeliveredAndIgnored() {
        UUID id = rowForJava("nobody.listens", "{}");
        Awaitility.await().atMost(Duration.ofSeconds(15)).until(() -> row(id).get("delivered_at") != null);
        assertThat(row(id).get("dead_at")).isNull();
    }

    @Test
    void rowsForRustAreLeftAlone() {
        UUID id = UUID.randomUUID();
        jdbc.update("insert into outbox.messages (id, target, kind, payload) values (:id, 'rust', 'probe.pong', '{}')",
            new MapSqlParameterSource("id", id));
        Awaitility.await().during(Duration.ofSeconds(3)).atMost(Duration.ofSeconds(5)).until(() -> row(id).get("delivered_at") == null);
    }

    @Test
    void theWriterNeedsATransactionAndWritesForRust() {
        assertThatThrownBy(() -> writer.write(OutboxWriter.Target.RUST, "test.kind", Map.of("a", 1))).isInstanceOf(IllegalTransactionStateException.class);
        UUID id = tx.execute(status -> writer.write(OutboxWriter.Target.RUST, "test.kind", Map.of("a", 1)));
        Map<String, Object> written = jdbc.queryForMap("select target, kind, payload->>'a' as a from outbox.messages where id = :id",
            new MapSqlParameterSource("id", id));
        assertThat(written).containsEntry("target", "rust").containsEntry("kind", "test.kind").containsEntry("a", "1");
    }

    @Test
    void backoffMatchesTheRustConsumers() {
        assertThat(OutboxPoller.backoff(1)).isEqualTo(Duration.ofSeconds(2));
        assertThat(OutboxPoller.backoff(3)).isEqualTo(Duration.ofSeconds(8));
        assertThat(OutboxPoller.backoff(50)).isEqualTo(Duration.ofMinutes(10));
    }
}
