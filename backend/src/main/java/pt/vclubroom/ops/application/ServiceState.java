package pt.vclubroom.ops.application;

/**
 * How a part of the platform is doing, as the public status page says it (E19-S02). UPDATING (E61-S14): a deploy is
 * restarting it; only the Rust backend's status says it, and in this order of severity: DOWN, DEGRADED, UPDATING,
 * OPERATIONAL.
 */
public enum ServiceState {
    OPERATIONAL,
    UPDATING,
    DEGRADED,
    DOWN
}
