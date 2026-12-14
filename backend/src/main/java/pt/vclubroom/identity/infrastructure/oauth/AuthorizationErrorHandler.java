package pt.vclubroom.identity.infrastructure.oauth;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationException;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationToken;
import org.springframework.security.web.DefaultRedirectStrategy;
import org.springframework.security.web.RedirectStrategy;
import org.springframework.security.web.authentication.AuthenticationFailureHandler;
import org.springframework.util.StringUtils;
import org.springframework.web.util.UriComponentsBuilder;
import org.springframework.web.util.UriUtils;
import pt.vclubroom.shared.web.AppLinks;

/**
 * DV-39 (#1026): what /oauth2/authorize does with an error. When the request names a registered app and one of its
 * own redirect addresses, the error goes back to the app, exactly as Spring's default does. When it can't (an unknown
 * app, an address the app didn't register, a missing one), Spring answered with a bare 400 page; this sends the person
 * to Clubroom's own page instead, which says what's wrong in words. Nothing is ever sent to an unvalidated address.
 */
final class AuthorizationErrorHandler implements AuthenticationFailureHandler {

    private final RedirectStrategy redirects = new DefaultRedirectStrategy();

    @Override
    public void onAuthenticationFailure(HttpServletRequest request, HttpServletResponse response, AuthenticationException exception)
            throws IOException {
        OAuth2Error error = exception instanceof OAuth2AuthenticationException oauth ? oauth.getError() : new OAuth2Error("server_error");
        OAuth2AuthorizationCodeRequestAuthenticationToken asked =
            exception instanceof OAuth2AuthorizationCodeRequestAuthenticationException codes ? codes.getAuthorizationCodeRequestAuthentication() : null;
        if (asked == null || !StringUtils.hasText(asked.getRedirectUri())) {
            redirects.sendRedirect(request, response, AppLinks.oauthError(what(error)));
            return;
        }
        // Spring's own answer (OAuth2AuthorizationEndpointFilter.sendErrorResponse): back to the app's validated address
        UriComponentsBuilder back = UriComponentsBuilder.fromUriString(asked.getRedirectUri()).queryParam("error", error.getErrorCode());
        if (StringUtils.hasText(error.getDescription())) {
            back.queryParam("error_description", UriUtils.encode(error.getDescription(), StandardCharsets.UTF_8));
        }
        if (StringUtils.hasText(error.getUri())) {
            back.queryParam("error_uri", UriUtils.encode(error.getUri(), StandardCharsets.UTF_8));
        }
        if (StringUtils.hasText(asked.getState())) {
            back.queryParam("state", UriUtils.encode(asked.getState(), StandardCharsets.UTF_8));
        }
        redirects.sendRedirect(request, response, back.build(true).toUriString());
    }

    /** Which part was wrong, from Spring's description ("OAuth 2.0 Parameter: client_id"): the page words it. */
    static String what(OAuth2Error error) {
        String description = error.getDescription() == null ? "" : error.getDescription();
        if (description.contains("client_id")) return "app";
        if (description.contains("redirect_uri")) return "address";
        return "request";
    }
}
