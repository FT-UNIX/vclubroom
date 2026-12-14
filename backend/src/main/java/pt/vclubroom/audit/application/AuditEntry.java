package pt.vclubroom.audit.application;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;

/**
 * One entry of the audit log, as Admin › Audit log shows it (E35-S02). actorId only: identity records into the log, so
 * the log can't ask identity for names (the page looks them up).
 */
public record AuditEntry(UUID id, Instant at, UUID actorId, String action, String targetType, String targetId,
                         String targetLabel, Map<String, Object> details, String actorLabel) {

    /** #1603: the actor of what Clubroom did itself (a one-off migration), which no person is. */
    public static final UUID SETUP_ACTOR = new UUID(0, 0);

    /** #1603 (the code review): the name the log shows for an actor that isn't a person; null for people (looked up). */
    public static String labelOf(UUID actorId) {
        return SETUP_ACTOR.equals(actorId) ? "Clubroom setup" : null;
    }

    public AuditEntry(UUID id, Instant at, UUID actorId, String action, String targetType, String targetId,
                      String targetLabel, Map<String, Object> details) {
        this(id, at, actorId, action, targetType, targetId, targetLabel, details, labelOf(actorId));
    }
}
