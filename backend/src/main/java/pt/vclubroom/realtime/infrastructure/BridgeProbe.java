package pt.vclubroom.realtime.infrastructure;

import java.util.Map;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.realtime.api.RealtimePublisher;
import pt.vclubroom.shared.outbox.BridgeEvent;
import pt.vclubroom.shared.outbox.OutboxWriter;
import tools.jackson.databind.ObjectMapper;

/**
 * The outbox's smoke test (E61-S03), Java's half: the Rust backend raises probe.ping (POST /api/v2-probe/events);
 * this pushes it to /topic/probe and answers with probe.pong, which the Rust service pushes to the same topic. An
 * administrator watching it sees both, which proves both directions and both realtime paths. Goes with E61-S12.
 */
@Component
class BridgeProbe {

    static final String TOPIC = "/topic/probe";

    private final RealtimePublisher realtime;
    private final OutboxWriter outbox;
    private final ObjectMapper json;

    BridgeProbe(RealtimePublisher realtime, OutboxWriter outbox, ObjectMapper json) {
        this.realtime = realtime;
        this.outbox = outbox;
        this.json = json;
    }

    @ApplicationModuleListener
    void on(BridgeEvent event) {
        if (!"probe.ping".equals(event.kind())) {
            return;
        }
        String nonce = json.readTree(event.payload()).path("nonce").asText();
        realtime.toTopic(TOPIC, "probe.ping", Map.of("nonce", nonce, "from", "java"));
        outbox.write(OutboxWriter.Target.RUST, "probe.pong", Map.of("nonce", nonce));
    }
}
