package pt.vclubroom.ops.infrastructure;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import pt.vclubroom.TestcontainersConfiguration;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Java's heartbeat (E61-S14): the JSON the Rust status reads (backend-rs/crates/platform/src/heartbeat.rs, whose test
 * java_s_beat_parses holds the same shape), written to Redis and removed on a graceful stop.
 */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class JavaHeartbeatIntegrationTests {

    @Autowired
    JavaHeartbeat heartbeat;

    @Autowired
    StringRedisTemplate redis;

    @Autowired
    ObjectMapper json;

    @Test
    void itBeatsInTheRustBackendsShapeAndForgetsOnTheWayOut() throws Exception {
        heartbeat.beat();
        String key = JavaHeartbeat.KEY + heartbeat.instance();
        JsonNode beat = json.readTree(redis.opsForValue().get(key));
        assertThat(beat.get("roles").get(0).asString()).isEqualTo("java");
        assertThat(beat.get("version").asString()).isNotBlank();
        assertThat(Instant.parse(beat.get("startedAt").asString())).isBeforeOrEqualTo(Instant.parse(beat.get("beatAt").asString()));
        assertThat(beat.get("signals").has("storageReachable")).isTrue();
        assertThat(beat.get("signals").get("storageReachable").asBoolean()).isFalse();   // the tests have no SeaweedFS
        assertThat(beat.get("signals").has("openConnections")).isTrue();
        assertThat(beat.get("signals").has("oldestPendingEventSeconds")).isTrue();
        assertThat(redis.getExpire(key)).isBetween(100L, 120L);
        assertThat(redis.opsForZSet().score(JavaHeartbeat.INDEX, heartbeat.instance())).isNotNull();

        heartbeat.forget();
        assertThat(redis.hasKey(key)).isFalse();
        assertThat(redis.opsForZSet().score(JavaHeartbeat.INDEX, heartbeat.instance())).isNull();
    }
}
