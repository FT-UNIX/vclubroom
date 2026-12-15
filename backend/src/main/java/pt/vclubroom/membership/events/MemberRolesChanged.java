package pt.vclubroom.membership.events;

import java.time.Instant;
import java.util.Set;
import java.util.UUID;

/** A member's roles were replaced (E13-S02). A permission cache would evict (club, user) here. */
public record MemberRolesChanged(UUID clubId, UUID userId, Set<UUID> roleIds, UUID by, Instant occurredAt,
                                 java.util.List<String> gained, java.util.List<String> lost) {

    /**
     * #1070 (LM-4): the names of the roles gained and lost, in the club's order, for "You're now a Moderator in Robot
     * Lab": carried here, since a deleted role's name is gone by the time anyone listens.
     */
    public MemberRolesChanged(UUID clubId, UUID userId, Set<UUID> roleIds, UUID by, Instant occurredAt) {
        this(clubId, userId, roleIds, by, occurredAt, java.util.List.of(), java.util.List.of());
    }
}
