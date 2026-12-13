package pt.vclubroom.identity.bridge;

import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.events.AccountDisabled;
import pt.vclubroom.shared.outbox.OutboxWriter;

/**
 * #1215 (MO-4): a disabled account reaches the Rust areas (identity.account_disabled): the forum removes their posts
 * when asked, and the calendar hands the events they host to their clubs' owners.
 */
@Component
class IdentityBridge {

    static final String ACCOUNT_DISABLED = "identity.account_disabled";

    private final OutboxWriter outbox;

    IdentityBridge(OutboxWriter outbox) {
        this.outbox = outbox;
    }

    @ApplicationModuleListener
    void on(AccountDisabled e) {
        outbox.write(OutboxWriter.Target.RUST, ACCOUNT_DISABLED, e);
    }
}
