package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import tools.jackson.databind.ObjectMapper;
import java.time.Clock;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.core.Authentication;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.context.SecurityContextHolderStrategy;
import org.springframework.security.web.AuthenticationEntryPoint;
import org.springframework.security.web.authentication.session.ChangeSessionIdAuthenticationStrategy;
import org.springframework.security.web.authentication.session.SessionAuthenticationStrategy;
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.application.TwoFactorService;
import pt.vclubroom.shared.security.AuthenticatedUser;

/**
 * Where a successful first step goes (E23-S02): straight into the session, or, for an account with a second factor,
 * into a SecondFactorPending until the code is right. Both ways of signing in (password and Login with 42) use it.
 * The moment the sign-in completes is kept in the session as AUTH_TIME (OIDC's auth_time), and how as AMR (E28-S02,
 * OIDC's amr, space-separated): "pwd" for a password, "ext" for Login with 42, plus "otp" after the code step (an
 * authenticator or a recovery code).
 */
@Component
public class SecondFactorSessions {

    public static final String AUTH_TIME = "vclubroom.authTime";
    /** #1188 (SD-2): when this session last confirmed it's its person (POST /api/me/confirm-identity). */
    public static final String CONFIRMED_AT = "vclubroom.confirmedAt";

    /** #1188 (SD-2): the later of this session's sign-in and its last confirmation; null without either. */
    public static java.time.Instant lastProof(jakarta.servlet.http.HttpSession session) {
        if (session == null) {
            return null;
        }
        java.time.Instant signedIn = session.getAttribute(AUTH_TIME) instanceof java.time.Instant at ? at : null;
        java.time.Instant confirmed = session.getAttribute(CONFIRMED_AT) instanceof java.time.Instant at ? at : null;
        return signedIn == null ? confirmed : confirmed == null || signedIn.isAfter(confirmed) ? signedIn : confirmed;
    }
    public static final String AMR = "vclubroom.amr";

    private final TwoFactorService twoFactor;
    private final SecurityContextRepository repository;
    private final Clock clock;
    private final SessionAuthenticationStrategy rotateSessionId = new ChangeSessionIdAuthenticationStrategy();
    private final SecurityContextHolderStrategy holder = SecurityContextHolder.getContextHolderStrategy();

    SecondFactorSessions(TwoFactorService twoFactor, SecurityContextRepository repository, Clock clock) {
        this.twoFactor = twoFactor;
        this.repository = repository;
        this.clock = clock;
    }

    /** Saves the signed-in user, or holds them for a code: true when a code is needed now. */
    public boolean signIn(Authentication full, HttpServletRequest request, HttpServletResponse response) {
        UUID userId = ((AuthenticatedUser) full.getPrincipal()).userId();
        if (twoFactor.isOn(userId)) {
            save(new SecondFactorPending(userId, full, clock.instant()), request, response);
            SessionClockFilter.handOff(request.getSession());                // #1610: waiting for a code: none
            return true;
        }
        save(full, request, response);
        signedIn(request, firstFactor(full));
        return false;
    }

    /**
     * #1414: nobody is signed in on this session any more, whatever was saved in it (the login filter saves the full
     * authentication before its success handler runs).
     */
    public void discard(HttpServletRequest request, HttpServletResponse response) {
        holder.clearContext();
        repository.saveContext(holder.createEmptyContext(), request, response);
        jakarta.servlet.http.HttpSession session = request.getSession(false);
        if (session != null) {
            SessionClockFilter.handOff(session);                             // #1610: nobody's: none
        }
    }

    /** The session's waiting sign-in, if there is one and it hasn't timed out. */
    public Optional<SecondFactorPending> waiting() {
        Authentication current = holder.getContext().getAuthentication();
        if (current instanceof SecondFactorPending pending && !pending.expiredAt(clock.instant())) {
            return Optional.of(pending);
        }
        return Optional.empty();
    }

    /** The code was right: the full authentication takes its place, under a new session id. */
    public void complete(SecondFactorPending pending, HttpServletRequest request, HttpServletResponse response) {
        rotateSessionId.onAuthentication(pending.completed(), request, response);
        save(pending.completed(), request, response);
        signedIn(request, firstFactor(pending.completed()) + " otp");
    }

    /**
     * The sign-in's moment and how, and #1188's clocks starting again with it: a second sign-in on the same session
     * never inherits the first one's start, last activity or device.
     */
    private void signedIn(HttpServletRequest request, String amr) {
        java.time.Instant now = clock.instant();
        jakarta.servlet.http.HttpSession session = request.getSession();
        session.setAttribute(AUTH_TIME, now);
        session.setAttribute(AMR, amr);
        session.setAttribute(SessionClockFilter.STARTED, now);
        session.removeAttribute(SessionClockFilter.CLOCK_FROM);        // a new sign-in: one clock again (#618)
        session.setAttribute(SessionClockFilter.LAST_ACTIVE, now);
        String agent = request.getHeader("User-Agent");
        session.setAttribute(pt.vclubroom.identity.application.SessionRevocationService.USER_AGENT,
            agent == null ? null : agent.substring(0, Math.min(agent.length(), 300)));
        SessionClockFilter.handOff(session);                                 // #1610: each sign-in hands itself off
    }

    /** RFC 8176: "ext" for Login with 42 (another provider), "pwd" for a password. */
    private static String firstFactor(Authentication full) {
        return full instanceof OAuth2AuthenticationToken ? "ext" : "pwd";
    }

    private void save(Authentication authentication, HttpServletRequest request, HttpServletResponse response) {
        SecurityContext context = holder.createEmptyContext();
        context.setAuthentication(authentication);
        holder.setContext(context);
        repository.saveContext(context, request, response);
    }

    /** The 401 that tells the app to ask for a code, from the login answer or from any request while waiting. */
    public static ProblemDetail requiredProblem() {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(HttpStatus.UNAUTHORIZED,
            "Enter the code from your authenticator app to finish signing in.");
        pd.setProperty("code", "TWO_FACTOR_REQUIRED");
        return pd;
    }

    /** #1221: signed out, or the session ended; the app tells this apart from other failures and offers to log in again. */
    static ProblemDetail sessionEndedProblem() {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(HttpStatus.UNAUTHORIZED, "Log in to continue.");
        pd.setTitle("You're not logged in");
        pd.setProperty("code", "SESSION_ENDED");
        return pd;
    }

    /**
     * The API's 401 (SecurityConfig): SESSION_ENDED for someone signed out (#1221), TWO_FACTOR_REQUIRED for a session waiting for a
     * code, so the app can send them to the code page.
     */
    static AuthenticationEntryPoint apiEntryPoint(ObjectMapper json) {
        return (request, response, exception) -> {
            response.setStatus(HttpStatus.UNAUTHORIZED.value());
            // The context is already cleared here; the exception still carries the authentication that was refused.
            response.setContentType(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
            json.writeValue(response.getOutputStream(),
                exception.getAuthenticationRequest() instanceof SecondFactorPending ? requiredProblem() : sessionEndedProblem());
        };
    }
}
