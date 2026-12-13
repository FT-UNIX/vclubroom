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

    /** #1331 (F369-7, AW-3): ten wrong passwords pause password checks for that username; the right one then waits too. */
    @Test
    void tenWrongPasswordsPauseThePasswordChecks() throws Exception {
        String login = "pause-" + TestRequests.suffix();
        UUID me = users.save(User.createLocal(login, "Pat", null, passwords.encode("right-password-1"), PlatformRole.USER, Instant.now())).id();
        for (int i = 0; i < 3; i++) {                                    // F404-4: empty ones don't count
            send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"\"}")
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("PASSWORD_WRONG"));
        }
        for (int i = 0; i < 10; i++) {                                   // all ten are answered: no pause before the tenth
            send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"nope\"}")
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("PASSWORD_WRONG"));
        }
        send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"right-password-1\"}")
            .andExpect(status().isTooManyRequests()).andExpect(jsonPath("$.code").value("PASSWORD_PAUSED"))
            .andExpect(jsonPath("$.detail").value("Too many tries. Wait 15 minutes and try again, or reset your password."))
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.header().exists("Retry-After"));
        // F404-3: keyed by the account, so a new name neither resets nor hands on the pause.
        jdbc.update("UPDATE identity.users SET login = ?, handle = ? WHERE id = ?", login + "x", login + "x", me);
        send(post("/api/me/sign-in-methods/forty-two"), me, "{\"password\":\"right-password-1\"}")
            .andExpect(status().isTooManyRequests());
    }

    /** #1332 (SF-5): removing the password or unlinking 42 logs out the other browsers, as a password change does. */
    @Test
    @SuppressWarnings({"rawtypes", "unchecked"})
    void removingASignInMethodLogsOutTheOtherBrowsers() {
        String login = "two-" + TestRequests.suffix();
        User both = User.registerFromFortyTwo(profile(System.nanoTime(), login), Instant.now(), false);
        both.changePasswordHash(passwords.encode("right-password-1"), Instant.now());
        UUID me = users.save(both).id();
        java.util.function.Supplier<String> signedIn = () -> {
            org.springframework.session.Session s = sessions.createSession();
            s.setAttribute(org.springframework.session.FindByIndexNameSessionRepository.PRINCIPAL_NAME_INDEX_NAME, me.toString());
            sessions.save(s);
            return s.getId();
        };
        String here = signedIn.get();
        String there = signedIn.get();
        methods.removePassword(me, "right-password-1", null, here);
        org.assertj.core.api.Assertions.assertThat(sessions.findById(there)).isNull();
        org.assertj.core.api.Assertions.assertThat(sessions.findById(here)).isNotNull();

        tx.executeWithoutResult(t -> users.findById(me).orElseThrow().changePasswordHash(passwords.encode("right-password-1"), Instant.now()));
        String elsewhere = signedIn.get();
        methods.unlinkFortyTwo(me, "right-password-1", null, here);
        org.assertj.core.api.Assertions.assertThat(sessions.findById(elsewhere)).isNull();
        org.assertj.core.api.Assertions.assertThat(sessions.findById(here)).isNotNull();
    }

    @Autowired
    org.springframework.transaction.support.TransactionTemplate tx;
}
