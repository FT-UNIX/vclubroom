package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import jakarta.servlet.http.Cookie;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.application.UserProvisioningService;
import pt.vclubroom.identity.domain.FortyTwoProfile;

/** Clubroom names and whether 42 logins show (U-15 / E37-S05). */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ClubroomNameIntegrationTests {

    private static final UUID ADMIN = UUID.randomUUID();

    @Autowired
    MockMvc mvc;

    @Autowired
    UserProvisioningService provisioning;

    @Autowired
    JdbcTemplate jdbc;

    @AfterEach
    void logins_show_again() {
        jdbc.update("update identity.platform_settings set value = 'SHOWN' where key = 'ft_logins_on_profiles'");
    }

    private UUID student(String login, String name) {
        return provisioning.provisionFromFortyTwo(new FortyTwoProfile(System.nanoTime(), login, null, name, null, 2024, "march",
            false, false, List.of("Lisboa"), List.of())).id();
    }

    /** Eight random letters: a display-name part that survives the cleanup (digits alone would vanish into dots). */
    private static String letters() {
        StringBuilder out = new StringBuilder();
        java.util.concurrent.ThreadLocalRandom r = java.util.concurrent.ThreadLocalRandom.current();
        for (int i = 0; i < 8; i++) {
            out.append((char) ('a' + r.nextInt(26)));
        }
        return out.toString();
    }

    /** Someone took a new student's 42 login as their Clubroom name before that student first logged in: they still can. */
    @Test
    void aStudentWhoseLoginIsAlreadySomeonesNameCanStillSignUp() throws Exception {
        UUID early = student("early-" + letters(), "Early " + letters());
        String login = "late" + letters();
        send(put("/api/me/clubroom-name"), early, false, "{\"handle\":\"" + login + "\"}").andExpect(status().isOk());

        UUID late = student(login, "Late " + letters());
        org.assertj.core.api.Assertions.assertThat(late).isNotEqualTo(early);
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject("select handle from identity.users where id = ?", String.class, late))
            .isNotEqualTo(login);
    }

    private ResultActions send(MockHttpServletRequestBuilder request, UUID who, boolean admin, String json) throws Exception {
        return mvc.perform(request.with(user(who, admin)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private int notices(UUID who, String type) {
        return jdbc.queryForObject("select count(*) from notification.notifications where recipient_id = ? and type = ?",
            Integer.class, who, type);
    }

    @Test
    void peoplePickAClubroomNameWithinTheRules() throws Exception {
        String other = "zz" + TestRequests.suffix().replaceAll("[^a-z0-9]", "");
        student(other, "Other Student");
        UUID me = student("me" + TestRequests.suffix().replaceAll("[^a-z0-9]", ""), "Me");
        String taken = "tk" + TestRequests.suffix().replaceAll("[^a-z0-9]", "");
        student(taken, "Taken");

        send(put("/api/me/clubroom-name"), me, false, "{\"handle\":\"a..b\"}").andExpect(jsonPath("$.code").value("HANDLE_INVALID"));
        send(put("/api/me/clubroom-name"), me, false, "{\"handle\":\"Ab\"}").andExpect(jsonPath("$.code").value("HANDLE_INVALID"));
        send(put("/api/me/clubroom-name"), me, false, "{\"handle\":\"settings\"}").andExpect(jsonPath("$.code").value("HANDLE_RESERVED"));
        send(put("/api/me/clubroom-name"), me, false, "{\"handle\":\"" + other + "\"}")
            .andExpect(jsonPath("$.code").value("HANDLE_IS_A_42_LOGIN"));
        String mine = "me.new_" + TestRequests.suffix().replaceAll("[^a-z0-9]", "");
        send(put("/api/me/clubroom-name"), me, false, "{\"handle\":\"" + mine.toUpperCase() + "\"}")
            .andExpect(jsonPath("$.handle").value(mine)).andExpect(jsonPath("$.changeableFrom").isNotEmpty());
        send(put("/api/me/clubroom-name"), me, false, "{\"handle\":\"again." + mine.substring(7) + "\"}")
            .andExpect(jsonPath("$.code").value("HANDLE_COOLDOWN"));

        mvc.perform(get("/api/users/by-login/{h}/profile", mine).with(user(UUID.randomUUID(), false)))
            .andExpect(jsonPath("$.person.login").value(mine));
        mvc.perform(get("/api/users/{id}", me).with(user(UUID.randomUUID(), false))).andExpect(jsonPath("$.login").value(mine));
    }

    @Test
    void hidingLoginsGivesMadeUpNamesAndPeopleCanShowTheirs() throws Exception {
        String login = "jl" + TestRequests.suffix().replaceAll("[^a-z0-9]", "");
        UUID joao = student(login, "João Lopes " + letters());
        mvc.perform(get("/api/users/{id}", joao).with(user(UUID.randomUUID(), false)))
            .andExpect(jsonPath("$.login").value(login)).andExpect(jsonPath("$.fortyTwoLogin").value(login));

        mvc.perform(get("/api/admin/settings/forty-two-logins").with(user(ADMIN, true))).andExpect(jsonPath("$.mode").value("SHOWN"));
        send(put("/api/admin/settings/forty-two-logins"), ADMIN, true, "{\"mode\":\"HIDDEN\"}")
            .andExpect(jsonPath("$.code").value("REASON_REQUIRED"));
        send(put("/api/admin/settings/forty-two-logins"), ADMIN, true, "{\"mode\":\"HIDDEN\",\"reason\":\"Privacy\"}")
            .andExpect(jsonPath("$.mode").value("HIDDEN"));

        String handle = jdbc.queryForObject("select handle from identity.users where id = ?", String.class, joao);
        assertThat(handle).startsWith("joao.lopes.").isNotEqualTo(login);
        mvc.perform(get("/api/users/{id}", joao).with(user(UUID.randomUUID(), false)))
            .andExpect(jsonPath("$.login").value(handle)).andExpect(jsonPath("$.fortyTwoLogin").doesNotExist());
        mvc.perform(get("/api/users/by-login/{h}/profile", login).with(user(UUID.randomUUID(), false))).andExpect(status().isNotFound());
        mvc.perform(get("/api/users").param("query", login).with(user(UUID.randomUUID(), false)))
            .andExpect(jsonPath("$[?(@.id == '" + joao + "')]").isEmpty());
        await().atMost(Duration.ofSeconds(10)).until(() -> notices(joao, "CLUBROOM_NAME_ASSIGNED") == 1);

        send(put("/api/me/clubroom-name/forty-two-login"), joao, false, "{\"show\":true}").andExpect(jsonPath("$.showFortyTwoLogin").value(true));
        mvc.perform(get("/api/users/{id}", joao).with(user(UUID.randomUUID(), false))).andExpect(jsonPath("$.fortyTwoLogin").value(login));

        send(patch("/api/admin/users/{id}", joao), ADMIN, true, "{\"fortyTwoLoginVisibility\":\"HIDDEN\"}")
            .andExpect(jsonPath("$.fortyTwoLoginVisibility").value("HIDDEN"));
        send(put("/api/me/clubroom-name/forty-two-login"), joao, false, "{\"show\":true}").andExpect(jsonPath("$.code").value("FT_LOGIN_LOCKED"));
        await().atMost(Duration.ofSeconds(10)).until(() -> notices(joao, "FT_LOGIN_HIDDEN_BY_ADMIN") == 1);
        send(patch("/api/admin/users/{id}", joao), ADMIN, true, "{\"fortyTwoLoginVisibility\":\"\"}").andExpect(status().isOk());
        send(put("/api/me/clubroom-name/forty-two-login"), joao, false, "{\"show\":false}").andExpect(status().isOk());

        send(put("/api/admin/settings/forty-two-logins"), ADMIN, true, "{\"mode\":\"SHOWN\",\"reason\":\"Back\"}")
            .andExpect(jsonPath("$.mode").value("SHOWN"));
        await().atMost(Duration.ofSeconds(10)).until(() -> notices(joao, "FT_LOGIN_SHOWN_AGAIN") == 1);
        mvc.perform(get("/api/users/{id}", joao).with(user(UUID.randomUUID(), false)))
            .andExpect(jsonPath("$.login").value(handle)).andExpect(jsonPath("$.fortyTwoLogin").value(login));
        assertThat(jdbc.queryForObject("select count(*) from audit.entries where action in ('FT_LOGINS_HIDDEN', 'FT_LOGINS_SHOWN')"
            + " and details ->> 'reason' in ('Privacy', 'Back')", Integer.class)).isGreaterThanOrEqualTo(2);
    }

    @Test
    void madeUpNamesFoldAccentsPadShortOnesAndCountUpOnClashes() throws Exception {
        String suffix = letters();
        UUID li = student("li" + suffix, "Li");
        UUID twin1 = student("ta" + suffix, "Twin " + suffix);
        UUID twin2 = student("tb" + suffix, "Twin " + suffix);
        send(put("/api/admin/settings/forty-two-logins"), ADMIN, true, "{\"mode\":\"HIDDEN\",\"reason\":\"Test\"}").andExpect(status().isOk());
        String liHandle = jdbc.queryForObject("select handle from identity.users where id = ?", String.class, li);
        assertThat(liHandle).matches("li[0-9]+");
        List<String> twins = List.of(jdbc.queryForObject("select handle from identity.users where id = ?", String.class, twin1),
            jdbc.queryForObject("select handle from identity.users where id = ?", String.class, twin2));
        assertThat(twins).containsExactlyInAnyOrder("twin." + suffix, "twin." + suffix + "2");
    }

    @Test
    void localAccountsSignInWithTheirNewNameToo() throws Exception {
        String login = "lo" + TestRequests.suffix().replaceAll("[^a-z0-9]", "");
        String id = com.jayway.jsonpath.JsonPath.read(send(post("/api/admin/users"), ADMIN, true,
            "{\"username\":\"%s\",\"displayName\":\"Lo Cal\",\"temporaryPassword\":\"temporary-pass-1\"}".formatted(login))
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        String renamed = "lo.cal" + TestRequests.suffix().replaceAll("[^a-z0-9]", "");
        send(put("/api/me/password"), UUID.fromString(id), false,                       // #1081: their own password first
            "{\"currentPassword\":\"temporary-pass-1\",\"newPassword\":\"own-pass-123\"}").andExpect(status().isNoContent());
        send(put("/api/me/clubroom-name"), UUID.fromString(id), false, "{\"handle\":\"" + renamed + "\"}").andExpect(status().isOk());
        String token = mvc.perform(get("/api/auth/csrf")).andReturn().getResponse().getCookie("XSRF-TOKEN").getValue();
        mvc.perform(post("/api/auth/login").cookie(new Cookie("XSRF-TOKEN", token)).header("X-XSRF-TOKEN", token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"%s\",\"password\":\"own-pass-123\"}".formatted(renamed)))
            .andExpect(status().isOk());
    }
}
