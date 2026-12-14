package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.redirectedUrl;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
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
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.FortyTwoProfile;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/** E37-S06: "I can't log in" without an account, and admins restoring access (never an admin's). */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class RestoreAccessIntegrationTests {

    private static final UUID ADMIN = UUID.randomUUID();

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    PasswordEncoder passwords;

    @Autowired
    JdbcTemplate jdbc;

    private ResultActions restore(UUID who, String method) throws Exception {
        return mvc.perform(post("/api/admin/users/{id}/restore-access", who).with(user(ADMIN, true)).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content("{\"method\":\"" + method + "\",\"ticket\":\"T-42\"}"));
    }

    private ResultActions login(String login, String password) throws Exception {
        String token = UUID.randomUUID().toString();
        return mvc.perform(post("/api/auth/login").cookie(new jakarta.servlet.http.Cookie("XSRF-TOKEN", token)).header("X-XSRF-TOKEN", token)
            .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"" + login + "\",\"password\":\"" + password + "\"}"));
    }

    @Test
    void someoneWhoCantLogInSendsATicketWithoutAnAccount() throws Exception {
        String email = "lost-" + TestRequests.suffix() + "@example.test";
        String body = "{\"fortyTwoLogin\":\"alogin\",\"email\":\"%s\",\"what\":\"LOST_42\",\"proof\":\"Chess Club and Book Club\"}";
        mvc.perform(post("/api/public/support/cant-log-in").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(body.formatted("")))
            .andExpect(jsonPath("$.code").value("EMAIL_MISSING"));
        for (int i = 0; i < 3; i++) {
            mvc.perform(post("/api/public/support/cant-log-in").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(body.formatted(email)))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.ticket").value(org.hamcrest.Matchers.startsWith("T-")));
        }
        mvc.perform(post("/api/public/support/cant-log-in").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(body.formatted(email)))
            .andExpect(jsonPath("$.code").value("TOO_MANY_TICKETS"));
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select count(*) from support.tickets where contact_email = ? and reporter_id is null and type = 'CANT_LOG_IN'", Integer.class, email)).isEqualTo(3);
    }

    @Test
    void anAdminRestoresAccessWithALinkOrATemporaryPassword() throws Exception {
        UUID admin = users.save(User.createLocal("adm-" + TestRequests.suffix(), "Ad", null, passwords.encode("x-password-1"), PlatformRole.ADMIN, Instant.now())).id();
        restore(admin, "TEMPORARY_PASSWORD").andExpect(jsonPath("$.code").value("ADMIN_ACCOUNT"));

        String ft = "stu" + TestRequests.suffix();
        UUID student = users.save(User.registerFromFortyTwo(new FortyTwoProfile(System.nanoTime(), ft, ft + "@student.42lisboa.com", "Stu",
            null, null, null, false, false, List.of(), List.of()), Instant.now(), false)).id();
        restore(student, "SIGN_IN_LINK").andExpect(status().isOk()).andExpect(jsonPath("$.sentTo").value(ft + "@student.42lisboa.com"));
        await().atMost(Duration.ofSeconds(10)).until(() -> !jdbc.queryForList(
            "select link from notification.notifications where recipient_id = ? and type = 'SIGN_IN_LINK'", String.class, student).isEmpty());
        String link = jdbc.queryForObject("select link from notification.notifications where recipient_id = ? and type = 'SIGN_IN_LINK'", String.class, student);
        String token = link.substring(link.indexOf("token=") + 6);
        assertThat(jdbc.queryForObject("select count(*) from public.event_publication where serialized_event like ?",
            Integer.class, "%" + token + "%")).isZero();                            // #1543: no stored publication
        assertThat(link).startsWith("/sign-in-link?token=");                       // #1221: the confirm page, not the API
        mvc.perform(get("/api/public/sign-in-link").param("token", token))          // links already sent: to the confirm page
            .andExpect(redirectedUrl("/sign-in-link?token=" + token));
        for (int scannerVisits = 0; scannerVisits < 2; scannerVisits++) {          // opening it uses nothing up
            mvc.perform(get("/api/public/sign-in-link/preview").param("token", token)).andExpect(jsonPath("$.login").value(ft));
        }
        mvc.perform(post("/api/public/sign-in-link").with(xsrf(mvc)).contentType(org.springframework.http.MediaType.APPLICATION_JSON)
            .content("{\"token\":\"" + token + "\"}")).andExpect(status().isOk()).andExpect(jsonPath("$.next").value("/settings/security?restored=1"));
        mvc.perform(post("/api/public/sign-in-link").with(xsrf(mvc)).contentType(org.springframework.http.MediaType.APPLICATION_JSON)
            .content("{\"token\":\"" + token + "\"}")).andExpect(status().isNotFound())                      // once
            .andExpect(jsonPath("$.code").value("SIGN_IN_LINK_INVALID"));
        mvc.perform(get("/api/public/sign-in-link/preview").param("token", token)).andExpect(status().isNotFound());
        mvc.perform(get("/api/me")).andExpect(status().isUnauthorized())                                      // #1221
            .andExpect(jsonPath("$.code").value("SESSION_ENDED"));
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and type = 'ACCESS_RESTORED'", Integer.class, student) == 1);

        String login = "loc-" + TestRequests.suffix();
        UUID local = users.save(User.createLocal(login, "Lou", null, passwords.encode("forgotten-pass"), PlatformRole.USER, Instant.now())).id();
        restore(local, "SIGN_IN_LINK").andExpect(jsonPath("$.code").value("NO_EMAIL"));
        String temporary = JsonPath.read(restore(local, "TEMPORARY_PASSWORD").andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString(), "$.temporaryPassword");
        login(login, temporary).andExpect(status().is2xxSuccessful()).andExpect(jsonPath("$.passwordChangeRequired").value(true));
        mvc.perform(put("/api/me/sign-in-methods/temporary-password").with(user(local, false)).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content("{\"newPassword\":\"my-own-password-1\"}")).andExpect(status().isOk());
        mvc.perform(get("/api/me").with(user(local, false))).andExpect(jsonPath("$.passwordChangeRequired").value(false));
        login(login, "my-own-password-1").andExpect(status().is2xxSuccessful());
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select count(*) from audit.entries where action = 'ACCESS_RESTORED' and target_id in (?, ?)", Integer.class,
            student.toString(), local.toString())).isEqualTo(2);
    }
}
