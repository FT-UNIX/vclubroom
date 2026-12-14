package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/** #1165 (AW-3): ten wrong passwords paused password logins for this account; its owner hears once per pause. */
public record LoginPaused(UUID userId, boolean twoFactorOn, Instant at) {
}
