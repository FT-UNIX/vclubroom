package pt.vclubroom.identity.infrastructure.oauth;

import tools.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpServletResponseWrapper;
import java.io.IOException;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * The consent page posts its answer with fetch (E20-S05). The site's CSP has form-action 'self', and browsers check it
 * on the redirect that follows a form too, so a form couldn't send people back to the app. Asked for JSON, the
 * authorization server's redirect (with the code, or access_denied) comes as {"redirectUri": …}, and the page follows it.
 *
 * <p>#1188-1: allowing an app (any scope in the answer, however it's posted) needs a proof from the last 10 minutes, as other sensitive
 * changes do: otherwise 403 SIGN_IN_AGAIN, the page asks the person to confirm it's them and sends the answer again.
 * Refusing needs nothing. Apps already allowed, and first-party ones, never reach this page.
 */
final class ConsentAnswerFilter extends OncePerRequestFilter {

    private final ObjectMapper json;
    private final java.time.Clock clock;

    ConsentAnswerFilter(ObjectMapper json, java.time.Clock clock) {
        this.json = json;
        this.clock = clock;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return !("POST".equals(request.getMethod())                       // decoded: %61uthorize too (the code review)
            && "/oauth2/authorize".equals(pt.vclubroom.identity.infrastructure.security.RequestPaths.of(request)));
    }

    /** The consent page's own fetch, which wants the redirect as JSON. */
    private static boolean wantsJson(HttpServletRequest request) {
        String accept = request.getHeader(HttpHeaders.ACCEPT);
        return accept != null && accept.contains(MediaType.APPLICATION_JSON_VALUE);
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
        throws ServletException, IOException {
        String[] scopes = request.getParameterValues("scope");
        java.time.Instant proof = pt.vclubroom.identity.infrastructure.security.RustSessionAuthenticationFilter.lastProof(request);   // #1610 B: a Rust session's too
        if (scopes != null && scopes.length > 0
            && (proof == null || proof.isBefore(clock.instant().minus(pt.vclubroom.identity.application.IdentityConfirmation.FRESH)))) {
            org.springframework.http.ProblemDetail problem = org.springframework.http.ProblemDetail.forStatusAndDetail(
                org.springframework.http.HttpStatus.FORBIDDEN, "Confirm it's you first.");
            problem.setTitle("Forbidden");
            problem.setProperty("code", "SIGN_IN_AGAIN");
            response.setStatus(HttpServletResponse.SC_FORBIDDEN);
            response.setContentType(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
            json.writeValue(response.getOutputStream(), problem);
            return;
        }
        if (!wantsJson(request)) {                 // the code review: a plain form or fetch is checked above all the same
            chain.doFilter(request, response);
            return;
        }
        chain.doFilter(request, new HttpServletResponseWrapper(response) {
            @Override
            public void sendRedirect(String location) throws IOException {
                setStatus(HttpServletResponse.SC_OK);
                setContentType(MediaType.APPLICATION_JSON_VALUE);
                json.writeValue(getOutputStream(), Map.of("redirectUri", location));
            }
        });
    }
}
