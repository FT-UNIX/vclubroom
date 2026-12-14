package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;
import pt.vclubroom.shared.security.AuthenticatedUser;
import tools.jackson.databind.ObjectMapper;

/**
 * #1081: someone signed in with a temporary password (an admin's new account or an access restore, E37-S06) picks their
 * own before anything else, on the server too: every API request answers 403 PASSWORD_CHANGE_REQUIRED except what the
 * "Choose a new password" screen needs (who I am, the change itself, signing in and out). A token of such an account
 * is refused the same way. Java's whoami tells the Rust service, which refuses all of its routes.
 */
class PasswordChangeFilter extends OncePerRequestFilter {

    static final String CODE = "PASSWORD_CHANGE_REQUIRED";
    static final String DETAIL = "Choose a new password first: you signed in with a temporary one.";

    private final TemporaryPasswords temporary;
    private final ObjectMapper json;

    PasswordChangeFilter(TemporaryPasswords temporary, ObjectMapper json) {
        this.temporary = temporary;
        this.json = json;
    }

    /** What the change screen needs, and what any signed-in person must be able to do. */
    static boolean allowed(String method, String path) {
        return path.startsWith("/api/auth/") || path.startsWith("/api/public/")
            || ("GET".equals(method) && "/api/me".equals(path))
            || ("PUT".equals(method) && ("/api/me/sign-in-methods/temporary-password".equals(path) || "/api/me/password".equals(path)));
    }

    /**
     * Only a session that logged in with the temporary password, never a 42 or sign-in-link login; and tokens, which
     * a temporary password must not leave working behind the person's back.
     */
    static boolean gated(AuthenticatedUser user) {
        return user instanceof TokenPrincipal || (user instanceof LocalPrincipal p && p.temporaryPassword());
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String path = RequestPaths.of(request);                          // decoded: "/%61pi/…" is the API too
        return !path.startsWith("/api/") || allowed(request.getMethod(), path);
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
        throws ServletException, IOException {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.isAuthenticated() && auth.getPrincipal() instanceof AuthenticatedUser user
            && gated(user) && temporary.mustChange(user.userId())) {
            ProblemDetail pd = ProblemDetail.forStatusAndDetail(HttpStatus.FORBIDDEN, DETAIL);
            pd.setProperty("code", CODE);
            response.setStatus(HttpStatus.FORBIDDEN.value());
            response.setContentType(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
            json.writeValue(response.getOutputStream(), pd);
            return;
        }
        chain.doFilter(request, response);
    }
}
