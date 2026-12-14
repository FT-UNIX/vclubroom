package pt.vclubroom.identity;

import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.hasItem;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.io.ByteArrayOutputStream;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.application.TwoFactorService;
import pt.vclubroom.identity.domain.Totp;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/** Required for administrators (E23-S03): no admin rights without it, never turned off, reset by another admin. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
@TestPropertySource(properties = "app.two-factor.required-for-admins=true")
class TwoFactorForAdminsIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    TwoFactorService twoFactor;

    @org.springframework.test.context.bean.override.mockito.MockitoSpyBean
    pt.vclubroom.identity.application.SessionRevocationService sessions;

    @Autowired
    pt.vclubroom.identity.application.AccessTokenService tokens;

    private User admin;

    @BeforeEach
    void anAdministrator() throws InterruptedException {
        while (Instant.now().getEpochSecond() % Totp.PERIOD_SECONDS > Totp.PERIOD_SECONDS - 10) {
            Thread.sleep(500);
        }
        admin = account(PlatformRole.ADMIN);
    }

    private User account(PlatformRole role) {
        String login = "adm-" + UUID.randomUUID().toString().substring(0, 8);
        return users.save(User.createLocal(login, "Ad Min", login + "@example.test", "{noop}secret", role, Instant.now()));
    }

    private ResultActions as(User who, MockHttpServletRequestBuilder request, String json) throws Exception {
        return mvc.perform(request.with(user(who.id(), who.isAdmin())).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content(json));
    }

    /** Sets up and confirms a second factor through the API; returns the secret. */
    private byte[] setUp(User who) throws Exception {
        String body = as(who, post("/api/me/two-factor"), "{\"password\":\"secret\"}").andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        byte[] secret = base32Decode(com.jayway.jsonpath.JsonPath.read(body, "$.secret"));
        as(who, post("/api/me/two-factor/confirm"), "{\"password\":\"secret\",\"code\":\"" + Totp.codeAt(secret, Totp.stepAt(Instant.now()) - 1) + "\"}")
            .andExpect(status().isOk());
        return secret;
    }

    @Test
    void anAdministratorHasNoAdminRightsUntilTheirSecondFactorIsOn() throws Exception {
        as(admin, get("/api/me"), "").andExpect(jsonPath("$.admin").value(true))
            .andExpect(jsonPath("$.twoFactorSetupRequired").value(true));
        as(admin, get("/api/admin/users"), "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("TWO_FACTOR_REQUIRED"));

        setUp(admin);                                                       // the same session, no new sign-in

        as(admin, get("/api/me"), "").andExpect(jsonPath("$.twoFactorSetupRequired").value(false));
        as(admin, get("/api/admin/users"), "").andExpect(status().isOk());
        as(admin, get("/api/admin/users").param("query", admin.login()), "")
            .andExpect(jsonPath("$.items[0].twoFactorEnabled").value(true));
    }

    @Test
    void anAdministratorCantTurnItOff() throws Exception {
        byte[] secret = setUp(admin);
        as(admin, delete("/api/me/two-factor"), "{\"password\":\"secret\",\"code\":\"" + Totp.codeAt(secret, Totp.stepAt(Instant.now())) + "\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("TWO_FACTOR_REQUIRED_FOR_ADMINS"));
    }

    @Test
    void anotherAdministratorResetsItAndThePersonIsTold() throws Exception {
        User member = account(PlatformRole.USER);
        setUp(member);
        setUp(admin);
        String token = tokens.create(member.id(), "script", java.util.Set.of("profile:read"), null).token();

        as(admin, delete("/api/admin/users/{id}/two-factor", admin.id()).param("reason", "Lost phone"), "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CANNOT_RESET_OWN_TWO_FACTOR"));
        as(admin, delete("/api/admin/users/{id}/two-factor", member.id()), "{\"reason\":\"Lost phone\"}")   // #496: the body
            .andExpect(status().isNoContent());

        as(member, get("/api/me/two-factor"), "").andExpect(jsonPath("$.enabled").value(false));
        org.mockito.Mockito.verify(sessions).revokeAll(member.id());          // #1114: signed in with the old factor
        mvc.perform(get("/api/me").with(pt.vclubroom.TestRequests.bearer(token))).andExpect(status().isOk());   // tokens stay
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> as(member, get("/api/notifications"), "")
            .andExpect(jsonPath("$.items[*].type", hasItem("TWO_FACTOR_RESET"))));
        as(admin, delete("/api/admin/users/{id}/two-factor", member.id()).param("reason", "Lost phone"), "")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("TWO_FACTOR_NOT_ON"));
    }

    /** #1525 (owner, A): no admin resets another admin's two-factor; the owner handles a locked-out admin. */
    @Test
    void noAdministratorResetsAnothersTwoFactor() throws Exception {
        User other = account(PlatformRole.ADMIN);
        setUp(other);
        setUp(admin);
        as(admin, delete("/api/admin/users/{id}/two-factor", other.id()).param("reason", "Lost phone"), "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ADMIN_ACCOUNT"));
        as(other, get("/api/me/two-factor"), "").andExpect(jsonPath("$.enabled").value(true));
    }

    @Test
    void membersAreUnaffected() throws Exception {
        User member = account(PlatformRole.USER);
        as(member, get("/api/me"), "").andExpect(jsonPath("$.twoFactorSetupRequired").value(false));
        as(member, get("/api/notifications"), "").andExpect(status().isOk());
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
