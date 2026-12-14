package pt.vclubroom.identity.bridge;

import org.springframework.context.ApplicationEventPublisher;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.events.AccountDisabled;
import pt.vclubroom.identity.events.UserBlocked;
import pt.vclubroom.shared.outbox.BridgeEvent;
import pt.vclubroom.shared.outbox.OutboxWriter;

/**
 * #1215 (MO-4): a disabled account reaches the Rust areas (identity.account_disabled): the forum removes their posts
 * when asked, and the calendar hands the events they host to their clubs' owners. #597 A: a block made in Rust comes
 * back as {@code identity.user_blocked}, raised as {@link UserBlocked} so social's friends and follows still end.
 */
@Component
class IdentityBridge {

    static final String ACCOUNT_DISABLED = "identity.account_disabled";
    static final String USER_BLOCKED = "identity.user_blocked";

    private final OutboxWriter outbox;
    private final ApplicationEventPublisher events;
    private final tools.jackson.databind.ObjectMapper json;

    IdentityBridge(OutboxWriter outbox, ApplicationEventPublisher events, tools.jackson.databind.ObjectMapper json) {
        this.outbox = outbox;
        this.events = events;
        this.json = json;
    }

    @ApplicationModuleListener
    void on(BridgeEvent event) {
        if (USER_BLOCKED.equals(event.kind())) {
            events.publishEvent(json.readValue(event.payload(), UserBlocked.class));
        }
    }

    @ApplicationModuleListener
    void on(AccountDisabled e) {
        outbox.write(OutboxWriter.Target.RUST, ACCOUNT_DISABLED, e);
    }
}
