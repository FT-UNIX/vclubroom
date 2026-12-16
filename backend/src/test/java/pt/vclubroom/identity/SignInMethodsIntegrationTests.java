package pt.vclubroom.identity;

import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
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
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.application.SignInMethodsService;
import pt.vclubroom.identity.domain.FortyTwoProfile;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.infrastructure.security.SecondFactorSessions;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.ConflictException;

/** E37-S01: 42 and a password on one account, with proof for every change and never without a way in. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class SignInMethodsIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    PasswordEncoder passwords;

    @Autowired
    SignInMethodsService methods;

    @Autowired
    JdbcTemplate jdbc;

    private ResultActions send(MockHttpServletRequestBuilder request, UUID as, String json) throws Exception {
        return mvc.perform(request.with(user(as, false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private static FortyTwoProfile profile(long ftId, String login) {
        return new FortyTwoProfile(ftId, login, login + "@student.42lisboa.com", "Ana", null, 2024, "march", false, false, List.of(), List.of());
    }

    @Test
    void aLocalAccountLinks42AndKeepsAWayIn() throws Exception {
        String login = "loc-" + TestRequests.suffix();
        UUID me = users.save(User.createLocal(login, "Lou", null, passwords.encode("old-password-1"), PlatformRole.USER, Instant.now())).id();
        mvc.perform(get("/api/me/sign-in-methods").with(user(me, false)))
            .andExpect(jsonPath("$.passwordSet").value(true)).andExpect(jsonPath("$.fortyTwoLinked").value(false))
            .andExpect(jsonPath("$.canRemovePassword").value(false));
        send(delete("/api/me/sign-in-methods/password"), me, "{\"password\":\"old-password-1\"}")
            .andExpect(jsonPath("$.code").value("LAST_SIGN_IN_METHOD"));
        send(delete("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"old-password-1\"}")
            .andExpect(jsonPath("$.code").value("FORTY_TWO_NOT_LINKED"));
        send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"nope\"}").andExpect(jsonPath("$.code").value("PASSWORD_WRONG"));
        send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"old-password-1\"}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.redirect").value("/oauth2/authorization/fortytwo"));

        long ftId = System.nanoTime();
        methods.completeLink(me, profile(ftId, "alogin" + TestRequests.suffix()));       // the way back from 42
        mvc.perform(get("/api/me/sign-in-methods").with(user(me, false)))
            .andExpect(jsonPath("$.fortyTwoLinked").value(true)).andExpect(jsonPath("$.fortyTwoLogin").value(org.hamcrest.Matchers.startsWith("alogin")))
            .andExpect(jsonPath("$.canUnlinkFortyTwo").value(true));
        org.assertj.core.api.Assertions.assertThat(users.findById(me).orElseThrow().login()).isEqualTo(login);   // the login stays

        UUID other = users.save(User.createLocal("oth-" + TestRequests.suffix(), "O", null, passwords.encode("x-password-1"), PlatformRole.USER, Instant.now())).id();
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> methods.completeLink(other, profile(ftId, "whoever")))
            .isInstanceOf(ConflictException.class).hasMessageContaining("another Clubroom account").hasMessageNotContaining(login);

        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and type = 'SIGN_IN_METHOD_CHANGED'", Integer.class, me) == 1);
    }

    @Test
    void a42AccountAddsAPasswordAfterAFreshSignInAndCanThenLogInWithIt() throws Exception {
        String login = "stu-" + TestRequests.suffix();
        UUID me = users.save(User.registerFromFortyTwo(profile(System.nanoTime(), login), Instant.now(), false)).id();
        send(put("/api/me/sign-in-methods/password"), me, "{\"newPassword\":\"brand-new-pass-1\"}")
            .andExpect(jsonPath("$.code").value("SIGN_IN_AGAIN"));
        mvc.perform(put("/api/me/sign-in-methods/password").with(user(me, false)).with(xsrf(mvc))
                .cookie(signedInNow())
                .contentType(MediaType.APPLICATION_JSON).content("{\"newPassword\":\"brand-new-pass-1\"}"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.passwordSet").value(true));
        String token = UUID.randomUUID().toString();                                    // the SPA's cookie and header
        mvc.perform(post("/api/auth/login").cookie(new jakarta.servlet.http.Cookie("XSRF-TOKEN", token)).header("X-XSRF-TOKEN", token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"" + login + "\",\"password\":\"brand-new-pass-1\"}"))
            .andExpect(status().is2xxSuccessful());

        send(delete("/api/me/sign-in-methods/password"), me, "{\"password\":\"brand-new-pass-1\"}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.passwordSet").value(false));
        mvc.perform(delete("/api/me/sign-in-methods/forty-two").with(user(me, false)).with(xsrf(mvc))
                .cookie(signedInNow()).contentType(MediaType.APPLICATION_JSON).content("{}"))
            .andExpect(jsonPath("$.code").value("LAST_SIGN_IN_METHOD"));
    }

    /** #1188 (SD-1): a first password logs other browsers out, unless the person keeps them. */
    @Test
    @SuppressWarnings({"rawtypes", "unchecked"})
    void aFirstPasswordLogsOtherDevicesOutUnlessKept() throws Exception {
        for (boolean keep : new boolean[] {false, true}) {
            UUID me = users.save(User.registerFromFortyTwo(profile(System.nanoTime(), "stu-" + TestRequests.suffix()), Instant.now(), false)).id();
            org.springframework.session.Session other = sessions.createSession();       // a forgotten iMac
            other.setAttribute(org.springframework.session.FindByIndexNameSessionRepository.PRINCIPAL_NAME_INDEX_NAME, me.toString());
            sessions.save(other);
            mvc.perform(put("/api/me/sign-in-methods/password").with(user(me, false)).with(xsrf(mvc)).cookie(signedInNow())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("{\"newPassword\":\"brand-new-pass-1\"" + (keep ? ",\"logOutOtherDevices\":false" : "") + "}"))
                .andExpect(status().isOk());
            org.assertj.core.api.Assertions.assertThat(sessions.findById(other.getId()) != null).as("kept: " + keep).isEqualTo(keep);
        }
    }

    @Autowired
    @SuppressWarnings("rawtypes")
    org.springframework.session.SessionRepository sessions;

    /** A real session signed in just now (Spring Session replaces MockMvc's own sessions). */
    @SuppressWarnings({"rawtypes", "unchecked"})
    private jakarta.servlet.http.Cookie signedInNow() {
        org.springframework.session.Session session = sessions.createSession();
        session.setAttribute(SecondFactorSessions.AUTH_TIME, Instant.now());
        sessions.save(session);
        return new jakarta.servlet.http.Cookie("SESSION",
            java.util.Base64.getEncoder().encodeToString(session.getId().getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    }

    /**
     * #1372: linking 42 (and unlinking it, and removing the password) takes a "Confirm it's you" from the last 10
     * minutes in place of a password; without one, 403 SIGN_IN_AGAIN opens the app's dialog. With two-factor on, the
     * password alone no longer does.
     */
    @Test
    void aRecentConfirmationStandsInForThePasswordAndTwoFactorNeedsIt() throws Exception {
        UUID me = users.save(User.createLocal("conf-" + TestRequests.suffix(), "Cy", null, passwords.encode("right-password-1"),
            PlatformRole.USER, Instant.now())).id();
        send(post("/api/me/sign-in-methods/forty-two"), me, "{}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("SIGN_IN_AGAIN"))
            .andExpect(jsonPath("$.detail").value("Confirm it's you first."));
        mvc.perform(post("/api/me/sign-in-methods/forty-two").with(user(me, false)).with(xsrf(mvc))
                .cookie(TestRequests.proven(sessions, Instant.now())).contentType(MediaType.APPLICATION_JSON).content("{}"))
            .andExpect(status().isOk());
        mvc.perform(post("/api/me/sign-in-methods/forty-two").with(user(me, false)).with(xsrf(mvc))
                .cookie(TestRequests.proven(sessions, Instant.now().minus(Duration.ofMinutes(11))))
                .contentType(MediaType.APPLICATION_JSON).content("{}"))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("SIGN_IN_AGAIN"));
        send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"right-password-1\"}").andExpect(status().isOk());
        jdbc.update("INSERT INTO identity.two_factor (user_id, secret, created_at, confirmed_at, last_used_step, failed_attempts)"
            + " VALUES (?, ?, now(), now(), 0, 0)", me, new byte[] {1});
        send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"right-password-1\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("SIGN_IN_AGAIN"));
    }

    /** #1331 (F369-7, AW-3): ten wrong passwords pause password checks for that username; the right one then waits too. */
    @Test
    void tenWrongPasswordsPauseThePasswordChecks() throws Exception {
        String login = "pause-" + TestRequests.suffix();
        UUID me = users.save(User.createLocal(login, "Pat", null, passwords.encode("right-password-1"), PlatformRole.USER, Instant.now())).id();
        for (int i = 0; i < 3; i++) {                                    // F404-4: empty ones don't count
            send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"\"}")      // #1372: "Confirm it's you"
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("SIGN_IN_AGAIN"));
        }
        for (int i = 0; i < 10; i++) {                                   // all ten are answered: no pause before the tenth
            send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"nope\"}")
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("PASSWORD_WRONG"));
        }
        send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"right-password-1\"}")
            .andExpect(status().isTooManyRequests()).andExpect(jsonPath("$.code").value("PASSWORD_PAUSED"))
            .andExpect(jsonPath("$.detail").value("Too many tries. Wait 15 minutes and try again, or reset your password."))
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.header().exists("Retry-After"));;
        // F404-3: keyed by the account, so a new name neither resets nor hands on the pause.
        jdbc.update("UPDATE identity.users SET login = ?, handle = ? WHERE id = ?", login + "x", login + "x", me);
        send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"right-password-1\"}")
            .andExpect(status().isTooManyRequests());
    }
}
