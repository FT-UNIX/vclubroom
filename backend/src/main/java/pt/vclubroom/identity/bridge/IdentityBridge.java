package pt.vclubroom.identity.bridge;

import org.springframework.context.ApplicationEventPublisher;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.events.AccountDisabled;
import pt.vclubroom.shared.outbox.BridgeEvent;
import pt.vclubroom.shared.outbox.OutboxWriter;

/**
 * #1215 (MO-4): a disabled account reaches the Rust areas (identity.account_disabled): the forum removes their posts
 * when asked, and the calendar hands the events they host to their clubs' owners.
 * #597 B1a: an account an admin disables or enables in Rust comes back as {@code identity.account_disabled} /
 * {@code identity.account_enabled}, raised as {@link AccountDisabled} / {@link AccountEnabled}: membership, chat and
 * community do as before, and the disable goes on to Rust's posts and calendar as before.
 */
@Component
class IdentityBridge {

    static final String ACCOUNT_DISABLED = "identity.account_disabled";
    static final String ACCOUNT_ENABLED = "identity.account_enabled";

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
        if (ACCOUNT_DISABLED.equals(event.kind())) {
            events.publishEvent(json.readValue(event.payload(), AccountDisabled.class));
        } else if (ACCOUNT_ENABLED.equals(event.kind())) {
            events.publishEvent(json.readValue(event.payload(), pt.vclubroom.identity.events.AccountEnabled.class));
        }
    }

    @ApplicationModuleListener
    void on(AccountDisabled e) {
        outbox.write(OutboxWriter.Target.RUST, ACCOUNT_DISABLED, e);
    }
}
