package pt.vclubroom.identity.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.SocketTimeoutException;
import java.util.Optional;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;

/** #1363 (LG-1): each way Log in with 42 fails, as the code the login page and Settings read. */
class FortyTwoLoginFailureTests {

    private static Optional<String> reason(String code) {
        return FortyTwoLoginFailure.reason(new OAuth2AuthenticationException(new OAuth2Error(code)));
    }

    private static Optional<String> reason(String code, Throwable cause) {
        return FortyTwoLoginFailure.reason(new OAuth2AuthenticationException(new OAuth2Error(code), cause));
    }

    @Test
    void eachFailureHasItsReason() {
        assertThat(reason("access_denied")).contains("cancelled");
        assertThat(reason("authorization_request_not_found")).contains("expired");
        assertThat(reason("invalid_state_parameter")).contains("expired");
        assertThat(reason("invalid_client")).contains("app_rejected");
        assertThat(reason("unauthorized_client")).contains("app_rejected");
        assertThat(reason("temporarily_unavailable")).contains("unavailable");
        assertThat(reason(FortyTwoOAuth2UserService.DISABLED)).contains("disabled");
        assertThat(reason(FortyTwoOAuth2UserService.LINKED_ELSEWHERE)).contains("linked_elsewhere");
        assertThat(reason(FortyTwoOAuth2UserService.LOGIN_TAKEN)).contains("login_taken");
    }

    @Test
    void failedCallsTo42SayWhyFromTheirCause() {
        assertThat(reason("invalid_token_response", new ResourceAccessException("timed out", new SocketTimeoutException())))
            .contains("unavailable");
        assertThat(reason("invalid_token_response", HttpServerErrorException.create(HttpStatus.BAD_GATEWAY, "", null, null, null)))
            .contains("unavailable");
        assertThat(reason("invalid_user_info_response",
            HttpClientErrorException.create(HttpStatus.TOO_MANY_REQUESTS, "", null, null, null))).contains("rate_limited");
        assertThat(reason("invalid_token_response", HttpClientErrorException.create(HttpStatus.UNAUTHORIZED, "", null, null, null)))
            .contains("app_rejected");
        assertThat(reason("invalid_token_response", HttpClientErrorException.create(HttpStatus.NOT_FOUND, "", null, null, null)))
            .isEmpty();
    }

    @Test
    void anythingElseHasNoReason() {
        assertThat(reason("login_conflict")).isEmpty();
        assertThat(reason("invalid_request")).isEmpty();
        assertThat(FortyTwoLoginFailure.reason(new BadCredentialsException("no"))).isEmpty();
    }

    @Test
    void fortyTwosTokenEndpointAnswersMeanAsTheCheckReadsThem() {
        assertThat(FortyTwoAppCheck.refusal(401, "")).isEqualTo(pt.vclubroom.identity.api.FortyTwoApp.State.REFUSED);
        assertThat(FortyTwoAppCheck.refusal(400, "{\"error\":\"invalid_client\"}"))
            .isEqualTo(pt.vclubroom.identity.api.FortyTwoApp.State.REFUSED);
        assertThat(FortyTwoAppCheck.refusal(503, "")).isEqualTo(pt.vclubroom.identity.api.FortyTwoApp.State.DOWN);
        assertThat(FortyTwoAppCheck.refusal(429, "")).isNull();
    }
}
