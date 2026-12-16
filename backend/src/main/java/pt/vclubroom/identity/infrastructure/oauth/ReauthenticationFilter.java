package pt.vclubroom.identity.infrastructure.oauth;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.Arrays;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.util.UriComponentsBuilder;
import pt.vclubroom.shared.web.AppLinks;

/**
 * Re-authentication (E28-S04, OIDC prompt=login and max_age): at /oauth2/authorize, prompt=login, or a max_age older
 * than the session's sign-in (or a sign-in of unknown age), ends the session and sends the person through /login from
 * scratch, the code step included when they have a second factor; so there's no password-only re-authentication.
 * They come back to the same request without those two parameters, which the fresh sign-in has just satisfied (keeping
 * them would loop: max_age=0 is never met by a sign-in a moment old). Spring Authorization Server ignores both.
 */
final class ReauthenticationFilter extends OncePerRequestFilter {

    private final Clock clock;
    private final pt.vclubroom.identity.application.RustSessions rustSessions;

    ReauthenticationFilter(Clock clock, pt.vclubroom.identity.application.RustSessions rustSessions) {
        this.clock = clock;
        this.rustSessions = rustSessions;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return !("GET".equals(request.getMethod())                        // decoded, as the authorization server matches it
            && "/oauth2/authorize".equals(pt.vclubroom.identity.infrastructure.security.RequestPaths.of(request))
            && (request.getParameter("prompt") != null || request.getParameter("max_age") != null));
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
        throws ServletException, IOException {
        Authentication current = SecurityContextHolder.getContext().getAuthentication();
        boolean signedIn = current != null && current.isAuthenticated() && !(current instanceof AnonymousAuthenticationToken);
        boolean promptLogin = request.getParameter("prompt") != null
            && Arrays.asList(request.getParameter("prompt").trim().split("\\s+")).contains("login");
        if (signedIn && !promptLogin && fresh(request)) {
            chain.doFilter(request, response);                          // max_age met: carry on
            return;
        }
        HttpSession session = request.getSession(false);
        if (session != null) {
            session.invalidate();                                       // the old sign-in ends here
        }
        // #1610 B, the code review: a Rust session ends here too, or /login would send them straight back signed in
        pt.vclubroom.identity.infrastructure.security.RustSessionAuthenticationFilter.endRustSession(request, response, rustSessions);
        SecurityContextHolder.clearContext();
        String back = UriComponentsBuilder.fromPath(request.getRequestURI()).query(request.getQueryString())
            .replaceQueryParam("prompt").replaceQueryParam("max_age").build().toUriString();
        response.sendRedirect(AppLinks.login() + "?returnTo=" + URLEncoder.encode(back, StandardCharsets.UTF_8));
    }

    /** No max_age, or the sign-in completed within it. */
    private boolean fresh(HttpServletRequest request) {
        String maxAge = request.getParameter("max_age");
        if (maxAge == null) {
            return true;
        }
        long seconds;
        try {
            seconds = Long.parseLong(maxAge.trim());
        } catch (NumberFormatException e) {
            return true;                                                // unreadable: Spring Authorization Server decides
        }
        Instant signedInAt = pt.vclubroom.identity.infrastructure.security.RustSessionAuthenticationFilter.authTime(request);
        return signedInAt != null && !signedInAt.plusSeconds(Math.max(seconds, 0)).isBefore(Instant.now(clock));
    }
}
