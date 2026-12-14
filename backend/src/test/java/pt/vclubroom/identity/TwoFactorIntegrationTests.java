package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.hamcrest.Matchers.startsWith;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import java.io.ByteArrayOutputStream;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.application.TwoFactorService;
import pt.vclubroom.identity.domain.Totp;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.TwoFactorRepository;
import pt.vclubroom.identity.persistence.UserRepository;

/** Setting up an authenticator app (E23-S01): confirm, recovery codes, wrong codes, replay, turning it off. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class TwoFactorIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    TwoFactorRepository twoFactors;

    @Autowired
    TwoFactorService service;

    private User me;

    @BeforeEach
    void anAccount() throws InterruptedException {
        String login = "totp-" + TestRequests.suffix();
        me = users.save(User.createLocal(login, "Tess Otp", login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
        // Codes are made for the current step and its neighbours: start well inside a step, so it doesn't change mid-test.
        while (Instant.now().getEpochSecond() % Totp.PERIOD_SECONDS > Totp.PERIOD_SECONDS - 10) {
            Thread.sleep(500);
        }
    }

    private ResultActions send(MockHttpServletRequestBuilder request, String json) throws Exception {
        return mvc.perform(request.with(user(me.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private static String code(byte[] secret, long stepOffset) {
        return "{\"password\":\"x\",\"code\":\"" + Totp.codeAt(secret, Totp.stepAt(Instant.now()) + stepOffset) + "\"}";
    }

    /** Starts the setup, returns the secret as the app would read it from the QR code. */
    private byte[] start() throws Exception {
        String body = send(post("/api/me/two-factor"), "{\"password\":\"x\"}").andExpect(status().isOk())
            .andExpect(jsonPath("$.otpauthUri").value(startsWith("otpauth://totp/Clubroom:" + me.login() + "?secret=")))
            .andReturn().getResponse().getContentAsString();
        String secret = JsonPath.read(body, "$.secret");
        assertThat(JsonPath.<String>read(body, "$.otpauthUri")).contains("secret=" + secret, "issuer=Clubroom",
            "digits=6", "period=30");
        return base32Decode(secret);
    }

    private List<String> confirm(byte[] secret) throws Exception {
        String body = send(post("/api/me/two-factor/confirm"), code(secret, -1)).andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        return JsonPath.read(body, "$.recoveryCodes");
    }

    @Test
    void itIsOnOnlyOnceAFirstCodeConfirmsIt() throws Exception {
        send(get("/api/me/two-factor"), "").andExpect(jsonPath("$.available").value(true))
            .andExpect(jsonPath("$.enabled").value(false));
        byte[] secret = start();
        assertThat(service.isOn(me.id())).isFalse();
        send(post("/api/me/two-factor/confirm"), "{\"password\":\"x\",\"code\":\"000000\"}".replace("000000", wrongCode(secret)))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("TWO_FACTOR_CODE_WRONG"));

        List<String> recovery = confirm(secret);
        assertThat(recovery).hasSize(10).doesNotHaveDuplicates().allMatch(c -> c.matches("[a-z2-9]{5}-[a-z2-9]{5}"));
        send(get("/api/me/two-factor"), "").andExpect(jsonPath("$.enabled").value(true))
            .andExpect(jsonPath("$.recoveryCodesLeft").value(10));
        send(post("/api/me/two-factor"), "{\"password\":\"x\"}").andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("TWO_FACTOR_ALREADY_ON"));

        // The secret is stored encrypted, never as the bytes the app holds.
        byte[] stored = twoFactors.findById(me.id()).orElseThrow().secret();
        assertThat(stored).hasSizeGreaterThan(secret.length);
        assertThat(indexOf(stored, secret)).isEqualTo(-1);
    }

    @Test
    void aCodeWorksOnceAndRecoveryCodesStandInOnceEach() throws Exception {
        byte[] secret = start();
        List<String> recovery = confirm(secret);                                  // used step -1
        send(post("/api/me/two-factor/recovery-codes"), code(secret, -1))             // the same code again
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("TWO_FACTOR_CODE_WRONG"));

        service.verify(me.id(), null, recovery.getFirst().toUpperCase().replace("-", " "));   // typed loosely
        assertThatThrownBy(() -> service.verify(me.id(), null, recovery.getFirst()))
            .hasMessageContaining("already used");
        send(get("/api/me/two-factor"), "").andExpect(jsonPath("$.recoveryCodesLeft").value(9));

        String body = send(post("/api/me/two-factor/recovery-codes"), code(secret, 0)).andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        List<String> fresh = JsonPath.read(body, "$.recoveryCodes");
        assertThatThrownBy(() -> service.verify(me.id(), null, recovery.get(1))).hasMessageContaining("isn't right");
        service.verify(me.id(), null, fresh.getFirst());

        send(delete("/api/me/two-factor"), code(secret, 1)).andExpect(status().isNoContent());
        send(get("/api/me/two-factor"), "").andExpect(jsonPath("$.enabled").value(false))
            .andExpect(jsonPath("$.recoveryCodesLeft").value(0));
    }

    @Test
    void aRecoveryCodeMakesNewCodesOrTurnsItOffWithThePhoneLost() throws Exception {   // #957
        byte[] secret = start();
        List<String> recovery = confirm(secret);
        String body = send(post("/api/me/two-factor/recovery-codes"), "{\"password\":\"x\",\"code\":\"" + recovery.getFirst() + "\"}")
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        List<String> fresh = JsonPath.read(body, "$.recoveryCodes");
        send(post("/api/me/two-factor/recovery-codes"), "{\"password\":\"x\",\"code\":\"" + recovery.get(1) + "\"}")   // the old set is gone
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("TWO_FACTOR_RECOVERY_CODE_WRONG"));

        service.verify(me.id(), null, fresh.getFirst());                                   // used at sign-in
        send(delete("/api/me/two-factor"), "{\"password\":\"x\",\"code\":\"" + fresh.getFirst() + "\"}")    // so spent here
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("TWO_FACTOR_RECOVERY_CODE_WRONG"));
        assertThat(service.isOn(me.id())).isTrue();
        send(delete("/api/me/two-factor"), "{\"password\":\"x\",\"code\":\"" + fresh.get(1).toUpperCase().replace("-", " ") + "\"}")   // typed loosely
            .andExpect(status().isNoContent());
        assertThat(service.isOn(me.id())).isFalse();
    }

    @Test
    void fiveWrongCodesInARowLockTheChecksForFifteenMinutes() throws Exception {
        byte[] secret = start();
        confirm(secret);
        for (int i = 0; i < 5; i++) {
            send(delete("/api/me/two-factor"), "{\"password\":\"x\",\"code\":\"" + wrongCode(secret) + "\"}")
                .andExpect(status().isBadRequest());
        }
        send(delete("/api/me/two-factor"), code(secret, 0))                          // right, but too late
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("TWO_FACTOR_LOCKED"))
            .andExpect(jsonPath("$.detail").value("Too many wrong codes. Try again in 15 minutes."));
        assertThat(service.isOn(me.id())).isTrue();
    }

    @Test
    void turningItOffOrNewCodesNeedItOn() throws Exception {
        send(delete("/api/me/two-factor"), "{\"password\":\"x\",\"code\":\"123456\"}").andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("TWO_FACTOR_NOT_ON"));
        send(post("/api/me/two-factor/confirm"), "{\"password\":\"x\",\"code\":\"123456\"}").andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("TWO_FACTOR_NOT_STARTED"));
    }

    /** A 6-digit code that none of the three accepted steps produces. */
    private static String wrongCode(byte[] secret) {
        long step = Totp.stepAt(Instant.now());
        List<String> right = List.of(Totp.codeAt(secret, step - 1), Totp.codeAt(secret, step), Totp.codeAt(secret, step + 1));
        for (int n = 0; ; n++) {
            String candidate = String.format("%06d", n);
            if (!right.contains(candidate)) {
                return candidate;
            }
        }
    }

    private static int indexOf(byte[] haystack, byte[] needle) {
        for (int i = 0; i + needle.length <= haystack.length; i++) {
            if (Arrays.equals(haystack, i, i + needle.length, needle, 0, needle.length)) {
                return i;
            }
        }
        return -1;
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

    /**
     * #1188 (SD-2b): a code alone never changes two-factor login. Finishing the setup, new recovery codes and turning it
     * off take the password too (or, without one, a 42 login from the last 10 minutes).
     */
    @Test
    void aCodeAloneNeverChangesTwoFactorLogin() throws Exception {
        byte[] secret = start();
        String codeOnly = "{\"code\":\"" + Totp.codeAt(secret, Totp.stepAt(Instant.now()) - 1) + "\"}";
        send(post("/api/me/two-factor/confirm"), codeOnly).andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("PROOF_REQUIRED"));
        assertThat(service.isOn(me.id())).isFalse();
        confirm(secret);
        String now = "{\"code\":\"" + Totp.codeAt(secret, Totp.stepAt(Instant.now())) + "\"}";
        send(post("/api/me/two-factor/recovery-codes"), now).andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("PROOF_REQUIRED"));
        send(delete("/api/me/two-factor"), now).andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("PROOF_REQUIRED"));
        send(delete("/api/me/two-factor"), now.replace("{", "{\"password\":\"nope\","))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("PASSWORD_WRONG"));
        assertThat(service.isOn(me.id())).isTrue();
    }

    /** #376: starting a setup needs the password (or, without one, a recent sign-in), so an open browser isn't enough. */
    @Test
    void startingASetupNeedsThePasswordOrARecentSignIn() throws Exception {
        send(post("/api/me/two-factor"), "").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("PASSWORD_WRONG"));
        send(post("/api/me/two-factor"), "{\"password\":\"nope\"}").andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("PASSWORD_WRONG"));

        String login = "ft-" + UUID.randomUUID().toString().substring(0, 8);
        User student = users.save(User.registerFromFortyTwo(new pt.vclubroom.identity.domain.FortyTwoProfile(
            Math.abs(UUID.randomUUID().getMostSignificantBits() % 1_000_000_000L), login, login + "@student.example", "Stu", null,
            null, null, false, false, List.of(), List.of()), Instant.now(), false));
        mvc.perform(post("/api/me/two-factor").with(user(student.id(), false)).with(xsrf(mvc)))      // no recorded sign-in
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("SIGN_IN_AGAIN"));
        mvc.perform(post("/api/me/two-factor").with(user(student.id(), false)).with(xsrf(mvc)).cookie(signedInAt(Instant.now().minusSeconds(3600))))
            .andExpect(status().isForbidden());                                                   // an hour ago: too old
        mvc.perform(post("/api/me/two-factor").with(user(student.id(), false)).with(xsrf(mvc)).cookie(signedInAt(Instant.now())))
            .andExpect(status().isOk());                                                          // just now: fine
    }

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

    /** #376: the third lockout of an account within a day tells the admins, once. */
    @Test
    void aThirdLockoutInADayTellsTheAdmins() throws Exception {
        String login = "adm-" + UUID.randomUUID().toString().substring(0, 8);
        User admin = users.save(User.createLocal(login, "Ad Min", login + "@example.test", "{noop}x", PlatformRole.ADMIN, Instant.now()));
        for (int hoursAgo : new int[] {5, 2}) {                                   // two earlier lockouts today
            jdbc.update("insert into identity.two_factor_lockouts (user_id, locked_at) values (?, now() - make_interval(hours => ?))",
                me.id(), hoursAgo);
        }
        byte[] secret = start();
        confirm(secret);
        for (int i = 0; i < 5; i++) {
            send(delete("/api/me/two-factor"), "{\"password\":\"x\",\"code\":\"" + wrongCode(secret) + "\"}").andExpect(status().isBadRequest());
        }
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).untilAsserted(() ->
            mvc.perform(get("/api/notifications").with(user(admin.id(), true)))
                .andExpect(jsonPath("$.items[?(@.type == 'TWO_FACTOR_LOCKOUTS')]", org.hamcrest.Matchers.hasSize(1)))
                .andExpect(jsonPath("$.items[?(@.type == 'TWO_FACTOR_LOCKOUTS')].body",
                    org.hamcrest.Matchers.hasItem(org.hamcrest.Matchers.containsString("@" + me.login())))));
    }

    @Autowired
    @SuppressWarnings("rawtypes")
    org.springframework.session.SessionRepository sessions;

    /** A browser session (in Redis, as the app keeps them) whose sign-in completed at the given time. */
    @SuppressWarnings("unchecked")
    private jakarta.servlet.http.Cookie signedInAt(Instant at) {
        org.springframework.session.Session session = sessions.createSession();
        session.setAttribute(pt.vclubroom.identity.infrastructure.security.SecondFactorSessions.AUTH_TIME, at);
        sessions.save(session);
        return new jakarta.servlet.http.Cookie("SESSION",
            java.util.Base64.getEncoder().encodeToString(session.getId().getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    }
}
