package pt.vclubroom.identity.application;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.events.AccessRemoved;

/**
 * #1399: when someone else may have had the account, what lets anyone in without the password stops at once: every
 * personal access token, and every app the person let in (OAuth access tokens are references, so their next use
 * fails). The person is told what stopped (DE-1, {@link AccessRemoved}) when anything did. Sessions are the caller's:
 * some keep the browser that asked.
 */
@Service
public class CredentialRevocation {

    /** Why: the notice's first words. */
    public enum Cause { RESET, RESTORED, LOGIN_LINK, CHANGED, ADMIN_RESET }   // ADMIN_RESET: an admin's temporary password

    private final AccessTokenService tokens;
    private final AuthorizedAppService apps;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    /** The calendar link, when the calendar module is there (module tests run identity alone). */
    private final org.springframework.beans.factory.ObjectProvider<pt.vclubroom.shared.security.CalendarLinkAccess> calendar;

    CredentialRevocation(AccessTokenService tokens, AuthorizedAppService apps, ApplicationEventPublisher events, Clock clock,
                         org.springframework.beans.factory.ObjectProvider<pt.vclubroom.shared.security.CalendarLinkAccess> calendar) {
        this.calendar = calendar;
        this.tokens = tokens;
        this.apps = apps;
        this.events = events;
        this.clock = clock;
    }

    /** What still lets someone in without the password: working tokens, apps with access, a calendar link. */
    public record Kept(boolean tokens, boolean apps, boolean calendarLink) {

        public static final Kept NOTHING = new Kept(false, false, false);

        public boolean any() {
            return tokens || apps || calendarLink;
        }
    }

    /** What this person has that works without the password. */
    @Transactional(readOnly = true)
    public Kept kept(UUID userId) {
        return new Kept(tokens.list(userId).stream().anyMatch(t -> !t.expired()), !apps.list(userId).isEmpty(),
            calendar.stream().anyMatch(c -> c.hasCalendarLink(userId)));
    }

    /** Whether any personal access token still works, any app has access, or a calendar link works. */
    @Transactional(readOnly = true)
    public boolean hasAccess(UUID userId) {
        return kept(userId).any();
    }

    /** Every token, app access and calendar link of this person ends; what worked until now. */
    @Transactional
    public AccessRemoved revokeTokensAndApps(UUID userId, Cause cause) {
        int working = (int) tokens.list(userId).stream().filter(t -> !t.expired()).count();
        List<String> names = apps.list(userId).stream().map(AuthorizedAppView::name).toList();
        tokens.revokeAll(userId);
        apps.revokeAll(userId);
        boolean link = calendar.stream().map(c -> c.removeCalendarLink(userId)).reduce(false, Boolean::logicalOr);
        Instant now = clock.instant();
        AccessRemoved removed = new AccessRemoved(userId, cause.name(), working, names, link, now);
        if (working > 0 || !names.isEmpty() || link) {
            events.publishEvent(removed);
        }
        return removed;
    }
}
