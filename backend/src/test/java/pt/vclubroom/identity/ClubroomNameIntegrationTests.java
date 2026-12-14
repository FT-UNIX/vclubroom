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

    /**
     * FD-12 (#1172): someone took a new student's 42 login as their Clubroom name before that student first logged in.
     * The student gets it; the other person gets a made-up name, is told, may pick another at once, and it's audited.
     */
    @Test
    void aStudentTakesBackTheirLoginFromWhoeverChoseItAsTheirName() throws Exception {
        UUID early = student("early-" + letters(), "Early " + letters());
        String login = "late" + letters();
        send(put("/api/me/clubroom-name"), early, false, "{\"handle\":\"" + login + "\"}").andExpect(status().isOk());
        jdbc.update("insert into identity.retired_handles (handle, user_id, until) values (?, ?, now() + interval '30 days')",
            login + "x", early);                                         // their own earlier names keep their reservation

        UUID late = student(login, "Late " + letters());
        String handleOf = "select handle from identity.users where id = ?";
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(handleOf, String.class, late)).isEqualTo(login);
        String now = jdbc.queryForObject(handleOf, String.class, early);
        org.assertj.core.api.Assertions.assertThat(now).isNotEqualToIgnoringCase(login).startsWith("early.");
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select count(*) from identity.retired_handles where lower(handle) = lower(?)", Integer.class, login)).isZero();
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select count(*) from audit.entries where action = 'CLUBROOM_NAME_RECLAIMED' and target_id = ? and actor_id = ?"
                + " and details->>'name' = ?", Integer.class, early.toString(), late, login)).isEqualTo(1);
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and type = 'CLUBROOM_NAME_ASSIGNED'"
                + " and title = ? and body = ?", Integer.class, early, "Your Clubroom name changed to @" + now,
            "@" + login + " is a 42 student's login, so it went to them. Pick a new name for free.") == 1);
        send(put("/api/me/clubroom-name"), early, false, "{\"handle\":\"" + "fresh" + letters() + "\"}")
            .andExpect(status().isOk());                                 // no 30-day wait for a name they lost
    }

    @Autowired
    pt.vclubroom.identity.application.SignInMethodsService signInMethods;

    private String handleOf(UUID who) {
        return jdbc.queryForObject("select handle from identity.users where id = ?", String.class, who);
    }

    private int reclaims(UUID holder) {
        return jdbc.queryForObject("select count(*) from audit.entries where action = 'CLUBROOM_NAME_RECLAIMED' and target_id = ?",
            Integer.class, holder.toString());
    }

    /** The code review on #1172: while logins are hidden the student won't go by theirs, so nobody loses it, or hears. */
    @Test
    void whileLoginsAreHiddenNobodyLosesTheirName() throws Exception {
        UUID early = student("early-" + letters(), "Early " + letters());
        String login = "hid" + letters();
        send(put("/api/me/clubroom-name"), early, false, "{\"handle\":\"" + login + "\"}").andExpect(status().isOk());
        jdbc.update("update identity.platform_settings set value = 'HIDDEN' where key = 'ft_logins_on_profiles'");
        student(login, "Hidden " + letters());
        assertThat(handleOf(early)).isEqualTo(login);
        assertThat(reclaims(early)).isZero();
        await().during(Duration.ofSeconds(2)).atMost(Duration.ofSeconds(4))
            .until(() -> notices(early, "CLUBROOM_NAME_ASSIGNED") == 0);
    }

    /**
     * The design lead on #1172: a 42 login always wins at a first link too. A local account that links 42 keeps its own
     * name; whoever went by its login loses it and is told.
     */
    @Test
    void linkingFortyTwoFreesItsLoginFromWhoeverHeldIt() throws Exception {
        UUID early = student("early-" + letters(), "Early " + letters());
        String login = "lnk" + letters();
        send(put("/api/me/clubroom-name"), early, false, "{\"handle\":\"" + login + "\"}").andExpect(status().isOk());
        String local = "lo" + letters();
        UUID linker = UUID.fromString(com.jayway.jsonpath.JsonPath.read(send(post("/api/admin/users"), ADMIN, true,
            "{\"username\":\"%s\",\"displayName\":\"Lo Cal\",\"temporaryPassword\":\"temporary-pass-1\"}".formatted(local))
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id"));
        signInMethods.completeLink(linker, new FortyTwoProfile(System.nanoTime(), login, null, "Lo Cal", null, 2024, "march",
            false, false, List.of("Lisboa"), List.of()));
        String now = handleOf(early);
        assertThat(now).isNotEqualToIgnoringCase(login);
        assertThat(reclaims(early)).isEqualTo(1);
        assertThat(handleOf(linker)).isEqualTo(local);                    // it keeps the name it has
        // the holder hears it's kept for the student (option a); the linker hears nothing
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and type = 'CLUBROOM_NAME_ASSIGNED'"
                + " and title = ? and body = ?", Integer.class, early, "Your Clubroom name changed to @" + now,
            "@" + login + " is a 42 student's login, so it's kept for them. Pick a new name for free.") == 1);
        assertThat(notices(linker, "CLUBROOM_NAME_ASSIGNED")).isZero();
        // kept for them while their 42 account stays linked: nobody else may take it; they may, at once
        UUID other = student("other-" + letters(), "Other " + letters());
        send(put("/api/me/clubroom-name"), other, false, "{\"handle\":\"" + login + "\"}")
            .andExpect(jsonPath("$.code").value("HANDLE_IS_A_42_LOGIN"));
        send(put("/api/me/password"), linker, false,
            "{\"currentPassword\":\"temporary-pass-1\",\"newPassword\":\"own-pass-123\"}").andExpect(status().isNoContent());
        // unlinking 42 frees it for others
        signInMethods.unlinkFortyTwo(linker, "own-pass-123", java.time.Instant.now());
        send(put("/api/me/clubroom-name"), other, false, "{\"handle\":\"" + login + "\"}").andExpect(status().isOk());
    }

    /** #1172 (a): the student may take the login kept for them at once (no wait). */
    @Test
    void theStudentTakesTheLoginKeptForThem() throws Exception {
        UUID early = student("early-" + letters(), "Early " + letters());
        String login = "kpt" + letters();
        send(put("/api/me/clubroom-name"), early, false, "{\"handle\":\"" + login + "\"}").andExpect(status().isOk());
        UUID linker = UUID.fromString(com.jayway.jsonpath.JsonPath.read(send(post("/api/admin/users"), ADMIN, true,
            "{\"username\":\"%s\",\"displayName\":\"Lo Cal\",\"temporaryPassword\":\"temporary-pass-1\"}".formatted("lo" + letters()))
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id"));
        signInMethods.completeLink(linker, new FortyTwoProfile(System.nanoTime(), login, null, "Lo Cal", null, 2024, "march",
            false, false, List.of("Lisboa"), List.of()));
        send(put("/api/me/password"), linker, false,
            "{\"currentPassword\":\"temporary-pass-1\",\"newPassword\":\"own-pass-123\"}").andExpect(status().isNoContent());
        send(put("/api/me/clubroom-name"), linker, false, "{\"handle\":\"" + login + "\"}").andExpect(status().isOk());
        assertThat(handleOf(linker)).isEqualTo(login);
    }

    /** The design lead on #1172: a prepared account's first Login with 42 takes its login back the same way. */
    @Test
    void aPreparedAccountsFirstLoginTakesItsLoginBack() throws Exception {
        UUID early = student("early-" + letters(), "Early " + letters());
        String login = "prp" + letters();
        jdbc.update("update identity.users set handle = ? where id = ?", login, early);   // chosen before the account was prepared
        String local = "pr" + letters();
        UUID prepared = UUID.fromString(com.jayway.jsonpath.JsonPath.read(send(post("/api/admin/users"), ADMIN, true,
            ("{\"username\":\"%s\",\"displayName\":\"Pre Pared\",\"temporaryPassword\":\"temporary-pass-1\","
                + "\"expectedFortyTwoLogin\":\"%s\"}").formatted(local, login))
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id"));
        assertThat(student(login, "Pre Pared")).isEqualTo(prepared);
        assertThat(handleOf(early)).isNotEqualToIgnoringCase(login);
        assertThat(reclaims(early)).isEqualTo(1);
        assertThat(handleOf(prepared)).isEqualTo(local);                  // the admin gave it a name: it stays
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
