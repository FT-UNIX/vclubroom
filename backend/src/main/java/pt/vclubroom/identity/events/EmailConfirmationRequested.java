package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/** #1338 (AE-1): a link to confirm `email` for this account; the EMAIL_CONFIRMATION_LINK email carries it. */
public record EmailConfirmationRequested(UUID userId, String email, String token, Instant expiresAt) {
}
