package pt.vclubroom.identity.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.time.Clock;
import java.time.Instant;
import java.util.UUID;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.events.EmailAddressInUse;
import pt.vclubroom.identity.events.EmailConfirmationRequested;
import pt.vclubroom.identity.persistence.UserRepository;

/** #1338 (FR-E1, AE-1, AE-2): the first admin's account step, and confirming an email by its link. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
@RecordApplicationEvents
class AdminSetupIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    PasswordEncoder passwordEncoder;

    @Autowired
    Clock clock;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    ApplicationEvents events;

    /**
     * The bootstrap admin as AdminBootstrap makes it on a fresh system (its own name, email and password still to
     * choose). Made here directly: the bootstrap itself runs only while there's no admin at all, and this database has.
     */
    private User firstAdmin() {
        String login = "first-" + TestRequests.suffix();
        User admin = User.createLocal(login, "Administrator", null, passwordEncoder.encode("setup-password"),
            PlatformRole.ADMIN, clock.instant());
        admin.startAdminSetup();
        return users.save(admin);
    }

    private ResultActions saveAccount(UUID who, String json) throws Exception {
        return mvc.perform(put("/api/me/admin-setup").with(user(who, true)).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private ResultActions confirm(String token) throws Exception {
        return mvc.perform(post("/api/public/email-confirmation").with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content("{\"token\":\"" + token + "\"}"));
    }

    @Test
    void theFirstAdminChoosesNameEmailAndPasswordThenConfirmsTheEmail() throws Exception {
        User admin = firstAdmin();
        mvc.perform(get("/api/me").with(user(admin.id(), true)))
            .andExpect(jsonPath("$.adminSetup").value("ACCOUNT"))
            .andExpect(jsonPath("$.passwordChangeRequired").value(false))
            .andExpect(jsonPath("$.emailConfirmed").value(false))
            .andExpect(jsonPath("$.soleAdmin").isBoolean());

        saveAccount(admin.id(), "{\"displayName\":\" \",\"email\":\"nope\",\"newPassword\":\"short\"}")
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
            .andExpect(jsonPath("$.errors[?(@.field == 'displayName')].code").value("NAME_BLANK"))
            .andExpect(jsonPath("$.errors[?(@.field == 'email')].code").value("EMAIL_INVALID"))
            .andExpect(jsonPath("$.errors[?(@.field == 'newPassword')].code").value("PASSWORD_TOO_SHORT"));

        String address = "ana-" + TestRequests.suffix() + "@example.test";
        saveAccount(admin.id(), "{\"displayName\":\"Ana Admin\",\"email\":\"" + address + "\",\"newPassword\":\"a long new password\"}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.emailSent").value(false));
        mvc.perform(get("/api/me").with(user(admin.id(), true)))
            .andExpect(jsonPath("$.adminSetup").value("TWO_FACTOR"))
            .andExpect(jsonPath("$.displayName").value("Ana Admin"))
            .andExpect(jsonPath("$.email").value(address))
            .andExpect(jsonPath("$.emailConfirmed").value(false));
        assertThat(passwordEncoder.matches("a long new password", users.findById(admin.id()).orElseThrow().passwordHash())).isTrue();
        saveAccount(admin.id(), "{\"displayName\":\"x\",\"email\":\"" + address + "\",\"newPassword\":\"a long new password\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("SETUP_DONE"));
        // account-emails.md: the email's subject is "[Clubroom] " and this title
        assertThat(jdbc.queryForList("select title from notification.notifications where recipient_id = ? and type = 'EMAIL_CONFIRMATION_LINK'",
            String.class, admin.id())).containsOnly("Confirm your email");
        assertThat(jdbc.queryForObject("select count(*) from audit.entries where action = 'ADMIN_SETUP_ACCOUNT' and actor_id = ?",
            Integer.class, admin.id())).isOne();

        String token = events.stream(EmailConfirmationRequested.class).filter(e -> e.userId().equals(admin.id()))
            .reduce((a, b) -> b).orElseThrow().token();
        mvc.perform(post("/api/me/email/confirmation").with(user(admin.id(), true)).with(xsrf(mvc)))
            .andExpect(status().isTooManyRequests()).andExpect(jsonPath("$.code").value("EMAIL_CONFIRMATION_TOO_SOON"));
        // #1338 (comment 14026): the page asks first; looking, even twice, uses nothing
        String handle = users.findById(admin.id()).orElseThrow().handle();
        for (int i = 0; i < 2; i++) {
            mvc.perform(get("/api/public/email-confirmation").param("token", token)).andExpect(status().isOk())
                .andExpect(jsonPath("$.email").value("a•••@example.test"))   // AE's mask: first letter, •••, the domain
                .andExpect(jsonPath("$.handle").value(handle));
        }
        mvc.perform(get("/api/public/email-confirmation").param("token", "not-a-token"))
            .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("EMAIL_CONFIRMATION_NOT_FOUND"));
        confirm(token).andExpect(status().isOk()).andExpect(jsonPath("$.email").value(address));
        confirm(token).andExpect(status().isGone()).andExpect(jsonPath("$.code").value("EMAIL_CONFIRMATION_USED"));
        mvc.perform(get("/api/public/email-confirmation").param("token", token))
            .andExpect(status().isGone()).andExpect(jsonPath("$.code").value("EMAIL_CONFIRMATION_USED"));
        confirm("not-a-token").andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("EMAIL_CONFIRMATION_NOT_FOUND"));
        mvc.perform(get("/api/me").with(user(admin.id(), true))).andExpect(jsonPath("$.emailConfirmed").value(true));
    }

    /** #1720: setup is an admin's own; demoted mid-setup, they're a member with nothing to set up. */
    @Test
    void anAdminDemotedMidSetupHasNothingLeftToSetUp() throws Exception {
        User admin = firstAdmin();
        User other = users.save(User.createLocal("other-" + TestRequests.suffix(), "Other admin", null,
            passwordEncoder.encode("other-password"), PlatformRole.ADMIN, clock.instant()));
        mvc.perform(patch("/api/admin/users/{id}", admin.id()).with(user(other.id(), true)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON).content("{\"platformRole\":\"USER\",\"reason\":\"Not an admin after all\"}"))
            .andExpect(status().isOk());
        assertThat(jdbc.queryForObject("select admin_setup from identity.users where id = ?", String.class, admin.id())).isNull();
        mvc.perform(get("/api/me").with(user(admin.id(), false)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.admin").value(false))
            .andExpect(jsonPath("$.adminSetup").value(org.hamcrest.Matchers.nullValue()));

        // and a member with a step left over from before (written before this fix) isn't shown it either
        jdbc.update("update identity.users set admin_setup = 'TWO_FACTOR' where id = ?", admin.id());
        mvc.perform(get("/api/me").with(user(admin.id(), false)))
            .andExpect(jsonPath("$.adminSetup").value(org.hamcrest.Matchers.nullValue()));
    }

    @Test
    void onlyTheNewestLinkWorksAndNotPastADay() throws Exception {
        User admin = firstAdmin();
        String address = "bo-" + TestRequests.suffix() + "@example.test";
        saveAccount(admin.id(), "{\"displayName\":\"Bo\",\"email\":\"" + address + "\",\"newPassword\":\"a long new password\"}")
            .andExpect(status().isOk());
        String first = events.stream(EmailConfirmationRequested.class).filter(e -> e.userId().equals(admin.id()))
            .findFirst().orElseThrow().token();
        jdbc.update("update identity.email_confirmations set created_at = created_at - interval '2 minutes' where user_id = ?", admin.id());
        // Tests print emails instead of sending them (app.mail.transport=log): the new link is made, and the answer says
        // mail can't go out from here (503 MAIL_NOT_SENT), as on an install without mail.
        mvc.perform(post("/api/me/email/confirmation").with(user(admin.id(), true)).with(xsrf(mvc)))
            .andExpect(status().isServiceUnavailable()).andExpect(jsonPath("$.code").value("MAIL_NOT_SENT"));
        confirm(first).andExpect(status().isGone()).andExpect(jsonPath("$.code").value("EMAIL_CONFIRMATION_REPLACED"));
        String second = events.stream(EmailConfirmationRequested.class).filter(e -> e.userId().equals(admin.id()))
            .reduce((a, b) -> b).orElseThrow().token();
        jdbc.update("update identity.email_confirmations set expires_at = now() - interval '1 minute' where user_id = ? and replaced_at is null",
            admin.id());
        confirm(second).andExpect(status().isGone()).andExpect(jsonPath("$.code").value("EMAIL_CONFIRMATION_EXPIRED"));
    }

    /** AE-2: a taken address is never an error; its owner is told instead, and no link is sent. */
    @Test
    void aTakenAddressLooksSentAndItsOwnerIsTold() throws Exception {
        String taken = "owner-" + TestRequests.suffix() + "@example.test";
        String login = "own-" + TestRequests.suffix();
        User owner = users.save(User.createLocal(login, "Owner", taken, "{noop}x", PlatformRole.USER, Instant.now()));
        jdbc.update("update identity.users set email_confirmed_at = now() where id = ?", owner.id());

        User admin = firstAdmin();
        saveAccount(admin.id(), "{\"displayName\":\"Cy\",\"email\":\"" + taken.toUpperCase() + "\",\"newPassword\":\"a long new password\"}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.emailSent").isBoolean());
        assertThat(events.stream(EmailConfirmationRequested.class).filter(e -> e.userId().equals(admin.id()))).isEmpty();
        assertThat(events.stream(EmailAddressInUse.class)).anyMatch(e -> e.ownerId().equals(owner.id()));
    }
}
