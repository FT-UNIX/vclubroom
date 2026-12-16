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
    /**
     * #618 code review: where #1188's absolute clock counts from, when that isn't the login's start: a login carried
     * over from 1.4.3 (which had no absolute limit) counts its 14 days from its first 1.5 request.
     */
    static final String CLOCK_FROM = "vclubroom.clock-from";
    /**
     * #1610, #597 UD-2: what the Rust backend needs to carry this login over at the switch, as a JSON String (Spring
     * Session stores it as a serialized java.lang.String, which Rust reads without Java's objects). Only on a fully
     * signed-in session, never one waiting for its second factor.
     */
    public static final String HANDOFF = "vc:handoff";
    /** #1610 (RD-2, SWW-2): a carried-over login that ended because of the update. */
    static final String ENDED_BY_UPDATE = "SESSION_ENDED_BY_UPDATE";

    private final SessionRevocationService revocation;
    private final Clock clock;
    private final Duration idle;
    private final Duration absolute;
    private final pt.vclubroom.shared.config.Cutover cutover;
    private final tools.jackson.databind.ObjectMapper json;

    public SessionClockFilter(SessionRevocationService revocation, Clock clock, Duration idle, Duration absolute,
                              pt.vclubroom.shared.config.Cutover cutover, tools.jackson.databind.ObjectMapper json) {
        this.revocation = revocation;
        this.clock = clock;
        this.idle = idle;
        this.absolute = absolute;
        this.cutover = cutover;
        this.json = json;
    }

    /** Where the absolute limit counts from: the login's start, unless it was carried over from 1.4.3 (CLOCK_FROM). */
    private static Instant clockFrom(HttpSession session, Instant started) {
        return session.getAttribute(CLOCK_FROM) instanceof Instant at ? at : started;
    }

    /** When this login started: the first request after signing in, or the session's own creation before that. */
    public static Instant started(HttpSession session) {
        return session.getAttribute(STARTED) instanceof Instant at ? at : Instant.ofEpochMilli(session.getCreationTime());
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
        throws ServletException, IOException {
        HttpSession session = request.getSession(false);
        UUID user = session == null ? null : userOf(session);
        Instant now = clock.instant();
        if (user != null && cutover.ended(started(session), now)) {
            // #1610 (UD-2): a login from before the cut-over, past its 7 days: it ends here, as any ended session does
            String id = session.getId();
            session.invalidate();
            revocation.signedOut(user, id);
            if (toldWhy(request, response)) {
                return;
            }
            chain.doFilter(request, response);                              // elsewhere: on as nobody's
            return;
        }
        if (session == null && request.getRequestedSessionId() != null && cutover.telling(now)
            && toldWhy(request, response)) {
            return;                                                         // SWW-2: a fresh visit after it ended
        }
        if (user != null) {
            Instant started = session.getAttribute(STARTED) instanceof Instant at ? at : null;
            Instant active = session.getAttribute(LAST_ACTIVE) instanceof Instant at ? at : null;
            if (started == null) {                                       // the first request since signing in
                // #618 code review: a login carried over from 1.4.3 has no start of its own; its session's creation is
                // when it began, so the cut-over still ends it (stamping now would let it outlive its 7 days for ever)
                session.setAttribute(STARTED, started(session));
                session.setAttribute(CLOCK_FROM, now);                   // but the 14 days count from now (1.4.3 had none)
                session.setAttribute(LAST_ACTIVE, now);
                String agent = request.getHeader("User-Agent");
                session.setAttribute(SessionRevocationService.USER_AGENT, agent == null ? null : agent.substring(0, Math.min(agent.length(), 300)));
            } else if (now.isAfter(clockFrom(session, started).plus(absolute)) || (active != null && now.isAfter(active.plus(idle)))) {
                String id = session.getId();
                session.invalidate();
                revocation.signedOut(user, id);                          // its pushes stop (#541)
            } else if (byPerson(request)) {
                session.setAttribute(LAST_ACTIVE, now);
            }
        }
        if (session != null) {
            try {
                handOff(session);
            } catch (IllegalStateException invalidated) {
                // ended above: nothing to hand off
            }
        }
        chain.doFilter(request, response);
        // #597 C1: and again on the session the request ends with, so a login (a new session id) or a second factor
        // just finished is handed off by its own request, before any Rust route is asked about it
        HttpSession after = request.getSession(false);
        if (after != null) {
            try {
                handOff(after);
            } catch (IllegalStateException invalidated) {
                // logged out, or ended by the request: nothing to hand off
            }
        }
    }

    /**
     * #1610 (RD-2, SWW-2): GET /api/me, which the app asks first, answers 401 SESSION_ENDED_BY_UPDATE with the cookie
     * cleared; whoami tells nginx "ended-update". Anything else isn't told: false.
     */
    private boolean toldWhy(HttpServletRequest request, HttpServletResponse response) throws IOException {
        return tellEndedByUpdate(request, response, json);
    }

    /** {@link #toldWhy}, for a Rust session the cut-over ended too (#634 code review): the same answers. */
    static boolean tellEndedByUpdate(HttpServletRequest request, HttpServletResponse response,
                                     tools.jackson.databind.ObjectMapper json) throws IOException {
        String path = RequestPaths.of(request);
        boolean whoami = WhoAmIController.PATH.equals(path);
        if (!whoami && !("GET".equalsIgnoreCase(request.getMethod()) && "/api/me".equals(path))) {
            return false;
        }
        response.addHeader(org.springframework.http.HttpHeaders.SET_COOKIE, org.springframework.http.ResponseCookie
            .from("SESSION", "").path("/").maxAge(0).httpOnly(true).secure(request.isSecure()).sameSite("Lax").build().toString());
        if (whoami) {                                                       // nginx reads verdicts from a 200 (whoami)
            response.setStatus(HttpServletResponse.SC_OK);
            response.setHeader("X-Vc-Auth", "ended-update");
            response.setHeader(org.springframework.http.HttpHeaders.CACHE_CONTROL, "no-store");
            return true;
        }
        org.springframework.http.ProblemDetail pd = org.springframework.http.ProblemDetail.forStatusAndDetail(
            org.springframework.http.HttpStatus.UNAUTHORIZED, "Clubroom was updated, so everyone needs to log in again once.");
        pd.setProperty("code", ENDED_BY_UPDATE);
        response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
        response.setContentType(org.springframework.http.MediaType.APPLICATION_PROBLEM_JSON_VALUE);
        json.writeValue(response.getOutputStream(), pd);
        return true;
    }

    /**
     * #1610 (#597 UD-2, the code review's rules): vc:handoff, refreshed whenever what it says changes (the first request,
     * activity, a proof, the second factor): only while the session is fully signed in, and gone otherwise. Never
     * mustChange, held-back or the account's status: Rust reads those from the database on every request. Every value
     * is a UUID, an instant (RFC 3339, UTC, Z) or Java's own amr words ("pwd", "ext", each with " otp" after a second
     * factor), so it's written by hand; ASCII.
     */
    public static void handOff(HttpSession session) {
        UUID user = userOf(session);
        if (user == null || !fullySignedIn(session)) {
            if (session.getAttribute(HANDOFF) != null) {
                session.removeAttribute(HANDOFF);
            }
            return;
        }
        Instant authTime = session.getAttribute(SecondFactorSessions.AUTH_TIME) instanceof Instant at ? at : null;
        Instant started = session.getAttribute(STARTED) instanceof Instant at ? at : authTime;
        Instant active = session.getAttribute(LAST_ACTIVE) instanceof Instant at ? at : started;
        String amr = session.getAttribute(SecondFactorSessions.AMR) instanceof String a && a.matches("[a-z]+( [a-z]+)*") ? a : null;
        // #618 code review: where the 14 days count from when that isn't "started" (a login carried over from 1.4.3); absent
        // otherwise, and the reader takes clockFrom ?? started for the absolute limit, as this filter does
        Instant clockFrom = session.getAttribute(CLOCK_FROM) instanceof Instant at ? at : null;
        String handoff = "{\"v\":1,\"factor\":\"done\",\"userId\":\"" + user + "\",\"started\":" + instant(started)
            + ",\"lastActive\":" + instant(active) + ",\"authTime\":" + instant(authTime)
            + ",\"amr\":" + (amr == null ? "null" : "\"" + amr + "\"")
            + ",\"lastProof\":" + instant(SecondFactorSessions.lastProof(session))       // = X-Vc-Last-Proof
            + (clockFrom == null ? "" : ",\"clockFrom\":" + instant(clockFrom)) + "}";
        if (!handoff.equals(session.getAttribute(HANDOFF))) {
            session.setAttribute(HANDOFF, handoff);                         // a java.lang.String: TC_STRING in Redis
        }
    }

    private static String instant(Instant at) {
        return at == null ? "null" : "\"" + at + "\"";
    }

    /** whoami's "session" case: a full sign-in, not one waiting for its second factor. */
    private static boolean fullySignedIn(HttpSession session) {
        if (!(session.getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY) instanceof SecurityContext context)) {
            return false;
        }
        var auth = context.getAuthentication();
        return auth != null && !(auth instanceof SecondFactorPending)
            && !(auth instanceof org.springframework.security.authentication.AnonymousAuthenticationToken)
            && auth.isAuthenticated() && auth.getPrincipal() instanceof AuthenticatedUser;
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
