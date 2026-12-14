package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.startsWith;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.oauth2Login;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.cookie;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import jakarta.servlet.http.Cookie;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.HexFormat;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.application.ProvisionedUser;
import pt.vclubroom.identity.application.UserProvisioningService;
import pt.vclubroom.identity.domain.FortyTwoProfile;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.infrastructure.security.ClubroomOAuth2User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.ConflictException;

/**
 * Same annotations as ClubroomApplicationTests, so Spring reuses its cached context and containers.
 * Every test creates its own users with unique logins because the database is shared across tests.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class IdentityIntegrationTests {

    private static final String PASSWORD = "correct horse battery staple";

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    PasswordEncoder passwordEncoder;

    @Autowired
    UserProvisioningService provisioning;

    @Autowired
    JdbcTemplate jdbc;

    @Test
    void localLoginStartsASessionThatMeAndLogoutUse() throws Exception {
        User admin = localUser("admin", PlatformRole.ADMIN);

        Cookie session = login(admin.login(), PASSWORD)
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(admin.id().toString()))
            .andExpect(jsonPath("$.provider").value("LOCAL"))
            .andExpect(jsonPath("$.admin").value(true))
            .andReturn().getResponse().getCookie("SESSION");
        assertThat(session).isNotNull();

        mvc.perform(get("/api/me").cookie(session))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.login").value(admin.login()))
            .andExpect(jsonPath("$.displayName").value("Test admin"));

        String xsrf = xsrfToken();
        mvc.perform(post("/api/auth/logout").cookie(session, new Cookie("XSRF-TOKEN", xsrf)).header("X-XSRF-TOKEN", xsrf))
            .andExpect(status().isNoContent());

        mvc.perform(get("/api/me").cookie(session))
            .andExpect(status().isUnauthorized());

        // E46-S01: the Rust service hears of it, to drop this browser's push subscription. The cookie is the session id
        // in base64, and the hash is what the Rust side computes from the same cookie.
        String sessionId = new String(Base64.getDecoder().decode(session.getValue()), StandardCharsets.UTF_8);
        String expected = HexFormat.of().formatHex(
            MessageDigest.getInstance("SHA-256").digest(sessionId.getBytes(StandardCharsets.UTF_8)));
        List<String> hashes = jdbc.queryForList(
            "select payload->>'sessionHash' from outbox.messages where target = 'rust' and kind = 'identity.signed_out'"
                + " and payload->>'userId' = ?", String.class, admin.id().toString());
        assertThat(hashes).containsExactly(expected);
    }

    @Test
    void anonymousApiCallsDoNotCreateASession() throws Exception {
        // The SPA calls /api/me on every page while logged out; each 401 must not leave a 14-day Redis session behind.
        mvc.perform(get("/api/me"))
            .andExpect(status().isUnauthorized())
            .andExpect(cookie().doesNotExist("SESSION"));
    }

    @Test
    void wrongPasswordUnknownUserAndDisabledAccountAllGetTheSame401UntilTheRightPassword() throws Exception {
        User active = localUser("active", PlatformRole.USER);
        User disabled = localUser("disabled", PlatformRole.USER);
        disabled.disable(Instant.now());
        users.save(disabled);

        for (String[] attempt : new String[][] {
            {active.login(), "wrong password"}, {"nobody-" + suffix(), PASSWORD}, {disabled.login(), "wrong password"}}) {
            login(attempt[0], attempt[1])
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_CREDENTIALS"));
        }
        // #1215 (FD-1): only the right password learns the account is disabled, so it can't be used to find accounts.
        login(disabled.login(), PASSWORD).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ACCOUNT_DISABLED"));
    }

    @Test
    void adminUrlsNeedTheAdminRole() throws Exception {
        Cookie member = sessionOf(localUser("member", PlatformRole.USER));
        Cookie admin = sessionOf(localUser("boss", PlatformRole.ADMIN));

        mvc.perform(get("/api/admin/users").cookie(member)).andExpect(status().isForbidden());
        mvc.perform(get("/api/admin/users").cookie(admin)).andExpect(status().isOk());       // E15-S02's user list
    }

    @Test
    void loginWith42ProvisionsTheUserOnceAndMeReturnsIt() throws Exception {
        long ftId = ThreadLocalRandom.current().nextLong(1, Long.MAX_VALUE);
        String login = "ft-" + suffix();

        ProvisionedUser first = provisioning.provisionFromFortyTwo(profile(ftId, login, "First Name"));
        ProvisionedUser again = provisioning.provisionFromFortyTwo(profile(ftId, login, "Renamed At 42"));
        assertThat(again.id()).isEqualTo(first.id());   // same row, profile refreshed

        mvc.perform(get("/api/me").with(oauth2Login().oauth2User(new ClubroomOAuth2User(first.id(), login, false))))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.provider").value("FORTY_TWO"))
            .andExpect(jsonPath("$.displayName").value("Renamed At 42"))
            .andExpect(jsonPath("$.admin").value(false));
    }

    @Test
    void a42LoginCannotTakeTheLoginOfALocalAccount() {
        User local = localUser("taken", PlatformRole.USER);
        FortyTwoProfile clash = profile(ThreadLocalRandom.current().nextLong(1, Long.MAX_VALUE),
            local.login().toUpperCase(), "Clash");   // BR-23 compares logins case-insensitively

        assertThatThrownBy(() -> provisioning.provisionFromFortyTwo(clash))
            .isInstanceOfSatisfying(ConflictException.class, e -> assertThat(e.code()).isEqualTo("LOGIN_TAKEN"));
    }

    @Test
    void loginWith42RedirectsToThe42AuthorizeEndpointWithOurCallback() throws Exception {
        mvc.perform(get("/oauth2/authorization/fortytwo"))
            .andExpect(status().is3xxRedirection())
            .andExpect(header().string("Location", startsWith("https://api.intra.42.fr/oauth/authorize?")))
            // app.public-url defaults to the Vite dev server, which proxies the callback to the backend
            .andExpect(header().string("Location",
                containsString("redirect_uri=http://localhost:5173/login/oauth2/code/fortytwo")));
    }

    @Autowired
    org.springframework.data.redis.core.StringRedisTemplate redis;

    /**
     * #1165 (AW-3, AS-1): ten wrong passwords pause password logins for that name, real or not, with one identical
     * answer and no password check (the right one waits too); the owner hears once; after the pause the right one works.
     */
    /** The typed name's pause key, as LoginThrottle makes it. */
    private static String nameKey(String typed) throws Exception {
        return "password-paused:name:" + java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256")
            .digest(typed.strip().toLowerCase(java.util.Locale.ROOT).getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    }

    /**
     * The code review on #1165: a pause answers only for the name that was typed, so pausing someone's handle and then
     * trying their login name doesn't show the two are one account.
     */
    @Test
    void aPausedNameDoesntGiveAwayTheAccountsOtherName() throws Exception {
        User real = localUser("twonames", PlatformRole.USER);
        String handle = "h-" + suffix();
        jdbc.update("update identity.users set handle = ? where id = ?", handle, real.id());
        for (int i = 0; i < 10; i++) {
            login(handle, "wrong password").andExpect(status().isUnauthorized());
        }
        login(handle, "wrong password").andExpect(status().isTooManyRequests());        // that name is paused
        login(real.login(), "wrong password").andExpect(status().isUnauthorized())     // the other isn't: no tell
            .andExpect(jsonPath("$.code").value("INVALID_CREDENTIALS"));
        for (int i = 0; i < 9; i++) {                                                  // the code review: ten via the login
            login(real.login(), "wrong password").andExpect(status().isUnauthorized());
        }
        login(real.login(), "wrong password").andExpect(status().isTooManyRequests());   // pause it too: no endless guessing
        redis.delete(java.util.List.of("password-paused:" + real.id(), nameKey(handle), nameKey(real.login())));
    }

    @Test
    void tenWrongPasswordsPauseLoginsTheSameForRealAndUnknownNames() throws Exception {
        User real = localUser("paused", PlatformRole.USER);
        String unknown = "nobody-" + suffix();
        for (String name : new String[] {real.login(), unknown}) {
            for (int i = 0; i < 10; i++) {                               // all ten answered as usual
                login(name, "wrong password").andExpect(status().isUnauthorized())
                    .andExpect(jsonPath("$.code").value("INVALID_CREDENTIALS"));
            }
        }
        String[] answers = new String[2];
        int n = 0;
        for (String[] attempt : new String[][] {{real.login(), PASSWORD}, {unknown, PASSWORD}}) {
            answers[n++] = login(attempt[0], attempt[1]).andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("PASSWORD_PAUSED"))
                .andExpect(jsonPath("$.detail").value("Too many tries. Wait 15 minutes and try again, or reset your password."))
                .andExpect(header().exists("Retry-After"))
                .andReturn().getResponse().getContentAsString().replaceAll("\"instance\":\"[^\"]*\"", "");
        }
        org.assertj.core.api.Assertions.assertThat(answers[1]).isEqualTo(answers[0]);
        login(real.login().toUpperCase(java.util.Locale.ROOT), PASSWORD).andExpect(status().isTooManyRequests());  // one name
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and type = 'SIGN_IN_PAUSED'"
                + " and title = 'Someone tried to log in to your account'", Integer.class, real.id()) == 1);

        redis.delete(java.util.List.of("password-paused:" + real.id(), nameKey(real.login())));   // the 15 minutes are up
        for (int i = 0; i < 10; i++) {                                   // a second pause the same club day
            login(real.login(), "wrong password").andExpect(status().isUnauthorized());
        }
        redis.delete(java.util.List.of("password-paused:" + real.id(), nameKey(real.login())));
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and type = 'SIGN_IN_PAUSED'",
            Integer.class, real.id())).as("told once a club day").isOne();
        login("  " + real.login() + " ", PASSWORD).andExpect(status().isOk());   // stripped, as the throttle counts it
    }

    private User localUser(String prefix, PlatformRole role) {
        String login = prefix + "-" + suffix();
        return users.save(User.createLocal(login, "Test " + prefix, login + "@example.test",
            passwordEncoder.encode(PASSWORD), role, Instant.now()));
    }

    private static FortyTwoProfile profile(long ftId, String login, String displayName) {
        return new FortyTwoProfile(ftId, login, login + "@student.42lisboa.com", displayName, null,
            2023, "september", false, false, List.of("Lisboa"), List.of("42cursus"));
    }

    /**
     * #1510: the token counts only in the X-XSRF-TOKEN header. A page that set the cookie to a value it chose (any
     * sibling subdomain can) and posts a plain HTML form with that value masked in _csrf, as Spring's form handling
     * reads it, is refused, and the session stays.
     */
    @Test
    void aFormFieldIsNeverTheCsrfToken() throws Exception {
        Cookie session = sessionOf(localUser("csrf-form", PlatformRole.USER));
        String chosen = UUID.randomUUID().toString();
        mvc.perform(post("/api/auth/logout").cookie(session, new Cookie("XSRF-TOKEN", chosen))
                .contentType(MediaType.APPLICATION_FORM_URLENCODED).param("_csrf", masked(chosen)))
            .andExpect(status().isForbidden());
        mvc.perform(get("/api/me").cookie(session)).andExpect(status().isOk());
        // An attribute on the cookie, which Tomcat writes out (MockMvc's own Set-Cookie text leaves it out)
        assertThat(mvc.perform(get("/api/auth/csrf")).andReturn().getResponse().getCookie("XSRF-TOKEN").getAttribute("SameSite"))
            .isEqualTo("Strict");
    }

    /** How XorCsrfTokenRequestAttributeHandler masks a token for a form: random bytes, then them XOR the token. */
    private static String masked(String token) {
        byte[] plain = token.getBytes(StandardCharsets.UTF_8);
        byte[] random = new byte[plain.length];
        new java.security.SecureRandom().nextBytes(random);
        byte[] both = new byte[plain.length * 2];
        System.arraycopy(random, 0, both, 0, plain.length);
        for (int i = 0; i < plain.length; i++) {
            both[plain.length + i] = (byte) (random[i] ^ plain[i]);
        }
        return Base64.getUrlEncoder().encodeToString(both);
    }

    /** What the SPA does: GET /api/auth/csrf, then send the cookie back with its value in X-XSRF-TOKEN. */
    private ResultActions login(String username, String password) throws Exception {
        String xsrf = xsrfToken();
        return mvc.perform(post("/api/auth/login")
            .cookie(new Cookie("XSRF-TOKEN", xsrf))
            .header("X-XSRF-TOKEN", xsrf)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"username\":\"%s\",\"password\":\"%s\"}".formatted(username, password)));
    }

    private Cookie sessionOf(User user) throws Exception {
        return login(user.login(), PASSWORD).andExpect(status().isOk()).andReturn().getResponse().getCookie("SESSION");
    }

    private String xsrfToken() throws Exception {
        return mvc.perform(get("/api/auth/csrf")).andReturn().getResponse().getCookie("XSRF-TOKEN").getValue();
    }

    private static String suffix() {
        return UUID.randomUUID().toString().substring(0, 8);
    }
}
