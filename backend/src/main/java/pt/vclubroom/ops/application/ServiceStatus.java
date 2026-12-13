package pt.vclubroom.ops.application;

import java.time.Instant;

/**
 * One service on the public status page (E19-S02): "storage", "Pictures and files", operational. Since E61-S14, served by
 * the Rust backend with the status page's rows: their group ("clubroom" or "outside"; null for the entries from before),
 * a sentence on what people will notice (null when there's nothing to say), and when the row was really checked. This
 * Java answer keeps the entries from before and fills those three as null.
 */
public record ServiceStatus(String id, String name, String group, ServiceState status, String reason, Instant checkedAt) {

    public ServiceStatus(String id, String name, ServiceState status) {
        this(id, name, null, status, null, null);
    }
}
