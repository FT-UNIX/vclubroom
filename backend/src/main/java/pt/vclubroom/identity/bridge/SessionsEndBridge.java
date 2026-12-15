package pt.vclubroom.identity.bridge;

import tools.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.UUID;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.application.SessionRevocationService;
import pt.vclubroom.shared.outbox.BridgeEvent;

/**
 * #1338: the server's break-glass two-factor reset (backend-rs setup.rs) signs the person out everywhere, as an
 * admin's reset does. Sessions are Spring Session's, kept here, so Rust asks through the outbox: identity.sessions_end,
 * {"userId": …}.
 */
@Component
class SessionsEndBridge {

    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(SessionsEndBridge.class);

    static final String SESSIONS_END = "identity.sessions_end";

    private final SessionRevocationService sessions;
    private final ObjectMapper json;

    SessionsEndBridge(SessionRevocationService sessions, ObjectMapper json) {
        this.sessions = sessions;
        this.json = json;
    }

    @ApplicationModuleListener
    void on(BridgeEvent event) {
        if (!SESSIONS_END.equals(event.kind())) {
            return;
        }
        UUID person;
        Instant before;
        try {
            var payload = json.readTree(event.payload());
            person = UUID.fromString(payload.path("userId").asText());
            before = Instant.parse(payload.path("before").asText());
        } catch (RuntimeException malformed) {                       // the code review: logged and dropped, never retried
            log.warn("identity.sessions_end {}: malformed payload, dropped", event.id(), malformed);
            return;
        }
        sessions.revokeSignedInBefore(person, before);
    }
}
