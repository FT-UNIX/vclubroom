package pt.vclubroom.shared.outbox;

import java.util.UUID;

/**
 * An event the Rust backend raised for this one (E61-S03), as OutboxPoller publishes it: listen with
 * {@code @ApplicationModuleListener} and look at the kind. The payload is the row's JSON text.
 *
 * <p>Delivery is at least once and in no particular order: a listener makes a repeat a no-op (the id is the row's,
 * the same on every delivery) and never relies on arrival order.
 */
public record BridgeEvent(UUID id, String kind, String payload) {
}
