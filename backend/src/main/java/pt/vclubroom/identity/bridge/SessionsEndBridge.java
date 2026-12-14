package pt.vclubroom.identity.bridge;

import tools.jackson.databind.ObjectMapper;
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

    static final String SESSIONS_END = "identity.sessions_end";

    private final SessionRevocationService sessions;
    private final ObjectMapper json;

    SessionsEndBridge(SessionRevocationService sessions, ObjectMapper json) {
        this.sessions = sessions;
        this.json = json;
    }

    @ApplicationModuleListener
    void on(BridgeEvent event) {
        if (SESSIONS_END.equals(event.kind())) {
            sessions.revokeAll(UUID.fromString(json.readTree(event.payload()).get("userId").asText()));
        }
    }
}
