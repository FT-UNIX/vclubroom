package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.web.context.request.RequestAttributes;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

/**
 * E37-S01: "the next Login with 42 links this account", kept in the session for five minutes after the proof. The
 * 42 sign-in reads it to link instead of signing in, and the login handlers to send the browser back to Settings.
 * #1414: while a session has one, valid or not, the 42 sign-in only ever links (an expired one is refused), and only a
 * link that went through ({@link #linked}) skips the sign-in's second factor. Times come from the caller's clock.
 */
public final class FortyTwoLinkIntent {

    static final String ATTRIBUTE = FortyTwoLinkIntent.class.getName();
    private static final String LINKED = ATTRIBUTE + ".linked";
    static final long VALID_SECONDS = 300;

    private record Intent(UUID userId, Instant until) implements java.io.Serializable { }

    /** A session's intent: whose account it links, and whether its five minutes are over. */
    record Pending(UUID userId, boolean expired) { }

    private FortyTwoLinkIntent() {
    }

    public static void start(HttpSession session, UUID userId, Instant now) {
        session.setAttribute(ATTRIBUTE, new Intent(userId, now.plusSeconds(VALID_SECONDS)));
    }

    /** This request's session's intent, if it has one (expired ones included). */
    static Optional<Pending> current(Instant now) {
        if (!(RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attributes)) {
            return Optional.empty();
        }
        HttpSession session = attributes.getRequest().getSession(false);
        return session == null ? Optional.empty() : of(session, now);
    }

    static Optional<Pending> of(HttpSession session, Instant now) {
        return session.getAttribute(ATTRIBUTE) instanceof Intent intent
            ? Optional.of(new Pending(intent.userId(), !intent.until().isAfter(now))) : Optional.empty();
    }

    /** The 42 sign-in linked the account this request: the only case where the login handler skips its own steps. */
    static void markLinked() {
        RequestAttributes attributes = RequestContextHolder.getRequestAttributes();
        if (attributes != null) {
            attributes.setAttribute(LINKED, Boolean.TRUE, RequestAttributes.SCOPE_REQUEST);
        }
    }

    static boolean linked(HttpServletRequest request) {
        return Boolean.TRUE.equals(request.getAttribute(LINKED));
    }

    /** LF-1: why a link failed, for Settings' words, when it's one the page knows ("&reason=link_expired"). */
    static String reason(org.springframework.security.core.AuthenticationException exception) {
        return exception instanceof org.springframework.security.oauth2.core.OAuth2AuthenticationException e
            && "link_expired".equals(e.getError().getErrorCode()) ? "&reason=link_expired" : "";
    }

    /** Whether this session had a link going (even an expired one); clears it either way. */
    static boolean finish(HttpSession session) {
        if (session == null || session.getAttribute(ATTRIBUTE) == null) {
            return false;
        }
        session.removeAttribute(ATTRIBUTE);
        return true;
    }
}
