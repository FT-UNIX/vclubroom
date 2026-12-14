package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasItem;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;

import com.jayway.jsonpath.JsonPath;
import com.nimbusds.jose.crypto.RSASSAVerifier;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Base64;
import java.util.Date;
import jakarta.servlet.http.Cookie;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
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
import org.springframework.session.Session;
import org.springframework.session.SessionRepository;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.util.UriComponentsBuilder;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.FortyTwoProfile;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.infrastructure.security.SecondFactorSessions;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * OpenID Connect (E28-S01, E28-S02 claims): discovery, RS256 ID tokens signed by the configured key and verifiable with the JWKS, the
 * next key published before a switch, nonce, PKCE; and the claims first-party platforms need (E28-S02, E28-S04).
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class OidcIntegrationTests {

    private static final String CALLBACK = "http://127.0.0.1:8090/auth/callback";
    private static final KeyPair CURRENT = rsa();
    private static final KeyPair NEXT = rsa();

    @DynamicPropertySource
    static void keys(DynamicPropertyRegistry registry) {
        registry.add("app.oidc.signing-key", () -> pem(CURRENT).replace("\n", "\\n"));   // one line, as in a .env
        registry.add("app.oidc.next-signing-key", () -> pem(NEXT));
    }

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    RegisteredClientRepository clients;

    @Autowired
    PasswordEncoder passwords;

    @Value("${app.public-url}")
    String issuer;

    @Autowired
    @SuppressWarnings("rawtypes")
    SessionRepository sessions;

    /** A browser session (in Redis, as the app keeps them) whose sign-in happened as amr says, just now. */
    @SuppressWarnings("unchecked")
    private Cookie signedIn(String amr) {
        Session session = sessions.createSession();
        session.setAttribute(SecondFactorSessions.AMR, amr);
        session.setAttribute(SecondFactorSessions.AUTH_TIME, Instant.now());
        sessions.save(session);
        return new Cookie("SESSION", Base64.getEncoder().encodeToString(session.getId().getBytes(StandardCharsets.UTF_8)));
    }

    @Test
    void discoveryNamesTheIssuerKeysAndPkce() throws Exception {
        mvc.perform(get("/.well-known/openid-configuration"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.issuer").value(issuer))
            .andExpect(jsonPath("$.authorization_endpoint").value(issuer + "/oauth2/authorize"))
            .andExpect(jsonPath("$.token_endpoint").value(issuer + "/oauth2/token"))
            .andExpect(jsonPath("$.jwks_uri").value(issuer + "/oauth2/jwks"))
            .andExpect(jsonPath("$.code_challenge_methods_supported", hasItem("S256")))
            .andExpect(jsonPath("$.id_token_signing_alg_values_supported", hasItem("RS256")))
            .andExpect(jsonPath("$.token_endpoint_auth_methods_supported", hasItem("client_secret_basic")));

        JWKSet jwks = JWKSet.parse(mvc.perform(get("/oauth2/jwks")).andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        assertThat(jwks.getKeys()).hasSize(2);                                    // the current key, then the next one
        assertThat(jwks.getKeys()).allSatisfy(key -> assertThat(key.isPrivate()).isFalse());
    }

    @Test
    void anIdTokenIsSignedByTheCurrentKeyAndCarriesTheNonce() throws Exception {
        User ada = users.save(User.createLocal("oidc-" + UUID.randomUUID().toString().substring(0, 8), "Ada",
            UUID.randomUUID() + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
        String clientId = "oidc-test-" + UUID.randomUUID().toString().substring(0, 8);
        String secret = "s3cr+t%" + UUID.randomUUID();                          // "+" and "%" survive form-encoding
        clients.save(RegisteredClient.withId(UUID.randomUUID().toString()).clientId(clientId)
            .clientSecret(passwords.encode(secret))
            .clientAuthenticationMethod(ClientAuthenticationMethod.CLIENT_SECRET_BASIC)
            .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE)
            .redirectUri(CALLBACK).scope("openid").scope("platform:identity")                // U-23: the 42 details by scope
            .clientSettings(ClientSettings.builder().requireProofKey(true).requireAuthorizationConsent(false).build())
            .build());
        String verifier = UUID.randomUUID() + "-" + UUID.randomUUID();
        String nonce = UUID.randomUUID().toString();

        String redirect = mvc.perform(get("/oauth2/authorize").queryParam("response_type", "code").queryParam("client_id", clientId)
                .queryParam("redirect_uri", CALLBACK).queryParam("scope", "openid platform:identity").queryParam("state", "st").queryParam("nonce", nonce)
                .queryParam("code_challenge", challenge(verifier)).queryParam("code_challenge_method", "S256")
                .cookie(signedIn("pwd otp"))
                .with(user(ada.id(), false)))
            .andExpect(status().is3xxRedirection()).andReturn().getResponse().getRedirectedUrl();
        assertThat(redirect).startsWith(CALLBACK + "?code=");
        String code = query(redirect, "code");

        String basic = "Basic " + Base64.getEncoder().encodeToString((form(clientId) + ":" + form(secret)).getBytes(StandardCharsets.UTF_8));
        String tokens = mvc.perform(post("/oauth2/token").header(HttpHeaders.AUTHORIZATION, basic)
                .param("grant_type", "authorization_code").param("code", code).param("redirect_uri", CALLBACK)
                .param("client_id", clientId)                                                // alongside Basic, as UC.OS sends it
                .param("code_verifier", verifier))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();

        SignedJWT idToken = SignedJWT.parse(JsonPath.read(tokens, "$.id_token"));
        assertThat(idToken.getHeader().getAlgorithm().getName()).isEqualTo("RS256");
        JWKSet jwks = JWKSet.parse(mvc.perform(get("/oauth2/jwks")).andReturn().getResponse().getContentAsString());
        RSAKey signer = (RSAKey) jwks.getKeyByKeyId(idToken.getHeader().getKeyID());
        assertThat(signer).as("the ID token's kid is in the JWKS").isNotNull();
        assertThat(signer.toRSAPublicKey()).isEqualTo(CURRENT.getPublic());          // signed by the current key, not the next
        assertThat(idToken.verify(new RSASSAVerifier(signer))).isTrue();

        JWTClaimsSet claims = idToken.getJWTClaimsSet();
        assertThat(claims.getIssuer()).isEqualTo(issuer);
        assertThat(claims.getAudience()).contains(clientId);
        assertThat(claims.getSubject()).isNotBlank();
        assertThat(claims.getStringClaim("nonce")).isEqualTo(nonce);
        assertThat(claims.getExpirationTime()).isAfter(new Date());
        assertThat(claims.getIssueTime()).isNotNull();
        assertThat(claims.getClaim("auth_time")).as("when the sign-in completed (E28-S04), a JSON number")
            .isInstanceOf(Number.class);

        // E28-S02: the claims first-party platforms need, with UC.OS's types. Ada is a local account.
        assertThat(claims.getSubject()).isEqualTo(ada.id().toString());
        assertThat(claims.getClaim("status")).isEqualTo("active");
        assertThat(claims.getClaim("ft_linked")).isEqualTo(false);                               // a JSON boolean
        assertThat(claims.getClaim("preferred_username")).isEqualTo(ada.login());
        assertThat(claims.getClaim("login")).as("only when linked to 42").isNull();
        assertThat(claims.getClaim("ft_active")).isNull();
        assertThat(claims.getStringListClaim("amr")).containsExactly("pwd", "otp");                // a JSON array

        mvc.perform(post("/oauth2/token").header(HttpHeaders.AUTHORIZATION, basic)
                .param("grant_type", "authorization_code").param("code", code).param("redirect_uri", CALLBACK)
                .param("code_verifier", "not-the-verifier"))
            .andExpect(status().isBadRequest());                                                // codes and PKCE work once
    }

    @Test
    void aFortyTwoAccountIsLinkedWithItsLoginAndActiveState() throws Exception {
        long ftId = Math.abs(UUID.randomUUID().getMostSignificantBits() % 1_000_000_000L);
        String login = "ft" + Long.toString(ftId, 36);
        User student = users.save(User.registerFromFortyTwo(new FortyTwoProfile(ftId, login, login + "@student.example", "Stu Dent", null,
            2024, "october", false, false, List.of("Lisboa"), List.of("42cursus"), true), Instant.now(), false));
        JWTClaimsSet claims = idTokenFor(student, "ext");
        assertThat(claims.getClaim("ft_linked")).isEqualTo(true);
        assertThat(claims.getClaim("login")).isEqualTo(login);
        assertThat(claims.getClaim("preferred_username")).isEqualTo(login);
        assertThat(claims.getClaim("ft_active")).isEqualTo(true);                               // a JSON boolean
        assertThat(claims.getStringListClaim("amr")).containsExactly("ext");
    }

    @Autowired
    pt.vclubroom.identity.application.OAuthAppService apps;

    /** E31-S01: an app made in Settings › Your apps signs people in after their consent, with the standard claims only. */
    @Test
    void anAppSignsPeopleInAfterConsentWithTheStandardClaimsOnly() throws Exception {
        User owner = users.save(User.createLocal("oidc-" + UUID.randomUUID().toString().substring(0, 8), "Omar",
            UUID.randomUUID() + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
        User ada = users.save(User.createLocal("oidc-" + UUID.randomUUID().toString().substring(0, 8), "Ada Lovelace",
            UUID.randomUUID() + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
        var app = apps.register(owner.id(), new pt.vclubroom.identity.application.AppDetails("Club site", null, null, List.of(CALLBACK)), true);
        String clientId = app.app().clientId();
        String verifier = UUID.randomUUID() + "-" + UUID.randomUUID();

        // "openid" alone asks for consent too, and the consent page shows it.
        String consentPage = mvc.perform(appAuthorize(clientId, verifier).cookie(signedIn("pwd")).with(user(ada.id(), false)))
            .andExpect(status().is3xxRedirection()).andReturn().getResponse().getRedirectedUrl();
        assertThat(consentPage).contains("/oauth/consent?");
        mvc.perform(get("/api/oauth/consent").param("client_id", clientId).param("scope", "openid").with(user(ada.id(), false)))
            .andExpect(jsonPath("$.scopes[0]").value("openid"));
        String back = JsonPath.read(mvc.perform(post("/oauth2/authorize").cookie(pt.vclubroom.TestRequests.proven(sessions, java.time.Instant.now())).param("client_id", clientId).param("state", query(consentPage, "state"))
                .param("scope", "openid").accept(MediaType.APPLICATION_JSON).with(user(ada.id(), false)))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString(), "$.redirectUri");
        assertThat(back).startsWith(CALLBACK + "?code=");

        String basic = "Basic " + Base64.getEncoder().encodeToString((clientId + ":" + app.clientSecret()).getBytes(StandardCharsets.UTF_8));
        String tokens = mvc.perform(post("/oauth2/token").header(HttpHeaders.AUTHORIZATION, basic).param("grant_type", "authorization_code")
                .param("code", query(back, "code")).param("redirect_uri", CALLBACK).param("code_verifier", verifier))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        JWTClaimsSet claims = SignedJWT.parse(JsonPath.read(tokens, "$.id_token")).getJWTClaimsSet();
        assertThat(claims.getSubject()).isEqualTo(ada.id().toString());
        assertThat(claims.getClaim("preferred_username")).isEqualTo(ada.login());
        assertThat(claims.getClaim("name")).isEqualTo("Ada Lovelace");
        assertThat(claims.getStringListClaim("amr")).containsExactly("pwd");
        assertThat(claims.getClaims()).doesNotContainKeys("status", "ft_linked", "ft_active", "login");   // first-party only

        // Allowed once, it isn't asked again.
        String again = mvc.perform(appAuthorize(clientId, verifier).cookie(signedIn("pwd")).with(user(ada.id(), false)))
            .andReturn().getResponse().getRedirectedUrl();
        assertThat(again).startsWith(CALLBACK + "?code=");
    }

    /** E31-S01: Cancel on the consent page means no sign-in, even though "openid" needs nothing else. */
    @Test
    void cancellingConsentMeansNoSignIn() throws Exception {
        User owner = users.save(User.createLocal("oidc-" + UUID.randomUUID().toString().substring(0, 8), "Omar",
            UUID.randomUUID() + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
        User ada = users.save(User.createLocal("oidc-" + UUID.randomUUID().toString().substring(0, 8), "Ada",
            UUID.randomUUID() + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
        var app = apps.register(owner.id(), new pt.vclubroom.identity.application.AppDetails("Club site", null, null, List.of(CALLBACK)), false);
        String consentPage = mvc.perform(appAuthorize(app.app().clientId(), UUID.randomUUID() + "-" + UUID.randomUUID())
                .cookie(signedIn("pwd")).with(user(ada.id(), false)))
            .andReturn().getResponse().getRedirectedUrl();
        String back = JsonPath.read(mvc.perform(post("/oauth2/authorize").cookie(pt.vclubroom.TestRequests.proven(sessions, java.time.Instant.now())).param("client_id", app.app().clientId())
                .param("state", query(consentPage, "state")).accept(MediaType.APPLICATION_JSON).with(user(ada.id(), false)))
            .andReturn().getResponse().getContentAsString(), "$.redirectUri");
        assertThat(back).contains("error=access_denied").doesNotContain("code=");
    }

    @Autowired
    pt.vclubroom.club.application.ClubService clubService;

    @Autowired
    pt.vclubroom.club.persistence.ClubRepository clubRepository;

    @Autowired
    pt.vclubroom.membership.api.ClubAuthorization clubAuthorization;

    @Autowired
    org.springframework.transaction.support.TransactionTemplate tx;

    private User person(String name) {
        return users.save(User.createLocal("oidc-" + UUID.randomUUID().toString().substring(0, 8), name,
            UUID.randomUUID() + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    /** An active, open club founded by founder: its id and slug. */
    private String[] club(User founder, String name) {
        var actor = new pt.vclubroom.shared.security.Actor(founder.id(), false);
        UUID id = clubService.requestCreation(actor, new pt.vclubroom.club.application.CreateClubCommand(
            name + " " + UUID.randomUUID().toString().substring(0, 6), null, null, "Tech", List.of())).id();
        clubService.approve(new pt.vclubroom.shared.security.Actor(UUID.randomUUID(), true), id);
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).until(() -> clubAuthorization.isOwner(id, founder.id()));
        tx.executeWithoutResult(t -> clubRepository.findById(id).orElseThrow()
            .changeJoinPolicy(pt.vclubroom.club.api.JoinPolicy.OPEN, Instant.now()));
        return new String[] {id.toString(), clubRepository.findById(id).orElseThrow().slug()};
    }

    private org.springframework.test.web.servlet.ResultActions as(User who, org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder request,
                                                                  String json) throws Exception {
        return mvc.perform(request.with(user(who.id(), false)).with(pt.vclubroom.TestRequests.xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content(json));
    }

    /** Signs who in to app asking for scope and consenting to consented; the ID token's claims. */
    private JWTClaimsSet appIdToken(pt.vclubroom.identity.application.RegisteredApp app, User who, String scope, String... consented) throws Exception {
        String tokens = appTokens(app, who, scope, consented);
        lastRefresh = JsonPath.read(tokens, "$.refresh_token");
        return SignedJWT.parse(JsonPath.read(tokens, "$.id_token")).getJWTClaimsSet();
    }

    /** Signs who in to app asking for scope and consenting to consented; the token endpoint's answer. */
    private String appTokens(pt.vclubroom.identity.application.RegisteredApp app, User who, String scope, String... consented) throws Exception {
        String clientId = app.app().clientId();
        String verifier = UUID.randomUUID() + "-" + UUID.randomUUID();
        String consentPage = mvc.perform(get("/oauth2/authorize").queryParam("response_type", "code").queryParam("client_id", clientId)
                .queryParam("redirect_uri", CALLBACK).queryParam("scope", scope).queryParam("state", "st").queryParam("nonce", "n")
                .queryParam("code_challenge", challenge(verifier)).queryParam("code_challenge_method", "S256")
                .cookie(signedIn("pwd")).with(user(who.id(), false)))
            .andReturn().getResponse().getRedirectedUrl();
        String back = consentPage;                                                 // allowed before: straight back with a code
        if (!consentPage.startsWith(CALLBACK)) {
            var answer = post("/oauth2/authorize").cookie(pt.vclubroom.TestRequests.proven(sessions, java.time.Instant.now())).param("client_id", clientId).param("state", query(consentPage, "state"))
                .accept(MediaType.APPLICATION_JSON).with(user(who.id(), false));
            for (String c : consented) {
                answer.param("scope", c);
            }
            back = JsonPath.read(mvc.perform(answer).andReturn().getResponse().getContentAsString(), "$.redirectUri");
        }
        String basic = "Basic " + Base64.getEncoder().encodeToString((clientId + ":" + app.clientSecret()).getBytes(StandardCharsets.UTF_8));
        String tokens = mvc.perform(post("/oauth2/token").header(HttpHeaders.AUTHORIZATION, basic).param("grant_type", "authorization_code")
                .param("code", query(back, "code")).param("redirect_uri", CALLBACK).param("code_verifier", verifier))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        return tokens;
    }

    @Autowired
    org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationService authorizations;

    private static String basic(pt.vclubroom.identity.application.RegisteredApp app) {
        return "Basic " + Base64.getEncoder().encodeToString((app.app().clientId() + ":" + app.clientSecret()).getBytes(StandardCharsets.UTF_8));
    }

    /**
     * #603: apps' access tokens are opaque, and /userinfo looks them up in the store (it used to decode them as JWTs and
     * answer 401 to every app). It answers with the claims of the ID token the app got: the standard ones only here.
     */
    @Test
    void userInfoAnswersAnAppWithTheClaimsOfItsIdToken() throws Exception {
        User ada = person("Ada Lovelace");
        var app = apps.register(person("Omar").id(), new pt.vclubroom.identity.application.AppDetails("Club site", null, null, List.of(CALLBACK)), true);
        String access = JsonPath.read(appTokens(app, ada, "openid", "openid"), "$.access_token");

        mvc.perform(get("/userinfo").header(HttpHeaders.AUTHORIZATION, "Bearer " + access))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.sub").value(ada.id().toString()))
            .andExpect(jsonPath("$.preferred_username").value(ada.login()))
            .andExpect(jsonPath("$.name").value("Ada Lovelace"))
            .andExpect(jsonPath("$.status").doesNotExist())                                   // first-party only
            .andExpect(jsonPath("$.ft_linked").doesNotExist())
            .andExpect(jsonPath("$.login").doesNotExist())
            .andExpect(jsonPath("$.clubs").doesNotExist())
            .andExpect(jsonPath("$.amr").doesNotExist())                                      // about the token, not the person
            .andExpect(jsonPath("$.nonce").doesNotExist())
            .andExpect(jsonPath("$.aud").doesNotExist());

        mvc.perform(post("/oauth2/revoke").header(HttpHeaders.AUTHORIZATION, basic(app)).param("token", access)).andExpect(status().isOk());
        mvc.perform(get("/userinfo").header(HttpHeaders.AUTHORIZATION, "Bearer " + access))
            .andExpect(status().isUnauthorized())
            .andExpect(header().string(HttpHeaders.WWW_AUTHENTICATE, org.hamcrest.Matchers.containsString("invalid_token")));
    }

    /** #603: the 42 details come to /userinfo too when the person allowed platform:identity, as in the ID token. */
    @Test
    void userInfoCarriesTheFortyTwoDetailsWithConsentToPlatformIdentity() throws Exception {
        User ada = person("Ada");
        var app = apps.register(person("Omar").id(), new pt.vclubroom.identity.application.AppDetails("Club site", null, null, List.of(CALLBACK)), true);
        String access = JsonPath.read(appTokens(app, ada, "openid platform:identity", "openid", "platform:identity"), "$.access_token");
        mvc.perform(get("/userinfo").header(HttpHeaders.AUTHORIZATION, "Bearer " + access))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.sub").value(ada.id().toString()))
            .andExpect(jsonPath("$.status").value("active"))
            .andExpect(jsonPath("$.ft_linked").value(false));
    }

    /** #603: once the account is no longer active (here disabled by an admin), its apps' tokens get nothing from /userinfo. */
    @Test
    void userInfoRefusesTheTokenOfAnAccountNoLongerActive() throws Exception {
        User ada = person("Ada");
        var app = apps.register(person("Omar").id(), new pt.vclubroom.identity.application.AppDetails("Club site", null, null, List.of(CALLBACK)), true);
        String access = JsonPath.read(appTokens(app, ada, "openid", "openid"), "$.access_token");
        mvc.perform(get("/userinfo").header(HttpHeaders.AUTHORIZATION, "Bearer " + access)).andExpect(status().isOk());

        User stored = users.findById(ada.id()).orElseThrow();
        stored.disable(Instant.now());
        users.save(stored);
        mvc.perform(get("/userinfo").header(HttpHeaders.AUTHORIZATION, "Bearer " + access))
            .andExpect(status().isUnauthorized())
            .andExpect(header().string(HttpHeaders.WWW_AUTHENTICATE, org.hamcrest.Matchers.containsString("invalid_token")));
    }

    /** #603: an access token past its expiry is refused, though still in the store. */
    @Test
    void userInfoRefusesAnExpiredAccessToken() throws Exception {
        User ada = person("Ada");
        var app = apps.register(person("Omar").id(), new pt.vclubroom.identity.application.AppDetails("Club site", null, null, List.of(CALLBACK)), true);
        String access = JsonPath.read(appTokens(app, ada, "openid", "openid"), "$.access_token");
        var authorization = authorizations.findByToken(access, org.springframework.security.oauth2.server.authorization.OAuth2TokenType.ACCESS_TOKEN);
        var token = authorization.getAccessToken().getToken();
        Instant past = Instant.now().minus(java.time.Duration.ofHours(2));
        authorizations.save(org.springframework.security.oauth2.server.authorization.OAuth2Authorization.from(authorization)
            .token(new org.springframework.security.oauth2.core.OAuth2AccessToken(token.getTokenType(), access, past,
                past.plus(java.time.Duration.ofHours(1)), token.getScopes()))
            .build());

        mvc.perform(get("/userinfo").header(HttpHeaders.AUTHORIZATION, "Bearer " + access))
            .andExpect(status().isUnauthorized())
            .andExpect(header().string(HttpHeaders.WWW_AUTHENTICATE, org.hamcrest.Matchers.containsString("invalid_token")));
    }

    /** #603: without a token, /userinfo answers 401 with a Bearer challenge, even to a browser; /oauth2/authorize still sends browsers to sign in. */
    @Test
    void userInfoWithoutATokenIsUnauthorizedNotARedirect() throws Exception {
        mvc.perform(get("/userinfo"))
            .andExpect(status().isUnauthorized())
            .andExpect(header().string(HttpHeaders.WWW_AUTHENTICATE, org.hamcrest.Matchers.startsWith("Bearer")));
        mvc.perform(get("/userinfo").accept(MediaType.TEXT_HTML))
            .andExpect(status().isUnauthorized())
            .andExpect(header().string(HttpHeaders.WWW_AUTHENTICATE, org.hamcrest.Matchers.startsWith("Bearer")));
        mvc.perform(get("/userinfo").header(HttpHeaders.AUTHORIZATION, "Bearer not-a-token"))
            .andExpect(status().isUnauthorized())
            .andExpect(header().string(HttpHeaders.WWW_AUTHENTICATE, org.hamcrest.Matchers.containsString("invalid_token")));

        var app = apps.register(person("Omar").id(), new pt.vclubroom.identity.application.AppDetails("Club site", null, null, List.of(CALLBACK)), true);
        mvc.perform(appAuthorize(app.app().clientId(), UUID.randomUUID() + "-" + UUID.randomUUID()).accept(MediaType.TEXT_HTML))
            .andExpect(status().is3xxRedirection())
            .andExpect(header().string(HttpHeaders.LOCATION, org.hamcrest.Matchers.containsString("returnTo=")));
    }

    /** #603: a token without "openid" is refused with insufficient_scope, Spring Authorization Server's 403. */
    @Test
    void userInfoNeedsTheOpenidScope() throws Exception {
        User ada = person("Ada");
        var app = apps.register(person("Omar").id(), new pt.vclubroom.identity.application.AppDetails("Club site", null, null, List.of(CALLBACK)), true);
        String access = JsonPath.read(appTokens(app, ada, "forum:read", "forum:read"), "$.access_token");
        mvc.perform(get("/userinfo").header(HttpHeaders.AUTHORIZATION, "Bearer " + access))
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.error").value("insufficient_scope"));
    }

    private String lastRefresh;

    @SuppressWarnings("unchecked")
    private static Map<String, Object> entry(JWTClaimsSet claims, String slug) {
        return ((List<Map<String, Object>>) claims.getClaim("clubs")).stream().filter(e -> slug.equals(e.get("slug"))).findFirst().orElse(null);
    }

    /** E31-S02: with "clubs:roles", the ID token lists my active clubs: owner, permissions (all for owners, U-17), role names. */
    @Test
    void clubsAndRolesComeWithConsentToClubsRoles() throws Exception {
        User olga = person("Olga Owner");
        User mo = person("Mo Moderator");
        User mel = person("Mel Member");
        String[] club = club(olga, "Unix");
        String[] gone = club(olga, "Gone");
        as(mo, post("/api/clubs/{id}/join", club[0]), "{}").andExpect(status().isCreated());
        as(mel, post("/api/clubs/{id}/join", club[0]), "{}").andExpect(status().isCreated());
        String roleId = JsonPath.read(as(olga, post("/api/clubs/{id}/roles", club[0]),
            "{\"name\":\"Moderators\",\"permissions\":[\"CONTENT_MODERATE\"]}").andReturn().getResponse().getContentAsString(), "$.id");
        as(olga, org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put("/api/clubs/{id}/members/{userId}/roles", club[0], mo.id()),
            "{\"roleIds\":[\"" + roleId + "\"]}").andExpect(status().is2xxSuccessful());
        clubService.archive(new pt.vclubroom.shared.security.Actor(UUID.randomUUID(), true), UUID.fromString(gone[0]), "Done");
        var app = apps.register(person("Dev").id(), new pt.vclubroom.identity.application.AppDetails("Unix blog", null, null, List.of(CALLBACK)), true);

        var owner = entry(appIdToken(app, olga, "openid clubs:roles", "openid", "clubs:roles"), club[1]);
        assertThat(owner).containsEntry("owner", true).containsEntry("roles", List.of())
            .containsEntry("permissions", java.util.Arrays.stream(pt.vclubroom.membership.api.ClubPermission.values()).map(Enum::name).toList());
        JWTClaimsSet moClaims = appIdToken(app, mo, "openid clubs:roles", "openid", "clubs:roles");
        assertThat(entry(moClaims, club[1])).containsEntry("owner", false)
            .containsEntry("permissions", List.of("CONTENT_MODERATE")).containsEntry("roles", List.of("Moderators"));
        assertThat(entry(appIdToken(app, mel, "openid clubs:roles", "openid", "clubs:roles"), club[1]))
            .containsEntry("owner", false).containsEntry("permissions", List.of()).containsEntry("roles", List.of());
        assertThat(entry(appIdToken(app, olga, "openid clubs:roles", "openid", "clubs:roles"), gone[1])).as("archived").isNull();

        // A refresh brings fresh claims: Mo loses the role.
        as(olga, org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put("/api/clubs/{id}/members/{userId}/roles", club[0], mo.id()),
            "{\"roleIds\":[]}").andExpect(status().is2xxSuccessful());
        appIdToken(app, mo, "openid clubs:roles", "openid", "clubs:roles");
        String basic = "Basic " + Base64.getEncoder().encodeToString((app.app().clientId() + ":" + app.clientSecret()).getBytes(StandardCharsets.UTF_8));
        String refreshed = mvc.perform(post("/oauth2/token").header(HttpHeaders.AUTHORIZATION, basic)
                .param("grant_type", "refresh_token").param("refresh_token", lastRefresh))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        assertThat(entry(SignedJWT.parse(JsonPath.read(refreshed, "$.id_token")).getJWTClaimsSet(), club[1]))
            .containsEntry("permissions", List.of()).containsEntry("roles", List.of());
    }

    /**
     * U-23: any app may ask for platform:identity and gets the 42 details once the person allows it; "trusted" is only a
     * Verified mark an admin sets, and changes nothing about claims.
     */
    @Test
    void anyAppGetsTheFortyTwoDetailsWithConsentToPlatformIdentity() throws Exception {
        User ada = person("Ada Trusted");
        var app = apps.register(person("Dev").id(), new pt.vclubroom.identity.application.AppDetails("UC.OS", null, null, List.of(CALLBACK)), true);
        String clientId = app.app().clientId();

        mvc.perform(get("/api/oauth/consent").param("client_id", clientId).param("scope", "openid platform:identity").with(user(ada.id(), false)))
            .andExpect(jsonPath("$.scopes", org.hamcrest.Matchers.contains("openid", "platform:identity")))
            .andExpect(jsonPath("$.verified").value(false));
        JWTClaimsSet claims = appIdToken(app, ada, "openid platform:identity", "openid", "platform:identity");
        assertThat(claims.getClaim("status")).isEqualTo("active");
        assertThat(claims.getClaim("ft_linked")).isEqualTo(false);
        assertThat(claims.getClaim("preferred_username")).isEqualTo(ada.handle());

        UUID admin = UUID.randomUUID();
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/admin/apps/{id}", app.app().id())
                .with(user(ada.id(), false)).with(pt.vclubroom.TestRequests.xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content("{\"trusted\":true}"))
            .andExpect(status().isForbidden());
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/admin/apps/{id}", app.app().id())
                .with(user(admin, true)).with(pt.vclubroom.TestRequests.xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content("{\"trusted\":true}"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_REQUIRED"));      // #496
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/admin/apps/{id}", app.app().id())
                .with(user(admin, true)).with(pt.vclubroom.TestRequests.xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"trusted\":true,\"reason\":\"The club platform we use\"}"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.trusted").value(true));
        mvc.perform(get("/api/oauth/consent").param("client_id", clientId).param("scope", "openid").with(user(ada.id(), false)))
            .andExpect(jsonPath("$.verified").value(true));

        // Signing in without platform:identity: the standard claims only, verified or not.
        User bob = person("Bob");
        assertThat(appIdToken(app, bob, "openid", "openid").getClaims()).doesNotContainKey("status");
    }

    @Test
    void noClubsWithoutConsentToClubsRoles() throws Exception {
        User olga = person("Olga Owner");
        club(olga, "Quiet");
        var app = apps.register(person("Dev").id(), new pt.vclubroom.identity.application.AppDetails("Blog", null, null, List.of(CALLBACK)), true);
        assertThat(appIdToken(app, olga, "openid clubs:roles", "openid").getClaims()).doesNotContainKey("clubs");   // declined
        User other = person("Otto");
        assertThat(appIdToken(app, other, "openid", "openid").getClaims()).doesNotContainKey("clubs");                // not asked
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder appAuthorize(String clientId, String verifier) throws Exception {
        return get("/oauth2/authorize").queryParam("response_type", "code").queryParam("client_id", clientId)
            .queryParam("redirect_uri", CALLBACK).queryParam("scope", "openid").queryParam("state", "st").queryParam("nonce", "n")
            .queryParam("code_challenge", challenge(verifier)).queryParam("code_challenge_method", "S256");
    }

    /** The whole flow for one person, signed in as amr says; the verified ID token's claims. */
    private JWTClaimsSet idTokenFor(User who, String amr) throws Exception {
        String clientId = "oidc-test-" + UUID.randomUUID().toString().substring(0, 8);
        String secret = UUID.randomUUID().toString();
        clients.save(RegisteredClient.withId(UUID.randomUUID().toString()).clientId(clientId).clientSecret(passwords.encode(secret))
            .clientAuthenticationMethod(ClientAuthenticationMethod.CLIENT_SECRET_BASIC)
            .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE).redirectUri(CALLBACK).scope("openid").scope("platform:identity")
            .clientSettings(ClientSettings.builder().requireProofKey(true).requireAuthorizationConsent(false).build()).build());
        String verifier = UUID.randomUUID() + "-" + UUID.randomUUID();
        String redirect = mvc.perform(get("/oauth2/authorize").queryParam("response_type", "code").queryParam("client_id", clientId)
                .queryParam("redirect_uri", CALLBACK).queryParam("scope", "openid platform:identity").queryParam("state", "st").queryParam("nonce", "n")
                .queryParam("code_challenge", challenge(verifier)).queryParam("code_challenge_method", "S256")
                .cookie(signedIn(amr))
                .with(user(who.id(), false)))
            .andReturn().getResponse().getRedirectedUrl();
        String basic = "Basic " + Base64.getEncoder().encodeToString((clientId + ":" + secret).getBytes(StandardCharsets.UTF_8));
        String tokens = mvc.perform(post("/oauth2/token").header(HttpHeaders.AUTHORIZATION, basic).param("grant_type", "authorization_code")
                .param("code", query(redirect, "code")).param("redirect_uri", CALLBACK).param("code_verifier", verifier))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        SignedJWT idToken = SignedJWT.parse(JsonPath.read(tokens, "$.id_token"));
        assertThat(idToken.verify(new RSASSAVerifier((RSAKey) JWKSet.parse(mvc.perform(get("/oauth2/jwks")).andReturn().getResponse()
            .getContentAsString()).getKeyByKeyId(idToken.getHeader().getKeyID())))).isTrue();
        return idToken.getJWTClaimsSet();
    }

    private static String form(String value) {
        return java.net.URLEncoder.encode(value, StandardCharsets.UTF_8);
    }

    private static String query(String url, String name) {
        String value = UriComponentsBuilder.fromUriString(url).build().getQueryParams().getFirst(name);
        return value == null ? null : URLDecoder.decode(value, StandardCharsets.UTF_8);
    }

    private static String challenge(String verifier) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII));
        return Base64.getUrlEncoder().withoutPadding().encodeToString(digest);
    }

    private static KeyPair rsa() {
        try {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
            generator.initialize(2048);
            return generator.generateKeyPair();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static String pem(KeyPair pair) {
        String base64 = Base64.getMimeEncoder(64, "\n".getBytes(StandardCharsets.US_ASCII)).encodeToString(pair.getPrivate().getEncoded());
        return "-----BEGIN PRIVATE KEY-----\n" + base64 + "\n-----END PRIVATE KEY-----\n";
    }
}
