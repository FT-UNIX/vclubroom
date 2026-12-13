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
    public enum Cause { RESET, RESTORED, LOGIN_LINK, CHANGED }

    private final AccessTokenService tokens;
    private final AuthorizedAppService apps;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    CredentialRevocation(AccessTokenService tokens, AuthorizedAppService apps, ApplicationEventPublisher events, Clock clock) {
        this.tokens = tokens;
        this.apps = apps;
        this.events = events;
        this.clock = clock;
    }

    /** Whether any personal access token still works, or any app has access. */
    @Transactional(readOnly = true)
    public boolean hasAccess(UUID userId) {
        return tokens.list(userId).stream().anyMatch(t -> !t.expired()) || !apps.list(userId).isEmpty();
    }

    /** Every token and app access of this person ends; how many tokens worked, and which apps had access. */
    @Transactional
    public AccessRemoved revokeTokensAndApps(UUID userId, Cause cause) {
        int working = (int) tokens.list(userId).stream().filter(t -> !t.expired()).count();
        List<String> names = apps.list(userId).stream().map(AuthorizedAppView::name).toList();
        tokens.revokeAll(userId);
        apps.revokeAll(userId);
        Instant now = clock.instant();
        AccessRemoved removed = new AccessRemoved(userId, cause.name(), working, names, now);
        if (working > 0 || !names.isEmpty()) {
            events.publishEvent(removed);
        }
        return removed;
    }
}
