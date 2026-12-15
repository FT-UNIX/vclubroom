package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/**
 * #1338 (AE-2): someone tried to use an address that's already another account's. Its owner is told by email; the
 * person who tried sees "Check your inbox" all the same, so nobody learns who has an account.
 */
public record EmailAddressInUse(UUID ownerId, Instant at) {
}
