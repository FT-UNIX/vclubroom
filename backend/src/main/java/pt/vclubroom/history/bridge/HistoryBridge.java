package pt.vclubroom.history.bridge;

import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.club.events.ClubCreationRequested;
import pt.vclubroom.club.events.ClubRevived;
import pt.vclubroom.membership.events.OwnerAdded;
import pt.vclubroom.membership.events.OwnerRemoved;
import pt.vclubroom.membership.events.OwnerSteppedDown;
import pt.vclubroom.shared.outbox.OutboxWriter;

/**
 * History moved to the Rust backend (E61-S07, backend-rs/crates/areas/history): the timelines are built there from
 * these events while clubs and memberships are here. Each row's payload is the whole record. A club's approval reaches
 * Rust through discovery's bridge (club.approved) and its archival through calendar's (club.archived).
 *
 * <p>Stays when the rest of Java's history module is deleted, until those events are raised in Rust. The account
 * merge's step (HistoryMergeStep) moves with identity.
 */
@Component
class HistoryBridge {

    static final String CREATION_REQUESTED = "club.creation_requested";
    static final String REVIVED = "club.revived";
    static final String RESTORED = "club.restored";
    static final String OWNER_ADDED = "membership.owner_added";
    static final String OWNER_STEPPED_DOWN = "membership.owner_stepped_down";
    static final String OWNER_REMOVED = "membership.owner_removed";

    private final OutboxWriter outbox;

    HistoryBridge(OutboxWriter outbox) {
        this.outbox = outbox;
    }

    @ApplicationModuleListener
    void on(ClubCreationRequested e) {
        outbox.write(OutboxWriter.Target.RUST, CREATION_REQUESTED, e);
    }

    @ApplicationModuleListener
    void on(ClubRevived e) {
        outbox.write(OutboxWriter.Target.RUST, REVIVED, e);
    }

    @ApplicationModuleListener
    void on(pt.vclubroom.club.events.ClubRestored e) {
        outbox.write(OutboxWriter.Target.RUST, RESTORED, e);
    }

    @ApplicationModuleListener
    void on(OwnerAdded e) {
        outbox.write(OutboxWriter.Target.RUST, OWNER_ADDED, e);
    }

    @ApplicationModuleListener
    void on(OwnerSteppedDown e) {
        outbox.write(OutboxWriter.Target.RUST, OWNER_STEPPED_DOWN, e);
    }

    @ApplicationModuleListener
    void on(OwnerRemoved e) {
        outbox.write(OutboxWriter.Target.RUST, OWNER_REMOVED, e);
    }
}
