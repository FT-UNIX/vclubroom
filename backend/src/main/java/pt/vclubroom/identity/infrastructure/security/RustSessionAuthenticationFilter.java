package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.web.filter.OncePerRequestFilter;
import pt.vclubroom.identity.application.RustSessions;
import pt.vclubroom.identity.application.SessionRevocationService;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * #1610 B (FP-2): a request carrying a Rust session (backend-rs/ARCHITECTURE.md §16) is signed in here too, for this
 * request only and never saved into a Java session, so a rollback during the cut-over week keeps everyone in. Runs after
 * Java's own session is loaded and only when that holds nobody. The record must pass §16's checks and the account must
 * be active; a password it must change and an admin held back for the second factor then apply as for Java's sessions
 * (PasswordChangeFilter, AdminSecondFactorFilter read the principal built here). Dormant until Rust signs someone in.
 */
public final class RustSessionAuthenticationFilter extends OncePerRequestFilter {

    /** The record behind this request, when it's a Rust session (for its last proof, logout and "keep this one"). */
    public static final String RECORD = RustSessionAuthenticationFilter.class.getName() + ".record";
    /** A record still waiting for its second factor: whoami says second-factor-pending with this user id. */
    public static final String PENDING = RustSessionAuthenticationFilter.class.getName() + ".pending";

    private static final List<SimpleGrantedAuthority> USER = List.of(new SimpleGrantedAuthority("ROLE_USER"));
    private static final List<SimpleGrantedAuthority> ADMIN =
        List.of(new SimpleGrantedAuthority("ROLE_USER"), new SimpleGrantedAuthority("ROLE_ADMIN"));

    private final RustSessions sessions;
    private final UserRepository users;
    private final Clock clock;
    private final tools.jackson.databind.ObjectMapper json;

    public RustSessionAuthenticationFilter(RustSessions sessions, UserRepository users, Clock clock,
                                           tools.jackson.databind.ObjectMapper json) {
        this.sessions = sessions;
        this.users = users;
        this.clock = clock;
        this.json = json;
    }

    /** This request's session id: Java's, or {@code rs:<hash>} for a Rust one (so "keep this one" keeps it). */
    public static String currentSessionId(HttpServletRequest request) {
        HttpSession session = request.getSession(false);
        if (session != null) {
            return session.getId();
        }
        return request.getAttribute(RECORD) instanceof RustSessions.Record r ? SessionRevocationService.RUST + r.hash() : null;
    }

    /** When this request's session signed in (OIDC's auth_time), Java's or Rust's; null when unknown. */
    public static Instant authTime(HttpServletRequest request) {
        if (request.getAttribute(RECORD) instanceof RustSessions.Record r) {
            return r.authTime();
        }
        HttpSession session = request.getSession(false);
        return session != null && session.getAttribute(SecondFactorSessions.AUTH_TIME) instanceof Instant at ? at : null;
    }

    /** How this request's session signed in (OIDC's amr, space-separated: "pwd otp", "ext"), Java's or Rust's. */
    public static String amr(HttpServletRequest request) {
        if (request.getAttribute(RECORD) instanceof RustSessions.Record r) {
            return r.amr();
        }
        HttpSession session = request.getSession(false);
        return session != null && session.getAttribute(SecondFactorSessions.AMR) instanceof String a ? a : null;
    }

    /**
     * Ends the Rust session behind this request, if any: the record goes and the browser drops its cookie. Whichever
     * session signed the request in: a browser can hold a Java and a Rust cookie at once during the cut-over (#597 C1
     * turns one into the other), and logging out ends both, never leaving the other signed in. The record ended, or
     * null.
     */
    public static RustSessions.Record endRustSession(HttpServletRequest request, jakarta.servlet.http.HttpServletResponse response, RustSessions sessions) {
        RustSessions.Record r = request.getAttribute(RECORD) instanceof RustSessions.Record signed ? signed
            : sessions.read(cookie(request)).orElse(null);
        request.removeAttribute(RECORD);
        if (r != null && r.userId() != null) {
            sessions.revoke(r.hash(), r.userId());
        }
        if (r != null || cookie(request) != null) {
            response.addHeader(org.springframework.http.HttpHeaders.SET_COOKIE, org.springframework.http.ResponseCookie
                .from(RustSessions.COOKIE, "").path("/").maxAge(0).secure(true).httpOnly(true).sameSite("Lax").build().toString());
        }
        return r != null && r.userId() != null ? r : null;
    }

