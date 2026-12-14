package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/**
 * R9A-10/11 (#1251): an admin changed what another admin can do, or made someone an admin. The other admins are told,
 * with the reason, so no admin change goes unseen.
 */
public record AdminRightsChanged(UUID actorId, UUID userId, Change change, String reason, Instant at) {

    /** No TWO_FACTOR_RESET: since #1525 no admin can reset another admin's two-factor login. An enable isn't told. */
    public enum Change { GRANTED, REMOVED, DISABLED }
}
