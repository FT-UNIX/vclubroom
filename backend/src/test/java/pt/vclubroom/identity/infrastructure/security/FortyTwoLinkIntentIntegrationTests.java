package pt.vclubroom.identity.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Clock;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.context.SecurityContextImpl;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.client.registration.ClientRegistration;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserRequest;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.OAuth2AccessToken;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.application.SignInMethodsService;
import pt.vclubroom.identity.application.TwoFactorService;
import pt.vclubroom.identity.application.UserProvisioningService;
import pt.vclubroom.identity.domain.FortyTwoProfile;
import pt.vclubroom.identity.domain.Totp;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * #1414: a Login with 42 started as a link from Settings only ever links. Past its five minutes it's refused; it never
 * signs anyone in on the way, and a sign-in always goes through the account's second factor. 42's /v2/me answer is
 * given here; the rest is the application's own.
 */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class FortyTwoLinkIntentIntegrationTests {

    @Autowired
    UserRepository users;

    @Autowired
    FortyTwoProfileMapper mapper;

    @Autowired
    UserProvisioningService provisioning;

    @Autowired
    SignInMethodsService signInMethods;

    @Autowired
    TwoFactorService twoFactor;

    @Autowired
    SecondFactorSessions secondFactor;

    @Autowired
    SecurityContextRepository repository;

    @Autowired
    Clock clock;

    @AfterEach
    void clear() {
        RequestContextHolder.resetRequestAttributes();
        SecurityContextHolder.clearContext();
    }

    private static Map<String, Object> me(long ftId, String login) {
        Map<String, Object> a = new HashMap<>();
        a.put("id", ftId);
        a.put("login", login);
        a.put("email", login + "@student.42lisboa.com");
        a.put("displayname", "Someone");
        a.put("kind", "student");
        return a;
    }

    private FortyTwoOAuth2UserService answering(Map<String, Object> attributes) {
        return new FortyTwoOAuth2UserService(r -> new DefaultOAuth2User(List.of(), attributes, "id"), mapper, provisioning,
            signInMethods, clock);
    }

    private static OAuth2UserRequest callback() {
        ClientRegistration fortyTwo = ClientRegistration.withRegistrationId("fortytwo").clientId("test")
            .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE).redirectUri("{baseUrl}/login/oauth2/code/{registrationId}")
            .authorizationUri("https://42.example.test/authorize").tokenUri("https://42.example.test/token")
            .userInfoUri("https://42.example.test/v2/me").userNameAttributeName("id").build();
        Instant now = Instant.now();
        return new OAuth2UserRequest(fortyTwo, new OAuth2AccessToken(OAuth2AccessToken.TokenType.BEARER, "t", now, now.plusSeconds(60)));
    }

    private MockHttpServletRequest browser(MockHttpSession session) {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/login/oauth2/code/fortytwo");
        request.setSession(session);
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request));
        return request;
    }

    /** A 42 account with a second factor on, and the full authentication its 42 sign-in gives. */
    private record WithCode(long ftId, String login, Authentication full) { }

    private WithCode accountWithACode() {
        long ftId = ThreadLocalRandom.current().nextLong(1, Long.MAX_VALUE);
        String login = "tfa" + ThreadLocalRandom.current().nextInt(100_000, 999_999);
        User user = users.save(User.registerFromFortyTwo(new FortyTwoProfile(ftId, login, login + "@student.42lisboa.com", "Tia",
            null, null, null, false, false, List.of(), List.of()), Instant.now(), false));
        byte[] secret = base32(twoFactor.start(user.id()).secret());
        twoFactor.confirm(user.id(), Totp.codeAt(secret, Totp.stepAt(Instant.now())));
        ClubroomOAuth2User principal = new ClubroomOAuth2User(user.id(), login, false);
        return new WithCode(ftId, login, new OAuth2AuthenticationToken(principal, principal.getAuthorities(), "fortytwo"));
    }

    private UUID linker() {
        String login = "lnk-" + UUID.randomUUID().toString().substring(0, 8);
        return users.save(User.createLocal(login, "Lin", login + "@example.test", "{noop}secret", PlatformRole.USER, Instant.now())).id();
    }

    @Test
    void anExpiredLinkIsRefusedAndNeverSignsAnyoneIn() {
        WithCode other = accountWithACode();
        MockHttpSession session = new MockHttpSession();
        FortyTwoLinkIntent.start(session, linker(), clock.instant().minusSeconds(FortyTwoLinkIntent.VALID_SECONDS + 1));
        browser(session);
        assertThatThrownBy(() -> answering(me(other.ftId(), other.login())).loadUser(callback()))
            .isInstanceOfSatisfying(OAuth2AuthenticationException.class, e -> {
                assertThat(e.getError().getErrorCode()).isEqualTo("link_expired");
                assertThat(FortyTwoLinkIntent.reason(e)).isEqualTo("&reason=link_expired");    // LF-1: Settings says why
            });
        assertThat(FortyTwoLinkIntent.reason(new OAuth2AuthenticationException(new org.springframework.security.oauth2.core.OAuth2Error(
            "login_conflict")))).isEmpty();
    }

    @Test
    void aSignInWithALeftoverIntentStillAsksForTheCode() throws Exception {
        WithCode other = accountWithACode();
        MockHttpSession session = new MockHttpSession();
        FortyTwoLinkIntent.start(session, linker(), clock.instant().minusSeconds(FortyTwoLinkIntent.VALID_SECONDS + 1));
        MockHttpServletRequest request = browser(session);
        MockHttpServletResponse response = new MockHttpServletResponse();
        repository.saveContext(new SecurityContextImpl(other.full()), request, response);   // as the login filter does first

        new FortyTwoLoginSuccess(secondFactor).onAuthenticationSuccess(request, response, other.full());

        assertThat(response.getRedirectedUrl()).isEqualTo("/login/two-factor");
        assertThat(repository.loadDeferredContext(request).get().getAuthentication()).isInstanceOf(SecondFactorPending.class);
        assertThat(FortyTwoLinkIntent.of(session, clock.instant())).isEmpty();
    }

    @Test
    void aLinkInTimeLinksAndGoesBackToSettings() throws Exception {
        UUID me = linker();
        long ftId = ThreadLocalRandom.current().nextLong(1, Long.MAX_VALUE);
        MockHttpSession session = new MockHttpSession();
        FortyTwoLinkIntent.start(session, me, clock.instant());
        MockHttpServletRequest request = browser(session);
        var user = answering(me(ftId, "new" + ThreadLocalRandom.current().nextInt(100_000, 999_999))).loadUser(callback());
        assertThat(((ClubroomOAuth2User) user).userId()).isEqualTo(me);
        assertThat(FortyTwoLinkIntent.linked(request)).isTrue();

        MockHttpServletResponse response = new MockHttpServletResponse();
        new FortyTwoLoginSuccess(secondFactor).onAuthenticationSuccess(request, response,
            new OAuth2AuthenticationToken((ClubroomOAuth2User) user, user.getAuthorities(), "fortytwo"));
        assertThat(response.getRedirectedUrl()).isEqualTo("/settings/security?linked=forty-two");
    }

    @Test
    void whenTheSecondFactorCantBeCheckedNobodyStaysSignedIn() {
        WithCode other = accountWithACode();
        TwoFactorService broken = Mockito.mock(TwoFactorService.class);
        Mockito.when(broken.isOn(Mockito.any())).thenThrow(new IllegalStateException("database down"));
        SecondFactorSessions failing = new SecondFactorSessions(broken, repository, clock);
        MockHttpServletRequest request = browser(new MockHttpSession());
        MockHttpServletResponse response = new MockHttpServletResponse();
        repository.saveContext(new SecurityContextImpl(other.full()), request, response);

        assertThatThrownBy(() -> new FortyTwoLoginSuccess(failing).onAuthenticationSuccess(request, response, other.full()))
            .isInstanceOf(IllegalStateException.class);
        assertThat(repository.loadDeferredContext(request).get().getAuthentication()).isNull();
    }

    private static byte[] base32(String text) {
        String alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        int buffer = 0;
        int bits = 0;
        for (char c : text.toCharArray()) {
            buffer = (buffer << 5) | alphabet.indexOf(c);
            bits += 5;
            if (bits >= 8) {
                out.write((buffer >> (bits - 8)) & 0xff);
                bits -= 8;
            }
        }
        return out.toByteArray();
    }
}
