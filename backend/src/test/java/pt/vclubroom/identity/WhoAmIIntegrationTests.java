package pt.vclubroom.identity;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.bearer;

import jakarta.servlet.http.Cookie;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.application.TwoFactorService;
import pt.vclubroom.identity.domain.PersonalAccessToken;
import pt.vclubroom.identity.domain.Totp;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.PersonalAccessTokenRepository;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * /internal/whoami (E61-S02): who a request is from, for nginx to pass to the Rust backend. Always 200, with the
 * verdict in X-Vc-Auth, so the Rust service gives the API's errors. Real sessions, signed in through the API.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
@TestPropertySource(properties = "app.two-factor.required-for-admins=true")
class WhoAmIIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    PersonalAccessTokenRepository tokens;

    @Autowired
    TwoFactorService twoFactor;

    @Test
    void nobody() throws Exception {
        mvc.perform(get("/internal/whoami"))
            .andExpect(status().isOk())
            .andExpect(header().string("X-Vc-Auth", "anonymous"))
            .andExpect(header().doesNotExist("X-Vc-User-Id"))
            .andExpect(header().string("Cache-Control", "no-store"));
    }

    @Test
    void aSignedInSession() throws Exception {
        User member = account(PlatformRole.USER);
        mvc.perform(get("/internal/whoami").cookie(signIn(member)))
            .andExpect(status().isOk())
            .andExpect(header().string("X-Vc-Auth", "session"))
            .andExpect(header().string("X-Vc-User-Id", member.id().toString()))
            .andExpect(header().string("X-Vc-Admin", "false"))
            .andExpect(header().string("X-Vc-Admin-Held-Back", "false"))
            .andExpect(header().doesNotExist("X-Vc-Scopes"));
    }

    @Test
    void aSessionSaysWhenAndHowItSignedInAndWhichItIs() throws Exception {   // #597 B1
        User member = account(PlatformRole.USER);
        long before = java.time.Instant.now().getEpochSecond();
        Cookie session = signIn(member);
        var answer = mvc.perform(get("/internal/whoami").cookie(session))
            .andExpect(header().string("X-Vc-Amr", "pwd"))
            .andReturn().getResponse();
        // Spring Session's cookie carries the id in base64
        String id = new String(java.util.Base64.getDecoder().decode(session.getValue()), java.nio.charset.StandardCharsets.UTF_8);
        org.assertj.core.api.Assertions.assertThat(answer.getHeader("X-Vc-Session-Id")).isEqualTo(id);
        org.assertj.core.api.Assertions.assertThat(Long.parseLong(answer.getHeader("X-Vc-Auth-Time")))
            .isBetween(before, java.time.Instant.now().getEpochSecond());
        org.assertj.core.api.Assertions.assertThat(answer.getHeader("X-Vc-Last-Proof")).isEqualTo(answer.getHeader("X-Vc-Auth-Time"));
        mvc.perform(get("/internal/whoami"))
            .andExpect(header().doesNotExist("X-Vc-Session-Id")).andExpect(header().doesNotExist("X-Vc-Amr"));
    }

    @Test
    void anAdministratorWithoutASecondFactorIsHeldBack() throws Exception {
        User admin = account(PlatformRole.ADMIN);
        mvc.perform(get("/internal/whoami").cookie(signIn(admin)))
            .andExpect(header().string("X-Vc-Auth", "session"))
            .andExpect(header().string("X-Vc-Admin", "false"))
            .andExpect(header().string("X-Vc-Admin-Held-Back", "true"));
    }

    @Test
    void aSessionWaitingForItsSecondFactor() throws Exception {
        User member = account(PlatformRole.USER);
        twoFactor.confirm(member.id(), Totp.codeAt(
            base32(twoFactor.start(member.id()).secret()), Totp.stepAt(Instant.now()) - 1));   // the step before: as the other tests
        Cookie waiting = login(member).andExpect(status().isUnauthorized()).andReturn().getResponse().getCookie("SESSION");
        mvc.perform(get("/internal/whoami").cookie(waiting))
            .andExpect(header().string("X-Vc-Auth", "second-factor-pending"))
            .andExpect(header().string("X-Vc-User-Id", member.id().toString()))
            .andExpect(header().doesNotExist("X-Vc-Admin"));
    }

    @Test
    void aTokenWithItsScopesAndNeverAdmin() throws Exception {
        User admin = account(PlatformRole.ADMIN);
        String raw = PersonalAccessToken.PREFIX + UUID.randomUUID().toString().replace("-", "");
        PersonalAccessToken token = tokens.save(PersonalAccessToken.issue(admin.id(), "test", Set.of("profile:read", "clubs:write"), null, raw, Instant.now()));
        mvc.perform(get("/internal/whoami").with(bearer(raw)))
            .andExpect(status().isOk())
            .andExpect(header().string("X-Vc-Auth", "token"))
            .andExpect(header().string("X-Vc-User-Id", admin.id().toString()))
            .andExpect(header().string("X-Vc-Admin", "false"))
            .andExpect(header().string("X-Vc-Token-Id", token.id().toString()))
            .andExpect(header().string("X-Vc-Scopes", "clubs:write profile:read"));
    }

    /**
     * #1081: on a temporary password, only the change screen's requests work, for a session as for a token, and the
     * Rust service is told; once the person picks their own, everything works again.
     */
    @Test
    void aTemporaryPasswordOpensOnlyTheChangeScreen() throws Exception {
        User member = account(PlatformRole.USER);
        member.temporaryPassword("{noop}secret", Instant.now());
        users.save(member);
        Cookie session = signIn(member);
        String raw = PersonalAccessToken.PREFIX + UUID.randomUUID().toString().replace("-", "");
        tokens.save(PersonalAccessToken.issue(member.id(), "test", Set.of("clubs:read"), null, raw, Instant.now()));

        mvc.perform(get("/internal/whoami").cookie(session))
            .andExpect(header().string("X-Vc-Auth", "password-change-required"))
            .andExpect(header().string("X-Vc-User-Id", member.id().toString()));
        mvc.perform(get("/internal/whoami").with(bearer(raw)))
            .andExpect(header().string("X-Vc-Auth", "password-change-required"));
        mvc.perform(get("/internal/whoami").with(pt.vclubroom.TestRequests.user(member.id(), false)))   // a 42 login: never held
            .andExpect(header().string("X-Vc-Auth", "session"));
        mvc.perform(get("/api/me").cookie(session))
            .andExpect(status().isOk()).andExpect(jsonPath("$.passwordChangeRequired").value(true));
        mvc.perform(get("/api/auth/csrf").cookie(session)).andExpect(status().is2xxSuccessful());
        mvc.perform(get("/api/me/memberships").cookie(session))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PASSWORD_CHANGE_REQUIRED"));
        mvc.perform(get(java.net.URI.create("/%61pi/me/memberships")).cookie(session))   // #1188 (the code review): encoded
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PASSWORD_CHANGE_REQUIRED"));
        mvc.perform(get("/api/me/memberships").with(bearer(raw)))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PASSWORD_CHANGE_REQUIRED"));
        String xsrf = mvc.perform(get("/api/auth/csrf").cookie(session)).andReturn().getResponse().getCookie("XSRF-TOKEN").getValue();
        mvc.perform(post("/api/me/tokens").cookie(session, new Cookie("XSRF-TOKEN", xsrf)).header("X-XSRF-TOKEN", xsrf)
                .contentType(MediaType.APPLICATION_JSON).content("{\"name\":\"n\",\"scopes\":[\"clubs:read\"]}"))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PASSWORD_CHANGE_REQUIRED"));

        mvc.perform(put("/api/me/sign-in-methods/temporary-password").cookie(session, new Cookie("XSRF-TOKEN", xsrf))
                .header("X-XSRF-TOKEN", xsrf).contentType(MediaType.APPLICATION_JSON).content("{\"newPassword\":\"my-own-password-1\"}"))
            .andExpect(status().isOk());
        mvc.perform(get("/api/me/memberships").cookie(session)).andExpect(status().isOk());
        mvc.perform(get("/api/me/memberships").with(bearer(raw))).andExpect(status().isOk());
        mvc.perform(get("/internal/whoami").cookie(session)).andExpect(header().string("X-Vc-Auth", "session"));
    }

    @Test
    void anUnknownTokenEvenWithASession() throws Exception {
        User member = account(PlatformRole.USER);
        mvc.perform(get("/internal/whoami").cookie(signIn(member)).header("Authorization", "bearer vcr_pat_nope"))
            .andExpect(status().isOk())
            .andExpect(header().string("X-Vc-Auth", "invalid-token"))
            .andExpect(header().doesNotExist("X-Vc-User-Id"));
    }

    @Test
    void anotherAuthorizationSchemeFallsBackToTheSession() throws Exception {
        User member = account(PlatformRole.USER);
        mvc.perform(get("/internal/whoami").cookie(signIn(member)).header("Authorization", "Basic Zm9vOmJhcg=="))
            .andExpect(header().string("X-Vc-Auth", "session"));
    }

    @Test
    void itIsNotPartOfTheApiDocumentation() throws Exception {
        mvc.perform(get("/v3/api-docs")).andExpect(status().isOk())
            .andExpect(result -> org.assertj.core.api.Assertions.assertThat(result.getResponse().getContentAsString())
                .doesNotContain("whoami"));
    }

    private User account(PlatformRole role) {
        String login = "who-" + UUID.randomUUID().toString().substring(0, 8);
        return users.save(User.createLocal(login, "Who " + login, login + "@example.test", "{noop}secret", role, Instant.now()));
    }

    private org.springframework.test.web.servlet.ResultActions login(User who) throws Exception {
        String xsrf = mvc.perform(get("/api/auth/csrf")).andReturn().getResponse().getCookie("XSRF-TOKEN").getValue();
        return mvc.perform(post("/api/auth/login").cookie(new Cookie("XSRF-TOKEN", xsrf)).header("X-XSRF-TOKEN", xsrf)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"username\":\"%s\",\"password\":\"secret\"}".formatted(who.login())));
    }

    private Cookie signIn(User who) throws Exception {
        return login(who).andExpect(status().is2xxSuccessful()).andReturn().getResponse().getCookie("SESSION");
    }

    private static byte[] base32(String text) {                          // as TwoFactorForAdminsIntegrationTests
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
