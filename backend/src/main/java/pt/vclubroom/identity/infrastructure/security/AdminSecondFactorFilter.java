package pt.vclubroom.identity.infrastructure.security;

import tools.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.web.access.AccessDeniedHandler;
import org.springframework.security.web.access.AccessDeniedHandlerImpl;
import org.springframework.web.filter.OncePerRequestFilter;
import pt.vclubroom.identity.application.TwoFactorService;
import pt.vclubroom.shared.security.AuthenticatedUser;

/**
 * Administrators without a second factor have no administrator rights (E23-S03). For each request of an admin's
 * session, until their second factor is confirmed, this filter puts a copy of the authentication without the admin
 * role in place, for this request only: /api/admin answers 403 TWO_FACTOR_REQUIRED, and every other check of
 * Actor.admin() (break-glass club actions…) sees an ordinary member. The session itself is untouched, so the rights
 * come back with the first request after the setup is confirmed, and sessions from before this release are covered.
 */
class AdminSecondFactorFilter extends OncePerRequestFilter {

    static final String HELD_BACK = AdminSecondFactorFilter.class.getName() + ".heldBack";
    private static final List<SimpleGrantedAuthority> USER = List.of(new SimpleGrantedAuthority("ROLE_USER"));

    private final TwoFactorService twoFactor;

    AdminSecondFactorFilter(TwoFactorService twoFactor) {
        this.twoFactor = twoFactor;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
        throws ServletException, IOException {
        Authentication current = SecurityContextHolder.getContext().getAuthentication();
        Authentication member = current == null ? null : withoutAdmin(current);
        if (member != null && twoFactor.adminNeedsSetup(((AuthenticatedUser) current.getPrincipal()).userId())) {
            SecurityContext context = SecurityContextHolder.createEmptyContext();      // this request only: never saved
            context.setAuthentication(member);
            SecurityContextHolder.setContext(context);
            request.setAttribute(HELD_BACK, true);
        }
        chain.doFilter(request, response);
    }

    /** The same person without the admin role, or null when this isn't an admin's session. */
    private static Authentication withoutAdmin(Authentication auth) {
        if (auth.getPrincipal() instanceof LocalPrincipal p && p.admin()) {
            return UsernamePasswordAuthenticationToken.authenticated(new LocalPrincipal(p.userId(), p.login(), false, p.temporaryPassword()), null, USER);
        }
        if (auth instanceof OAuth2AuthenticationToken token && token.getPrincipal() instanceof ClubroomOAuth2User u && u.admin()) {
            ClubroomOAuth2User member = new ClubroomOAuth2User(u.userId(), u.login(), false);
            return new OAuth2AuthenticationToken(member, member.getAuthorities(), token.getAuthorizedClientRegistrationId());
        }
        return null;
    }

    /** 403 TWO_FACTOR_REQUIRED for a held-back admin, the usual 403 otherwise. */
    static AccessDeniedHandler accessDeniedHandler(ObjectMapper json) {
        AccessDeniedHandler fallback = new AccessDeniedHandlerImpl();
        return (request, response, exception) -> {
            if (request.getAttribute(HELD_BACK) == null) {
                fallback.handle(request, response, exception);
                return;
            }
            ProblemDetail pd = ProblemDetail.forStatusAndDetail(HttpStatus.FORBIDDEN,
                "Set up two-factor sign-in (Settings › Two-factor sign-in) to use administrator rights.");
            pd.setProperty("code", "TWO_FACTOR_REQUIRED");
            response.setStatus(HttpStatus.FORBIDDEN.value());
            response.setContentType(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
            json.writeValue(response.getOutputStream(), pd);
        };
    }
}
