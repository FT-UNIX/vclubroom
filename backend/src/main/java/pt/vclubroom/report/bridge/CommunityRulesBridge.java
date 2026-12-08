package pt.vclubroom.report.bridge;

import org.springframework.context.ApplicationEventPublisher;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.report.events.CommunityRulesPublished;
import pt.vclubroom.shared.outbox.BridgeEvent;
import tools.jackson.databind.ObjectMapper;

/**
 * The community rules moved to the Rust backend (E61-S06, backend-rs/crates/areas/moderation). Publishing still has a
 * listener here: notification's notice to everyone. Rust raises it in the outbox, and this turns the row back into the
 * Spring event the listener takes: the payload is the record's JSON.
 *
 * <p>Stays, with report/events, when Java's community rules code is deleted, until notification moves too.
 */
@Component
class CommunityRulesBridge {

    static final String PUBLISHED = "moderation.community_rules_published";

    private final ApplicationEventPublisher events;
    private final ObjectMapper json;

    CommunityRulesBridge(ApplicationEventPublisher events, ObjectMapper json) {
        this.events = events;
        this.json = json;
    }

    @ApplicationModuleListener
    void on(BridgeEvent event) {
        if (PUBLISHED.equals(event.kind())) {
            events.publishEvent(json.readValue(event.payload(), CommunityRulesPublished.class));
        }
    }
}
