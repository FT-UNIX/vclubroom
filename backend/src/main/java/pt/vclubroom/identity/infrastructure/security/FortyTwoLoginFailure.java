package pt.vclubroom.identity.infrastructure.security;

import java.io.IOException;
import java.util.Optional;
import java.util.Set;

import org.springframework.security.core.AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.ResourceAccessException;

/**
 * #1363 (LG-1, first-day-42 FD-1): why a Log in with 42 failed, as the code the login page and Settings read
 * (fortyTwoErrors.ts). Empty when it's none of the known causes: the page then says the general line.
 */
final class FortyTwoLoginFailure {

    static final String CANCELLED = "cancelled";
    static final String EXPIRED = "expired";
    static final String APP_REJECTED = "app_rejected";
    static final String UNAVAILABLE = "unavailable";
    static final String RATE_LIMITED = "rate_limited";
    static final String DISABLED = "disabled";
    static final String LINKED_ELSEWHERE = "linked_elsewhere";
    static final String LOGIN_TAKEN = "login_taken";

    /** 42 refusing Clubroom's own app (its secret expired or was revoked), at the token endpoint or the authorize page. */
    static final Set<String> APP_REFUSED = Set.of("invalid_client", "unauthorized_client");

    private FortyTwoLoginFailure() {
    }

    static Optional<String> reason(AuthenticationException e) {
        if (!(e instanceof OAuth2AuthenticationException oauth)) {
            return Optional.empty();
        }
        String code = oauth.getError().getErrorCode();
        if (code == null) {
            return Optional.empty();
        }
        if (APP_REFUSED.contains(code)) {
            return Optional.of(APP_REJECTED);
        }
        return switch (code) {
            case "access_denied" -> Optional.of(CANCELLED);
            case "authorization_request_not_found", "invalid_state_parameter" -> Optional.of(EXPIRED);
            case FortyTwoOAuth2UserService.DISABLED -> Optional.of(DISABLED);
            case FortyTwoOAuth2UserService.LINKED_ELSEWHERE -> Optional.of(LINKED_ELSEWHERE);
            case FortyTwoOAuth2UserService.LOGIN_TAKEN -> Optional.of(LOGIN_TAKEN);
            case "temporarily_unavailable", "server_error" -> Optional.of(UNAVAILABLE);
            // Spring's own codes when 42's token or /v2/me call failed: the HTTP cause says why.
            case "invalid_token_response", "invalid_user_info_response" -> fromCause(e);
            default -> Optional.empty();
        };
    }

    private static Optional<String> fromCause(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause() == t ? null : t.getCause()) {
            if (t instanceof HttpStatusCodeException http) {
                int status = http.getStatusCode().value();
                if (status == 429) {
                    return Optional.of(RATE_LIMITED);
                }
                if (status == 401) {
                    return Optional.of(APP_REJECTED);       // the token endpoint refusing our client without an OAuth body
                }
                if (status >= 500) {
                    return Optional.of(UNAVAILABLE);
                }
                return Optional.empty();
            }
            if (t instanceof ResourceAccessException || t instanceof IOException) {
                return Optional.of(UNAVAILABLE);            // timeouts and connection failures
            }
        }
        return Optional.empty();
    }
}
