package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import jakarta.servlet.http.Cookie;
import java.io.ByteArrayOutputStream;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.application.TwoFactorService;
import pt.vclubroom.identity.domain.Totp;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * The second step at sign-in (E23-S02), with real sessions: a right password leaves the session waiting, able to do
 * nothing but answer or sign out; the right code completes the sign-in under a new session id.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class SecondFactorSignInIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    TwoFactorService twoFactor;

    @Autowired
    org.springframework.session.SessionRepository<? extends org.springframework.session.Session> sessions;

    /** E28-S02: how the session's sign-in happened, as recorded for OIDC's amr. */
    private String amr(Cookie session) {
        String id = new String(java.util.Base64.getDecoder().decode(session.getValue()), java.nio.charset.StandardCharsets.UTF_8);
        return sessions.findById(id).getAttribute(pt.vclubroom.identity.infrastructure.security.SecondFactorSessions.AMR);
    }

    private User me;
    private byte[] secret;
    private List<String> recoveryCodes;
    private String xsrf;

    @BeforeEach
    void anAccountWithASecondFactor() throws Exception {
        while (Instant.now().getEpochSecond() % Totp.PERIOD_SECONDS > Totp.PERIOD_SECONDS - 10) {
            Thread.sleep(500);                                               // stay inside one step during the test
        }
        String login = "mfa-" + UUID.randomUUID().toString().substring(0, 8);
        me = users.save(User.createLocal(login, "Mia Fa", login + "@example.test", "{noop}secret", PlatformRole.USER, Instant.now()));
        secret = base32Decode(twoFactor.start(me.id()).secret());
        recoveryCodes = twoFactor.confirm(me.id(), code(-1));
        xsrf = mvc.perform(get("/api/auth/csrf")).andReturn().getResponse().getCookie("XSRF-TOKEN").getValue();
    }

    private String code(long stepOffset) {
        return Totp.codeAt(secret, Totp.stepAt(Instant.now()) + stepOffset);
    }

    private ResultActions send(MockHttpServletRequestBuilder request, Cookie session, String json) throws Exception {
        if (session != null) {
            request.cookie(session);
        }
        return mvc.perform(request.cookie(new Cookie("XSRF-TOKEN", xsrf)).header("X-XSRF-TOKEN", xsrf)
            .contentType(MediaType.APPLICATION_JSON).content(json));
    }

    /** The password step: 401 TWO_FACTOR_REQUIRED, and a session that waits. */
    private Cookie password() throws Exception {
        MockHttpServletResponse response = send(post("/api/auth/login"), null,
                "{\"username\":\"%s\",\"password\":\"secret\"}".formatted(me.login()))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.code").value("TWO_FACTOR_REQUIRED"))
            .andReturn().getResponse();
        return response.getCookie("SESSION");
    }

    @Autowired
    pt.vclubroom.identity.application.PasswordResetService links;

    /** #1221 (U-79 A): an admin's sign-in link never skips the second factor; the session waits for the code. */
    @Test
    void aSignInLinkStillAsksForTheSecondFactor() throws Exception {
        String token = links.createSignInLink(me.id());
        MockHttpServletResponse response = send(post("/api/public/sign-in-link"), null, "{\"token\":\"" + token + "\"}")
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.next").value(org.hamcrest.Matchers.startsWith("/login/two-factor?returnTo=")))
            .andReturn().getResponse();
        Cookie waiting = response.getCookie("SESSION");
        mvc.perform(get("/api/me").cookie(waiting))
            .andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value("TWO_FACTOR_REQUIRED"));
        send(post("/api/auth/two-factor"), waiting, "{\"code\":\"" + code(0) + "\"}").andExpect(status().isOk());
    }

    /**
     * #1610 (#597 UD-2, the code review's hard rule): a session waiting for its second factor never carries vc:handoff,
     * however often it asks; the right code writes it, with "otp" in amr.
     */
    @Test
    void aWaitingSessionIsNeverHandedOver() throws Exception {
        Cookie waiting = password();
        String id = new String(java.util.Base64.getDecoder().decode(waiting.getValue()), java.nio.charset.StandardCharsets.UTF_8);
        String handoff = pt.vclubroom.identity.infrastructure.security.SessionClockFilter.HANDOFF;
        mvc.perform(get("/api/auth/two-factor").cookie(waiting)).andExpect(jsonPath("$.waiting").value(true));
        mvc.perform(get("/api/me").cookie(waiting)).andExpect(status().isUnauthorized());
        org.assertj.core.api.Assertions.assertThat((Object) sessions.findById(id).getAttribute(handoff)).isNull();
        Cookie signedIn = send(post("/api/auth/two-factor"), waiting, "{\"code\":\"" + code(0) + "\"}")
            .andExpect(status().isOk()).andReturn().getResponse().getCookie("SESSION");
        String now = new String(java.util.Base64.getDecoder().decode((signedIn == null ? waiting : signedIn).getValue()),
            java.nio.charset.StandardCharsets.UTF_8);                       // the code rotates the session's id
        String written = sessions.findById(now).getAttribute(handoff);
        org.assertj.core.api.Assertions.assertThat(written)
            .startsWith("{\"v\":1,\"factor\":\"done\",\"userId\":\"" + me.id() + "\",").contains("\"amr\":\"pwd otp\"");
    }

    @Test
    void aWaitingSessionCanOnlyAnswerUntilTheRightCodeSignsItIn() throws Exception {
        Cookie waiting = password();
        mvc.perform(get("/api/auth/two-factor").cookie(waiting)).andExpect(jsonPath("$.waiting").value(true));
        mvc.perform(get("/api/me").cookie(waiting))
            .andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value("TWO_FACTOR_REQUIRED"));
        mvc.perform(get("/api/clubs").cookie(waiting)).andExpect(status().isUnauthorized());
        mvc.perform(get("/ws").cookie(waiting)).andExpect(status().isUnauthorized());    // no live connection either
        send(post("/api/notifications/read-all"), waiting, "").andExpect(status().isUnauthorized());

        send(post("/api/auth/two-factor"), waiting, "{\"code\":\"" + wrongCode() + "\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("TWO_FACTOR_CODE_WRONG"));
        Cookie signedIn = send(post("/api/auth/two-factor"), waiting, "{\"code\":\"" + code(0) + "\"}")
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(me.id().toString()))
            .andReturn().getResponse().getCookie("SESSION");

        assertThat(signedIn).isNotNull();
        assertThat(signedIn.getValue()).isNotEqualTo(waiting.getValue());              // a new session id
        mvc.perform(get("/api/me").cookie(signedIn)).andExpect(status().isOk());
        mvc.perform(get("/api/auth/two-factor").cookie(signedIn)).andExpect(jsonPath("$.waiting").value(false));
        mvc.perform(get("/api/me").cookie(waiting)).andExpect(status().isUnauthorized());
        assertThat(amr(signedIn)).isEqualTo("pwd otp");                                    // E28-S02
    }

    @Test
    void aRecoveryCodeSignsInOnce() throws Exception {
        Cookie signedIn = send(post("/api/auth/two-factor"), password(), "{\"recoveryCode\":\"" + recoveryCodes.getFirst() + "\"}")
            .andExpect(status().isOk()).andReturn().getResponse().getCookie("SESSION");
        assertThat(amr(signedIn)).isEqualTo("pwd otp");                     // a recovery code counts as otp (E28-S02)
        send(post("/api/auth/two-factor"), password(), "{\"recoveryCode\":\"" + recoveryCodes.getFirst() + "\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("TWO_FACTOR_RECOVERY_CODE_WRONG"));
    }

    @Test
    void aWaitingSessionCanSignOutAndNothingWaitsWithoutAPassword() throws Exception {
        Cookie waiting = password();
        send(post("/api/auth/logout"), waiting, "").andExpect(status().isNoContent());
        send(post("/api/auth/two-factor"), waiting, "{\"code\":\"" + code(0) + "\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("NO_SIGN_IN_WAITING"));
        send(post("/api/auth/two-factor"), null, "{\"code\":\"" + code(0) + "\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("NO_SIGN_IN_WAITING"));
    }

    @Test
    void withoutASecondFactorThePasswordStillSignsIn() throws Exception {
        String login = "plain-" + UUID.randomUUID().toString().substring(0, 8);
        User plain = users.save(User.createLocal(login, "Plain", login + "@example.test", "{noop}secret", PlatformRole.USER, Instant.now()));
        Cookie session = send(post("/api/auth/login"), null, "{\"username\":\"%s\",\"password\":\"secret\"}".formatted(plain.login()))
            .andExpect(status().isOk()).andReturn().getResponse().getCookie("SESSION");
        mvc.perform(get("/api/me").cookie(session)).andExpect(status().isOk());
        assertThat(amr(session)).isEqualTo("pwd");                                         // E28-S02
    }

    private String wrongCode() {
        List<String> right = List.of(code(-1), code(0), code(1));
        for (int n = 0; ; n++) {
            String candidate = String.format("%06d", n);
            if (!right.contains(candidate)) {
                return candidate;
            }
        }
    }

    private static byte[] base32Decode(String text) {
        String alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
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