    /** The last proof of this request's session, Java's or Rust's (X-Vc-Last-Proof, fresh-proof checks). */
    public static Instant lastProof(HttpServletRequest request) {
        if (request.getAttribute(RECORD) instanceof RustSessions.Record r) {
            return r.lastProof();
        }
        return SecondFactorSessions.lastProof(request.getSession(false));
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
        throws ServletException, IOException {
        Authentication current = SecurityContextHolder.getContext().getAuthentication();
        String cookie = cookie(request);
        if (converted(request, cookie)) {
            current = null;                       // the Java login lives on as the Rust one, or ended with it (#1793 B)
        }
        if (cookie != null && (current == null || current instanceof AnonymousAuthenticationToken || !current.isAuthenticated())) {
            Optional<RustSessions.Record> record = sessions.read(cookie);
            if (record.isPresent() && sessions.judge(record.get(), clock.instant()) == RustSessions.Verdict.ENDED_BY_UPDATE) {
                // #634 code review: a converted login from before the cut-over, past its 7 days: it ends here, and
                // /api/me and whoami say why, as for a Java one (SessionClockFilter)
                endRustSession(request, response, sessions);
                if (SessionClockFilter.tellEndedByUpdate(request, response, json)) {
                    return;
                }
            } else {
                record.ifPresent(r -> signIn(request, r));
            }
        }
        chain.doFilter(request, response);
    }

    /**
     * #597 C1 (the code review's M1): Rust turned this browser's Java login into the Rust session it also sent, and
     * that session is good: the Java one goes here, without the signed-out cleanup (its pushes moved with it to the Rust
     * session), and the browser drops SESSION (Spring Session's resolver clears it for an invalidated session).
     * #1793 B: a login is converted once. When the Rust session it became has ended (logged out, ended from Settings,
     * past its limits, or gone), the Java one ends too, whatever cookies come with it: it never carries on in its place.
     * A good Rust session the browser didn't send leaves the Java login as it is.
     */
    private boolean converted(HttpServletRequest request, String cookie) {
        HttpSession session = request.getSession(false);
        if (session == null) {
            return false;
        }
        Optional<String> to = sessions.convertedTo(session.getId());
        if (to.isEmpty()) {
            return false;
        }
        Optional<RustSessions.Record> record = sessions.readHash(to.get());
        boolean good = record.isPresent() && sessions.judge(record.get(), clock.instant()) == RustSessions.Verdict.ACCEPTED;
        if (good && (cookie == null || !to.get().equals(RustSessions.hash(cookie)))) {
            return false;                                         // not this request's Rust session: Java's carries on
        }
        session.invalidate();
        SecurityContextHolder.clearContext();
        return true;
    }

    private void signIn(HttpServletRequest request, RustSessions.Record r) {
        Instant now = clock.instant();
        switch (sessions.judge(r, now)) {
            case PENDING -> request.setAttribute(PENDING, r.userId());
            case REFUSED, ENDED_BY_UPDATE -> { }
            case ACCEPTED -> {
                Optional<User> user = users.findById(r.userId()).filter(User::isActive);
                if (user.isEmpty()) {
                    return;                                                 // §16: the account must be active
                }
                SecurityContext context = SecurityContextHolder.createEmptyContext();
                context.setAuthentication(authentication(user.get(), r));
                SecurityContextHolder.setContext(context);                  // this request only: never saved
                request.setAttribute(RECORD, r);
                if (SessionClockFilter.byPerson(request)) {
                    sessions.active(r, now);                                // idle counts from what the person did
                }
            }
        }
    }

    /**
     * The principal a Java sign-in of the same kind would have: by password (pwd) or with 42 (ext), with the factor
     * Spring's own sign-in adds, issued when the record's sign-in happened (the authorization server reads an ID
     * token's auth_time from it, and refuses to issue one without). The record's authTime is always there: judge refuses
     * one without.
     */
    private static Authentication authentication(User u, RustSessions.Record r) {
        String amr = r.amr() == null ? "" : r.amr();
        Instant signedIn = r.authTime();                                   // judge refused a record without one
        boolean fortyTwo = amr.startsWith("ext");
        var factor = org.springframework.security.core.authority.FactorGrantedAuthority.withAuthority(fortyTwo
                ? org.springframework.security.core.authority.FactorGrantedAuthority.AUTHORIZATION_CODE_AUTHORITY
                : org.springframework.security.core.authority.FactorGrantedAuthority.PASSWORD_AUTHORITY)
            .issuedAt(signedIn).build();
        if (fortyTwo) {
            ClubroomOAuth2User principal = new ClubroomOAuth2User(u.id(), u.login(), u.isAdmin());
            var authorities = new java.util.ArrayList<org.springframework.security.core.GrantedAuthority>(principal.getAuthorities());
            authorities.add(factor);
            return new OAuth2AuthenticationToken(principal, authorities, "fortytwo");
        }
        var authorities = new java.util.ArrayList<org.springframework.security.core.GrantedAuthority>(u.isAdmin() ? ADMIN : USER);
        authorities.add(factor);
        LocalPrincipal principal = new LocalPrincipal(u.id(), u.login(), u.isAdmin(), u.passwordMustChange());
        return UsernamePasswordAuthenticationToken.authenticated(principal, null, authorities);
    }

    private static String cookie(HttpServletRequest request) {
        Cookie[] cookies = request.getCookies();
        if (cookies == null) {
            return null;
        }
        for (Cookie c : cookies) {
            if (RustSessions.COOKIE.equals(c.getName())) {
                return c.getValue();
            }
        }
        return null;
    }
}
