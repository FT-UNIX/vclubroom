package pt.vclubroom.membership.events;

import java.time.Instant;
import java.util.Set;
import java.util.UUID;

/** #1367 (R2C-7): a role's permissions changed; holderIds are the active members who hold it, so each is told. */
public record RolePermissionsChanged(UUID clubId, UUID roleId, Set<UUID> holderIds, UUID by, Instant occurredAt) {
}
