package pt.vclubroom.identity;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.application.ProvisionedUser;
import pt.vclubroom.identity.application.UserProvisioningService;
import pt.vclubroom.identity.domain.FortyTwoProfile;

/** E37-S02: an admin prepares an account for a 42 login; the first Login with 42 with it lands there, with a welcome. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class PreparedAccountsIntegrationTests {

    private static final UUID ADMIN = UUID.randomUUID();

    @Autowired
    MockMvc mvc;

    @Autowired
    UserProvisioningService provisioning;

    @Autowired
    JdbcTemplate jdbc;

    private ResultActions create(String login, String expected) throws Exception {
        return mvc.perform(post("/api/admin/users").with(user(ADMIN, true)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
            .content("{\"username\":\"" + login + "\",\"displayName\":\"Ana\",\"temporaryPassword\":\"temporary-123\""
                + (expected == null ? "" : ",\"expectedFortyTwoLogin\":\"" + expected + "\"") + "}"));
    }

    private static FortyTwoProfile profile(String login) {
        return new FortyTwoProfile(System.nanoTime(), login, login + "@student.42lisboa.com", "Ana Real", null, 2024, "march",
            false, false, List.of(), List.of());
    }

    @Test
    void theFirstLoginWith42LandsInThePreparedAccountWithAWelcome() throws Exception {
        String ft = "ana" + TestRequests.suffix();
        String id = JsonPath.read(create("ana-club-" + TestRequests.suffix(), ft.toUpperCase())
            .andExpect(status().isCreated()).andExpect(jsonPath("$.expectedFortyTwoLogin").value(ft))
            .andReturn().getResponse().getContentAsString(), "$.id");
        create("other-" + TestRequests.suffix(), ft).andExpect(jsonPath("$.code").value("FORTY_TWO_ALREADY_EXPECTED"));
        create("bad-" + TestRequests.suffix(), "not a login!").andExpect(jsonPath("$.code").value("INVALID_FORTY_TWO_LOGIN"));

        ProvisionedUser signedIn = provisioning.provisionFromFortyTwo(profile(ft));
        org.assertj.core.api.Assertions.assertThat(signedIn.id().toString()).isEqualTo(id);
        UUID me = signedIn.id();
        // The admin's temporary password was never used: it goes, so the account is 42-only (and audited).
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select password_hash is null and not password_must_change from identity.users where id = ?", Boolean.class, me)).isTrue();
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select count(*) from audit.entries where action = 'TEMPORARY_PASSWORD_REMOVED' and target_id = ?", Integer.class,
            me.toString())).isEqualTo(1);
        mvc.perform(get("/api/me").with(user(me, false)))
            .andExpect(jsonPath("$.welcomePending").value(true)).andExpect(jsonPath("$.fortyTwoLogin").value(ft))
            .andExpect(jsonPath("$.login").value(org.hamcrest.Matchers.startsWith("ana-club-")));        // the admin's name stays
        mvc.perform(post("/api/me/welcome-seen").with(user(me, false)).with(xsrf(mvc))).andExpect(status().isNoContent());
        mvc.perform(get("/api/me").with(user(me, false))).andExpect(jsonPath("$.welcomePending").value(false));
        org.assertj.core.api.Assertions.assertThat(provisioning.provisionFromFortyTwo(profile(ft)).id()).isNotEqualTo(me);  // a new ftId: not this one

        create("late-" + TestRequests.suffix(), ft).andExpect(jsonPath("$.code").value("FORTY_TWO_LINKED_ELSEWHERE"));
    }

    /** The temporary-password gate holds only sessions that logged in with it, never one that logged in with 42. */
    @Test
    void aFortyTwoSessionIsNeverHeldByATemporaryPassword() throws Exception {
        String id = JsonPath.read(create("held-" + TestRequests.suffix(), "held" + TestRequests.suffix())
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        UUID account = UUID.fromString(id);
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select password_must_change from identity.users where id = ?", Boolean.class, account)).isTrue();
        mvc.perform(get("/api/me/memberships").with(user(account, false))).andExpect(status().isOk());
        mvc.perform(post("/api/me/welcome-seen").with(user(account, false)).with(xsrf(mvc))).andExpect(status().isNoContent());
    }

    @Test
    void adminsChangeOrClearTheExpectation() throws Exception {
        String id = JsonPath.read(create("rui-club-" + TestRequests.suffix(), null).andReturn().getResponse().getContentAsString(), "$.id");
        String ft = "rui" + TestRequests.suffix();
        mvc.perform(patch("/api/admin/users/{id}", id).with(user(ADMIN, true)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"expectedFortyTwoLogin\":\"" + ft + "\"}"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.expectedFortyTwoLogin").value(ft));
        mvc.perform(patch("/api/admin/users/{id}", id).with(user(ADMIN, true)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"expectedFortyTwoLogin\":\"\"}"))
            .andExpect(jsonPath("$.expectedFortyTwoLogin").doesNotExist());
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select count(*) from audit.entries where target_id = ? and action in ('USER_42_EXPECTED', 'USER_42_EXPECTATION_CLEARED')",
            Integer.class, id)).isEqualTo(2);
    }
}
