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

    public RustSessionAuthenticationFilter(RustSessions sessions, UserRepository users, Clock clock) {
        this.sessions = sessions;
        this.users = users;
        this.clock = clock;
    }

    /** This request's session id: Java's, or {@code rs:<hash>} for a Rust one (so "keep this one" keeps it). */
    public static String currentSessionId(HttpServletRequest request) {
        HttpSession session = request.getSession(false);
        if (session != null) {
            return session.getId();
        }
        return request.getAttribute(RECORD) instanceof RustSessions.Record r ? SessionRevocationService.RUST + r.hash() : null;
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
        if (cookie != null && (current == null || current instanceof AnonymousAuthenticationToken || !current.isAuthenticated())) {
            sessions.read(cookie).ifPresent(r -> signIn(request, r));
        }
        chain.doFilter(request, response);
    }

    private void signIn(HttpServletRequest request, RustSessions.Record r) {
        Instant now = clock.instant();
        switch (sessions.judge(r, now)) {
            case PENDING -> request.setAttribute(PENDING, r.userId());
            case REFUSED -> { }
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

    /** The principal a Java sign-in of the same kind would have: by password (pwd) or with 42 (ext). */
    private static Authentication authentication(User u, RustSessions.Record r) {
        var authorities = u.isAdmin() ? ADMIN : USER;
        String amr = r.amr() == null ? "" : r.amr();
        if (amr.startsWith("ext")) {
            ClubroomOAuth2User principal = new ClubroomOAuth2User(u.id(), u.login(), u.isAdmin());
            return new OAuth2AuthenticationToken(principal, principal.getAuthorities(), "fortytwo");
        }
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
