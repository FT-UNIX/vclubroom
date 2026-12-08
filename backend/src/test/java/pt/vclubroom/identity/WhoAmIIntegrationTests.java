package pt.vclubroom.identity;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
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
