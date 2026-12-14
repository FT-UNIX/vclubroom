package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.bearer;
import static pt.vclubroom.TestRequests.user;

import com.jayway.jsonpath.JsonPath;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.util.UriComponentsBuilder;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.application.AppDetails;
import pt.vclubroom.identity.application.OAuthAppService;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * First-party clients from configuration (E28-S03): uc-os signs people in with client_secret_basic (form-encoded
 * secret, client_id also in the body), consent like any app, claims without API access, refresh tokens, and nobody
 * else can ask for uc-os:connect.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class FirstPartyClientIntegrationTests {

    private static final String CALLBACK = "http://127.0.0.1:8090/auth/callback";
    private static final String SECRET = "uc+os%secret/" + UUID.randomUUID();       // survives form-encoding in Basic

    @DynamicPropertySource
    static void config(DynamicPropertyRegistry registry) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        String label = "PRIVATE " + "KEY";
        String pem = "-----BEGIN " + label + "-----\n" + Base64.getMimeEncoder().encodeToString(generator.generateKeyPair().getPrivate().getEncoded())
            + "\n-----END " + label + "-----\n";
        registry.add("app.oidc.signing-key", () -> pem);
        registry.add("app.oidc.clients.uc-os.secret", () -> SECRET);
        registry.add("app.oidc.clients.uc-os.redirect-uri", () -> CALLBACK);
    }

    @Autowired
    @SuppressWarnings("rawtypes")
    org.springframework.session.SessionRepository sessions;   // #1188: proofs live in real sessions

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    OAuthAppService apps;

    @Test
    void ucOsSignsSomeoneInAfterConsentWithClaimsAndNoApiAccess() throws Exception {
        User ada = users.save(User.createLocal("ucos-" + UUID.randomUUID().toString().substring(0, 8), "Ada",
            UUID.randomUUID() + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
        String verifier = UUID.randomUUID() + "-" + UUID.randomUUID();

        String consentPage = mvc.perform(get("/oauth2/authorize").queryParam("response_type", "code").queryParam("client_id", "uc-os")
                .queryParam("redirect_uri", CALLBACK).queryParam("scope", "openid uc-os:connect").queryParam("state", "st")
                .queryParam("nonce", "n1").queryParam("code_challenge", challenge(verifier)).queryParam("code_challenge_method", "S256")
                .with(user(ada.id(), false)))
            .andExpect(status().is3xxRedirection()).andReturn().getResponse().getRedirectedUrl();
        assertThat(consentPage).contains("/oauth/consent?");                         // asked once, like any app
        mvc.perform(get("/api/oauth/consent").param("client_id", "uc-os").param("scope", "openid uc-os:connect").with(user(ada.id(), false)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.name").value("UC.OS"))
            .andExpect(jsonPath("$.ownerName").value("Clubroom"))
            .andExpect(jsonPath("$.scopes").value(contains("uc-os:connect")));

        String back = JsonPath.read(mvc.perform(post("/oauth2/authorize").cookie(pt.vclubroom.TestRequests.proven(sessions, java.time.Instant.now())).param("client_id", "uc-os").param("state", query(consentPage, "state"))
                .param("scope", "uc-os:connect").with(user(ada.id(), false)).accept(MediaType.APPLICATION_JSON))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString(), "$.redirectUri");
        assertThat(back).startsWith(CALLBACK + "?code=");

        String basic = "Basic " + Base64.getEncoder().encodeToString(
            ("uc-os:" + URLEncoder.encode(SECRET, StandardCharsets.UTF_8)).getBytes(StandardCharsets.UTF_8));
        String tokens = mvc.perform(post("/oauth2/token").header(HttpHeaders.AUTHORIZATION, basic)
                .param("grant_type", "authorization_code").param("code", query(back, "code")).param("redirect_uri", CALLBACK)
                .param("client_id", "uc-os").param("code_verifier", verifier))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id_token").isNotEmpty())
            .andExpect(jsonPath("$.refresh_token").isNotEmpty())
            .andReturn().getResponse().getContentAsString();
        assertThat(JsonPath.<String>read(tokens, "$.scope").split(" ")).containsExactlyInAnyOrder("openid", "uc-os:connect");

        String access = JsonPath.read(tokens, "$.access_token");
        mvc.perform(get("/api/me").with(bearer(access))).andExpect(status().isForbidden());                  // claims, no API
        mvc.perform(get("/api/me/authorized-apps").with(user(ada.id(), false)))
            .andExpect(jsonPath("$[0].name").value("UC.OS"))
            .andExpect(jsonPath("$[0].scopes").value(contains("uc-os:connect")));

        mvc.perform(post("/oauth2/token").header(HttpHeaders.AUTHORIZATION, basic)
                .param("grant_type", "refresh_token").param("refresh_token", JsonPath.<String>read(tokens, "$.refresh_token")))
            .andExpect(status().isOk()).andExpect(jsonPath("$.id_token").isNotEmpty());
    }

    @Test
    void usersAppsCantAskForTheFirstPartyScopeAndUcOsIsOutsideTheAppLimit() throws Exception {
        User owner = users.save(User.createLocal("own-" + UUID.randomUUID().toString().substring(0, 8), "Owner",
            UUID.randomUUID() + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
        String clientId = apps.register(owner.id(), new AppDetails("Copycat", null, null, List.of("https://copy.example/cb")), false)
            .app().clientId();
        String verifier = UUID.randomUUID() + "-" + UUID.randomUUID();
        String redirect = mvc.perform(get("/oauth2/authorize").queryParam("response_type", "code").queryParam("client_id", clientId)
                .queryParam("redirect_uri", "https://copy.example/cb").queryParam("scope", "uc-os:connect").queryParam("state", "st")
                .queryParam("code_challenge", challenge(verifier)).queryParam("code_challenge_method", "S256").with(user(owner.id(), false)))
            .andReturn().getResponse().getRedirectedUrl();
        assertThat(redirect).startsWith("https://copy.example/cb?").contains("error=invalid_scope");
        // #1026: nor one Clubroom doesn't have; it's refused, never hidden at consent and granted
        String made = mvc.perform(get("/oauth2/authorize").queryParam("response_type", "code").queryParam("client_id", clientId)
                .queryParam("redirect_uri", "https://copy.example/cb").queryParam("scope", "forum:read dms:read").queryParam("state", "st")
                .queryParam("code_challenge", challenge(verifier)).queryParam("code_challenge_method", "S256").with(user(owner.id(), false)))
            .andReturn().getResponse().getRedirectedUrl();
        assertThat(made).startsWith("https://copy.example/cb?").contains("error=invalid_scope");
        mvc.perform(get("/api/oauth/consent").param("client_id", clientId).param("scope", "forum:read dms:read").with(user(owner.id(), false)))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("UNKNOWN_SCOPE"));
        mvc.perform(get("/api/me/apps").with(user(owner.id(), false))).andExpect(jsonPath("$[*].name").value(contains("Copycat")));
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
