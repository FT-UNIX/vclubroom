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

    private ResultActions cantLogIn(String email, String address) throws Exception {
        String body = "{\"fortyTwoLogin\":\"alogin\",\"email\":\"%s\",\"what\":\"LOST_42\",\"proof\":\"Chess Club and Book Club\"}";
        return mvc.perform(post("/api/public/support/cant-log-in").with(r -> { r.setRemoteAddr(address); return r; }).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content(body.formatted(email)));
    }

    private int tickets(String email) {
        return jdbc.queryForObject("select count(*) from support.tickets where lower(contact_email) = lower(?) and type = 'CANT_LOG_IN'",
            Integer.class, email);
    }

    @Test
    void someoneWhoCantLogInSendsATicketWithoutAnAccount() throws Exception {
        String email = "lost-" + TestRequests.suffix() + "@example.test";
        cantLogIn("", "203.0.113.1").andExpect(jsonPath("$.code").value("EMAIL_MISSING"));
        for (int i = 0; i < 3; i++) {
            cantLogIn(email, "203.0.113.1").andExpect(status().isCreated())
                .andExpect(jsonPath("$.ticket").doesNotExist());                    // #1546: never the request's number
        }
        // #1546: a 4th from the same address answers as any other and joins the newest open ticket: no 4th ticket
        cantLogIn(email, "203.0.113.1").andExpect(status().isCreated()).andExpect(jsonPath("$.code").doesNotExist());
        org.assertj.core.api.Assertions.assertThat(tickets(email)).isEqualTo(3);
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject("""
            select count(*) from support.ticket_messages m join support.tickets t on t.id = m.ticket_id
            where t.contact_email = ? and m.body like 'Another Can''t log in request%'""", Integer.class, email)).isEqualTo(1);
    }

    /** #1546: three requests from someone else for my email don't silence mine: it opens its own ticket, staff see it. */
    @Test
    void someoneElsesRequestsDontSilenceMine() throws Exception {
        String email = "victim-" + TestRequests.suffix() + "@example.test";
        for (int i = 0; i < 3; i++) {
            cantLogIn(email, "203.0.113.2").andExpect(status().isCreated());
        }
        cantLogIn(email.toUpperCase(java.util.Locale.ROOT), "198.51.100.2").andExpect(status().isCreated());
        org.assertj.core.api.Assertions.assertThat(tickets(email)).isEqualTo(4);
    }

    /** #1546: ten a day per email from everywhere; past it, refused in words that say nothing about other requests. */
    @Test
    void anEmailHasADailyCeiling() throws Exception {
        String email = "busy-" + TestRequests.suffix() + "@example.test";
        for (int i = 0; i < 10; i++) {
            cantLogIn(email, "198.51.100." + (10 + i)).andExpect(status().isCreated());
        }
        cantLogIn(email, "192.0.2.99").andExpect(status().isUnprocessableEntity())
            .andExpect(jsonPath("$.code").value("CANT_LOG_IN_LIMIT"))
            .andExpect(jsonPath("$.detail").value("We can't take another request for this email address today. "
                + "If it's urgent, email support@clubroom.ft-unix.club from that address."));
        org.assertj.core.api.Assertions.assertThat(tickets(email)).isEqualTo(10);
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForList(
                "select requested_from from support.cant_log_in_requests where email = ?", String.class, email))
            .allSatisfy(stored -> org.assertj.core.api.Assertions.assertThat(stored).hasSize(43).doesNotContain("."));
    }

    /**
     * #1546 review: one address can't use up the email's day. Ten from A open three tickets, add five to the open one
     * and drop the rest, all answered alike; then B is let in with a ticket of its own.
     */
    @Test
    void oneAddressCantUseUpTheDay() throws Exception {
        String email = "flood-" + TestRequests.suffix() + "@example.test";
        for (int i = 0; i < 10; i++) {
            cantLogIn(email, "203.0.113.50").andExpect(status().isCreated()).andExpect(jsonPath("$.code").doesNotExist());
        }
        org.assertj.core.api.Assertions.assertThat(tickets(email)).isEqualTo(3);
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject("""
            select count(*) from support.ticket_messages m join support.tickets t on t.id = m.ticket_id
            where t.contact_email = ? and m.body like 'Another Can''t log in request%'""", Integer.class, email)).isEqualTo(5);
        cantLogIn(email, "198.51.100.50").andExpect(status().isCreated());
        org.assertj.core.api.Assertions.assertThat(tickets(email)).isEqualTo(4);
    }

    /** #1546: at the cap, two at once leave one ticket: the email is counted one request at a time. */
    @Test
    void twoAtOnceAtTheCapLeaveOneTicket() throws Exception {
        String email = "race-" + TestRequests.suffix() + "@example.test";
        cantLogIn(email, "203.0.113.3").andExpect(status().isCreated());
        cantLogIn(email, "203.0.113.3").andExpect(status().isCreated());
        var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            var a = pool.submit(() -> cantLogIn(email, "203.0.113.3").andReturn().getResponse().getStatus());
            var b = pool.submit(() -> cantLogIn(email, "203.0.113.3").andReturn().getResponse().getStatus());
            org.assertj.core.api.Assertions.assertThat(java.util.List.of(a.get(), b.get())).containsOnly(201);
        } finally {
            pool.shutdownNow();
        }
        org.assertj.core.api.Assertions.assertThat(tickets(email)).isEqualTo(3);
    }

    /** #1525: a restore's reason, when the dialog sends one, is in the audit log; without one, the restore still works. */
    @Test
    void aRestoresReasonIsRecordedWhenGiven() throws Exception {
        UUID[] students = new UUID[2];
        for (int i = 0; i < 2; i++) {
            String ft = "rsn" + TestRequests.suffix();
            students[i] = users.save(User.registerFromFortyTwo(new FortyTwoProfile(System.nanoTime(), ft, ft + "@student.42lisboa.com",
                "Stu", null, null, null, false, false, List.of(), List.of()), Instant.now(), false)).id();
        }
        mvc.perform(post("/api/admin/users/{id}/restore-access", students[0]).with(user(ADMIN, true)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"method\":\"SIGN_IN_LINK\",\"ticket\":\"T-42\",\"reason\":\" Checked their student card in person \"}"))
            .andExpect(status().isOk());
        restore(students[1], "SIGN_IN_LINK").andExpect(status().isOk());
        assertThat(jdbc.queryForObject("select details ->> 'reason' from audit.entries where action = 'ACCESS_RESTORED' and target_id = ?",
            String.class, students[0].toString())).isEqualTo("Checked their student card in person");
        assertThat(jdbc.queryForObject("select (details ->> 'reason') is null from audit.entries where action = 'ACCESS_RESTORED' and target_id = ?",
            Boolean.class, students[1].toString())).isTrue();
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
