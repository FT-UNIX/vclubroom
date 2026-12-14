package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.web.filter.OncePerRequestFilter;
import pt.vclubroom.identity.application.SessionRevocationService;
import pt.vclubroom.shared.security.AuthenticatedUser;

/**
 * Shared computers (#1188, R5C-2): a signed-in session ends after {@code app.session.idle} without its person doing
 * anything, and after {@code app.session.absolute} however busy it was. Spring Session's own clock can't say: every
 * request that loads the session refreshes it, the open app's minute heartbeat and its WebSocket included, so a tab left
 * open on a cluster iMac kept its session forever. This clock counts only what a person does: not the heartbeat
 * ({@code PUT /api/me/presence}), the WebSocket, or a request the app marks {@code X-Vc-Background: 1} (polls); for the
 * Rust routes' {@code /internal/whoami}, nginx names the original request in {@code X-Vc-Original-Method} and
 * {@code X-Vc-Original-Uri}, which it always sets itself; on any other request they'd be the client's own, so they're read
 * on whoami alone (the code review). An ended session is invalidated (its WebSocket closes with
 * it) and its push devices go too, before Spring Security reads it: the request goes on as nobody's.
 */
public final class SessionClockFilter extends OncePerRequestFilter {

    static final String LAST_ACTIVE = SessionRevocationService.LAST_ACTIVE;
    static final String STARTED = "vclubroom.started";

    private final SessionRevocationService revocation;
    private final Clock clock;
    private final Duration idle;
    private final Duration absolute;

    public SessionClockFilter(SessionRevocationService revocation, Clock clock, Duration idle, Duration absolute) {
        this.revocation = revocation;
        this.clock = clock;
        this.idle = idle;
        this.absolute = absolute;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
        throws ServletException, IOException {
        HttpSession session = request.getSession(false);
        UUID user = session == null ? null : userOf(session);
        if (user != null) {
            Instant now = clock.instant();
            Instant started = session.getAttribute(STARTED) instanceof Instant at ? at : null;
            Instant active = session.getAttribute(LAST_ACTIVE) instanceof Instant at ? at : null;
            if (started == null) {                                       // the first request since signing in
                session.setAttribute(STARTED, now);
                session.setAttribute(LAST_ACTIVE, now);
                String agent = request.getHeader("User-Agent");
                session.setAttribute(SessionRevocationService.USER_AGENT, agent == null ? null : agent.substring(0, Math.min(agent.length(), 300)));
            } else if (now.isAfter(started.plus(absolute)) || (active != null && now.isAfter(active.plus(idle)))) {
                String id = session.getId();
                session.invalidate();
                revocation.signedOut(user, id);                          // its pushes stop (#541)
            } else if (byPerson(request)) {
                session.setAttribute(LAST_ACTIVE, now);
            }
        }
        chain.doFilter(request, response);
    }

    /** Whether the person did this, not their open app on its own. */
    static boolean byPerson(HttpServletRequest request) {
        if ("1".equals(request.getHeader("X-Vc-Background"))) {
            return false;
        }
        String method = request.getMethod();
        String path = RequestPaths.of(request);
        if (WhoAmIController.PATH.equals(path)) {
            method = request.getHeader("X-Vc-Original-Method");
            path = request.getHeader("X-Vc-Original-Uri");
            if (method == null || path == null) {
                return false;                                            // not from nginx: nothing to count
            }
            int query = path.indexOf('?');
            path = org.springframework.web.util.UriUtils.decode(query < 0 ? path : path.substring(0, query),
                java.nio.charset.StandardCharsets.UTF_8);                // as nginx forwarded it: still encoded
            int params = path.indexOf(';');                              // and normalised as the routes match it:
            path = (params < 0 ? path : path.substring(0, params)).replaceAll("/{2,}", "/");   // no ;params, single /
        }
        boolean heartbeat = "PUT".equalsIgnoreCase(method) && "/api/me/presence".equals(path);
        return !heartbeat && !"/ws".equals(path) && !path.startsWith("/ws/");
    }

    private static UUID userOf(HttpSession session) {
        return session.getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY) instanceof SecurityContext context
            && context.getAuthentication() != null && context.getAuthentication().getPrincipal() instanceof AuthenticatedUser user
            ? user.userId() : null;
    }
}
