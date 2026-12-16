package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import com.nimbusds.jwt.SignedJWT;
import jakarta.servlet.http.Cookie;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Base64;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.ClientAuthenticationMethod;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClient;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClientRepository;
import org.springframework.security.oauth2.server.authorization.settings.ClientSettings;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.web.util.UriComponentsBuilder;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * Re-authentication (E28-S04): prompt=login, or a max_age older than the sign-in, ends the session and goes through
 * /login again, coming back without those parameters; a fresh enough sign-in carries on; auth_time is the sign-in's.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ReauthenticationIntegrationTests {

    private static final String CALLBACK = "http://127.0.0.1:8090/auth/callback";

    @DynamicPropertySource
    static void key(DynamicPropertyRegistry registry) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        String label = "PRIVATE " + "KEY";
        String pem = "-----BEGIN " + label + "-----\n" + Base64.getMimeEncoder().encodeToString(generator.generateKeyPair().getPrivate().getEncoded())
            + "\n-----END " + label + "-----\n";
        registry.add("app.oidc.signing-key", () -> pem);
    }

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    RegisteredClientRepository clients;

    @Autowired
    PasswordEncoder passwords;

    @Autowired
    org.springframework.data.redis.core.StringRedisTemplate redis;

    private String clientId;
    private String secret;
    private User ada;

    @BeforeEach
    void setUp() {
        clientId = "reauth-" + UUID.randomUUID().toString().substring(0, 8);
        secret = UUID.randomUUID().toString();
        clients.save(RegisteredClient.withId(UUID.randomUUID().toString()).clientId(clientId).clientSecret(passwords.encode(secret))
            .clientAuthenticationMethod(ClientAuthenticationMethod.CLIENT_SECRET_BASIC)
            .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE).redirectUri(CALLBACK).scope("openid")
            .clientSettings(ClientSettings.builder().requireProofKey(true).requireAuthorizationConsent(false).build()).build());
        String login = "re-" + UUID.randomUUID().toString().substring(0, 8);
        ada = users.save(User.createLocal(login, "Ada", login + "@example.test", "{noop}secret", PlatformRole.USER, Instant.now()));
    }

    /** A real password sign-in: the session cookie, in Redis, with when and how it happened. */
    private Cookie signIn() throws Exception {
        return mvc.perform(post("/api/auth/login").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"%s\",\"password\":\"secret\"}".formatted(ada.login())))
            .andExpect(status().isOk()).andReturn().getResponse().getCookie("SESSION");
    }

    /** #1610 B: a session as the Rust backend writes it (ARCHITECTURE.md §16), signed in at {@code signedIn}; its cookie. */
    private Cookie rustSession(Instant signedIn) {
        String cookie = UUID.randomUUID().toString().replace("-", "") + UUID.randomUUID().toString().replace("-", "");
        String hash = pt.vclubroom.identity.application.RustSessions.hash(cookie);
        java.util.function.Function<Instant, String> at = pt.vclubroom.identity.application.RustSessions.INSTANT::format;
        redis.opsForHash().putAll("vclubroom:rs:session:" + hash, java.util.Map.of("v", "1", "userId", ada.id().toString(),
            "factor", "done", "started", at.apply(signedIn), "lastActive", at.apply(Instant.now()), "authTime", at.apply(signedIn),
            "amr", "pwd", "lastProof", at.apply(signedIn)));
        redis.expire("vclubroom:rs:session:" + hash, java.time.Duration.ofDays(14));
        redis.opsForSet().add("vclubroom:rs:user:" + ada.id(), hash);
        return new Cookie(pt.vclubroom.identity.application.RustSessions.COOKIE, cookie);
    }

    private MockHttpServletRequestBuilder authorize(String verifier, String... extra) throws Exception {
        MockHttpServletRequestBuilder request = get("/oauth2/authorize").queryParam("response_type", "code").queryParam("client_id", clientId)
            .queryParam("redirect_uri", CALLBACK).queryParam("scope", "openid").queryParam("state", "st").queryParam("nonce", "n")
            .queryParam("code_challenge", challenge(verifier)).queryParam("code_challenge_method", "S256");
        for (int i = 0; i < extra.length; i += 2) {
            request.queryParam(extra[i], extra[i + 1]);
        }
        return request;
    }

    /**
     * #1610 B, the code review's must-fix: prompt=login and max_age end a Rust session too, the record and its cookie,
     * so /login doesn't send the person straight back signed in with no password.
     */
    @Test
    void promptLoginAndMaxAgeEndARustSessionToo() throws Exception {
        for (String[] ask : java.util.List.of(new String[] {"prompt", "login"}, new String[] {"max_age", "0"})) {
            Cookie rust = rustSession(Instant.now().minusSeconds(3600));
            String key = "vclubroom:rs:session:" + pt.vclubroom.identity.application.RustSessions.hash(rust.getValue());
            var response = mvc.perform(authorize(UUID.randomUUID().toString(), ask).cookie(rust))
                .andExpect(status().is3xxRedirection()).andReturn().getResponse();
            assertThat(response.getRedirectedUrl()).as(ask[0]).startsWith("/login?returnTo=");
            assertThat(redis.hasKey(key)).as(ask[0] + ": the record is gone").isFalse();
            assertThat(response.getHeaders(HttpHeaders.SET_COOKIE)).as(ask[0])
                .anyMatch(c -> c.startsWith(pt.vclubroom.identity.application.RustSessions.COOKIE + "=") && c.contains("Max-Age=0"));
            mvc.perform(get("/api/me").cookie(rust)).andExpect(status().isUnauthorized());
        }
    }

    /** #1610 B: a Rust session within max_age carries on, and the ID token's auth_time is its sign-in. */
    @Test
    void aRustSessionsSignInIsTheIdTokensAuthTime() throws Exception {
        Instant signedIn = Instant.now().minusSeconds(60).truncatedTo(java.time.temporal.ChronoUnit.MILLIS);
        Cookie rust = rustSession(signedIn);
        String verifier = UUID.randomUUID().toString();
        String code = query(mvc.perform(authorize(verifier, "max_age", "3600").cookie(rust)).andExpect(status().is3xxRedirection())
            .andReturn().getResponse().getRedirectedUrl(), "code");
        long authTime = SignedJWT.parse(idToken(code, verifier)).getJWTClaimsSet().getLongClaim("auth_time");
        assertThat(authTime).isEqualTo(signedIn.getEpochSecond());
    }

    @Test
    void promptLoginEndsTheSessionAndComesBackWithoutIt() throws Exception {
        Cookie session = signIn();
        String verifier = UUID.randomUUID().toString();
        String login = mvc.perform(authorize(verifier, "prompt", "login", "max_age", "0").cookie(session))
            .andExpect(status().is3xxRedirection()).andReturn().getResponse().getRedirectedUrl();
        assertThat(login).startsWith("/login?returnTo=");
        String back = URLDecoder.decode(login.substring("/login?returnTo=".length()), StandardCharsets.UTF_8);
        assertThat(back).startsWith("/oauth2/authorize?").contains("client_id=" + clientId).contains("nonce=n")
            .doesNotContain("prompt=").doesNotContain("max_age=");
        mvc.perform(get("/api/me").cookie(session)).andExpect(status().isUnauthorized());               // the old session ended

        Cookie fresh = signIn();                                                                        // the person signs in again
        String code = query(mvc.perform(get(back).cookie(fresh)).andExpect(status().is3xxRedirection())
            .andReturn().getResponse().getRedirectedUrl(), "code");
        long authTime = SignedJWT.parse(idToken(code, verifier)).getJWTClaimsSet().getLongClaim("auth_time");
        assertThat(authTime).isBetween(Instant.now().getEpochSecond() - 30, Instant.now().getEpochSecond());
    }

    @Test
    void aSignInWithinMaxAgeCarriesOnAndAnOlderOneSignsInAgain() throws Exception {
        Cookie session = signIn();
        String within = mvc.perform(authorize(UUID.randomUUID().toString(), "max_age", "3600").cookie(session))
            .andExpect(status().is3xxRedirection()).andReturn().getResponse().getRedirectedUrl();
        assertThat(within).startsWith(CALLBACK + "?code=");
        mvc.perform(get("/api/me").cookie(session)).andExpect(status().isOk());

        Thread.sleep(1100);
        String older = mvc.perform(authorize(UUID.randomUUID().toString(), "max_age", "0").cookie(session))
            .andExpect(status().is3xxRedirection()).andReturn().getResponse().getRedirectedUrl();
        assertThat(older).startsWith("/login?returnTo=");
        mvc.perform(get("/api/me").cookie(session)).andExpect(status().isUnauthorized());
    }

    @Test
    void someoneNotSignedInGoesToLoginWithoutTheParametersToo() throws Exception {
        String login = mvc.perform(authorize(UUID.randomUUID().toString(), "prompt", "login"))
            .andExpect(status().is3xxRedirection()).andReturn().getResponse().getRedirectedUrl();
        assertThat(login).startsWith("/login?returnTo=");
        assertThat(URLDecoder.decode(login, StandardCharsets.UTF_8)).doesNotContain("prompt=");
    }

    private String idToken(String code, String verifier) throws Exception {
        String basic = "Basic " + Base64.getEncoder().encodeToString((clientId + ":" + secret).getBytes(StandardCharsets.UTF_8));
        return JsonPath.read(mvc.perform(post("/oauth2/token").header(HttpHeaders.AUTHORIZATION, basic).param("grant_type", "authorization_code")
                .param("code", code).param("redirect_uri", CALLBACK).param("code_verifier", verifier))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString(), "$.id_token");
    }

    private static String query(String url, String name) {
        String value = UriComponentsBuilder.fromUriString(url).build().getQueryParams().getFirst(name);
        return value == null ? null : URLDecoder.decode(value, StandardCharsets.UTF_8);
    }

    private static String challenge(String verifier) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII));
        return Base64.getUrlEncoder().withoutPadding().encodeToString(digest);
    }
}
