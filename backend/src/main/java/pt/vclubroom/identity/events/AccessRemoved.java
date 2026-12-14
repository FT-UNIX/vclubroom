package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * #1399 (DE-1): everything that let anyone into this account was removed. {@code tokens} personal access tokens that
 * still worked and the apps that had access ({@code apps}, by name) stopped working. Raised only when one of the two
 * isn't empty. {@code cause}: RESET (they reset their password), RESTORED (an admin restored their access), LOGIN_LINK
 * (they logged in with a one-time login link), CHANGED (they changed their password and chose to).
 */
public record AccessRemoved(UUID userId, String cause, int tokens, List<String> apps, boolean calendarLinkRemoved, Instant at) {
}
