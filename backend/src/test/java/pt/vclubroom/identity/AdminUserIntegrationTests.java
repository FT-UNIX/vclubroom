package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasItems;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import jakarta.servlet.http.Cookie;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.application.UserProvisioningService;
import pt.vclubroom.identity.domain.FortyTwoProfile;

/**
 * The admin user console and local passwords over HTTP (E15-S02). Logins are real: their sessions live in Redis, so
 * revoking them (BR-24) is tested for what it is.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class AdminUserIntegrationTests {

    private static final UUID ADMIN = UUID.randomUUID();

    @Autowired
    MockMvc mvc;

    @Autowired
    UserProvisioningService provisioning;

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

    private ResultActions create(String json) throws Exception {
        return mvc.perform(post("/api/admin/users").with(user(ADMIN, true)).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content(json));
    }

    /** A local account made by the admin; returns its ID. */
    private String account(String login, String password) throws Exception {
        String body = create("{\"username\":\"%s\",\"displayName\":\"Nina Partner\",\"email\":\"%s@example.test\",\"temporaryPassword\":\"%s\"}"
            .formatted(login, login, password)).andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        return JsonPath.read(body, "$.id");
    }

    private ResultActions change(String userId, String json) throws Exception {
        return mvc.perform(patch("/api/admin/users/{id}", userId).with(user(ADMIN, true)).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Autowired
    pt.vclubroom.identity.application.LocalAccountService accounts;

    @Autowired
    org.springframework.transaction.support.TransactionTemplate tx;

    /** #1525: an admin's password is reset by nobody but the owner, and nobody resets their own here. */
    @Test
    void anAdminsPasswordAndYourOwnArentResetHere() throws Exception {
        String id = account("rui-" + TestRequests.suffix(), "temporary-123");
        change(id, "{\"platformRole\":\"ADMIN\",\"reason\":\"Helps run Clubroom\"}").andExpect(status().isOk());
        var reset = "{\"temporaryPassword\":\"another-temp-456\",\"reason\":\"Locked out\"}";   // #496
        mvc.perform(post("/api/admin/users/{id}/password", id).with(user(ADMIN, true)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON).content(reset))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ADMIN_ACCOUNT"))
            .andExpect(jsonPath("$.detail").value("Nina Partner is an admin, so their password can only be reset by Clubroom's owner."));
        mvc.perform(post("/api/admin/users/{id}/password", ADMIN).with(user(ADMIN, true)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON).content(reset))
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("CANNOT_CHANGE_SELF"));
        change(id, "{\"platformRole\":\"USER\",\"reason\":\"Back to the team\"}").andExpect(status().isOk());
        mvc.perform(post("/api/admin/users/{id}/password", id).with(user(ADMIN, true)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON).content(reset)).andExpect(status().is2xxSuccessful());
    }

    /**
     * #1525: the last active admin can't be demoted or disabled. Shown inside one transaction where every other admin is
     * disabled for a moment, then rolled back (the test database has many admins).
     */
    @Test
    void theLastAdminStaysOne() throws Exception {
        UUID rui = UUID.fromString(account("rui-" + TestRequests.suffix(), "temporary-123"));
        change(rui.toString(), "{\"platformRole\":\"ADMIN\",\"reason\":\"Helps run Clubroom\"}").andExpect(status().isOk());
        var actor = new pt.vclubroom.shared.security.Actor(UUID.randomUUID(), true);
        String login = jdbc.queryForObject("select login from identity.users where id = ?", String.class, rui);
        org.assertj.core.api.Assertions.assertThat(accounts.list(login, 0, 20).items().getFirst().onlyAdmin())
            .as("#1525 (AC-10): other admins exist").isFalse();
        tx.executeWithoutResult(status -> {
            jdbc.update("update identity.users set status = 'DISABLED' where platform_role = 'ADMIN' and id <> ?", rui);
            org.assertj.core.api.Assertions.assertThat(accounts.list(login, 0, 20).items().getFirst().onlyAdmin())
                .as("#1525 (AC-10): the console knows before anyone presses").isTrue();
            for (var attempt : List.<Runnable>of(
                () -> accounts.update(actor, rui, pt.vclubroom.identity.api.PlatformRole.USER, null),
                () -> accounts.update(actor, rui, null, pt.vclubroom.identity.domain.UserStatus.DISABLED))) {
                org.assertj.core.api.Assertions.assertThatThrownBy(attempt::run)
                    .hasMessage("Nina Partner is Clubroom's only admin. Make someone else an admin first.");
            }
            status.setRollbackOnly();
        });
        change(rui.toString(), "{\"platformRole\":\"USER\",\"reason\":\"Done\"}").andExpect(status().isOk());   // others exist again
    }

    /** B1251-1: an admin with no display name is named by their login, never "null". */
    @org.junit.jupiter.api.Test
    void anAdminWithoutADisplayNameIsNamedByLogin() throws Exception {
        String watcher = account("watch-" + TestRequests.suffix(), "temporary-123");
        change(watcher, "{\"platformRole\":\"ADMIN\",\"reason\":\"Joins the team\"}").andExpect(status().isOk());
        String actorLogin = "nameless-" + TestRequests.suffix();
        UUID actor = UUID.fromString(account(actorLogin, "temporary-123"));
        jdbc.update("update identity.users set display_name = '' where id = ?", actor);            // blank: no name to show
        String target = account("named-" + TestRequests.suffix(), "temporary-123");
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/admin/users/{id}", target)
                .with(user(actor, true)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"platformRole\":\"ADMIN\",\"reason\":\"Runs events\"}"))
            .andExpect(status().isOk());
        String handle = jdbc.queryForObject("select handle from identity.users where id = ?", String.class, actor);
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).untilAsserted(() -> assertThat(jdbc.queryForList(
                "select title from notification.notifications where recipient_id = ? and type = 'ADMIN_RIGHTS_CHANGED'",
                String.class, UUID.fromString(watcher)))
            .anyMatch(t -> t.startsWith("@" + handle + " made ")));
    }

    /** R9A-10/11 (#1251): the other admins hear of an admin change, with the reason; the one it's about doesn't. */
    @org.junit.jupiter.api.Test
    void otherAdminsAreToldOfAdminChanges() throws Exception {
        String watcher = account("watch-" + TestRequests.suffix(), "temporary-123");
        change(watcher, "{\"platformRole\":\"ADMIN\",\"reason\":\"Joins the team\"}").andExpect(status().isOk());
        String target = account("target-" + TestRequests.suffix(), "temporary-123");
        change(target, "{\"platformRole\":\"ADMIN\",\"reason\":\"Runs events\"}").andExpect(status().isOk());
        change(target, "{\"platformRole\":\"USER\",\"reason\":\"Stepped down\"}").andExpect(status().isOk());
        change(target, "{\"platformRole\":\"ADMIN\",\"reason\":\"Back for the fair\"}").andExpect(status().isOk());
        change(target, "{\"status\":\"DISABLED\",\"reason\":\"Left the school\"}").andExpect(status().isOk());
        change(target, "{\"status\":\"ACTIVE\",\"reason\":\"Came back\"}").andExpect(status().isOk());   // AF-10: an enable isn't told
        change(target, "{\"platformRole\":\"ADMIN\",\"status\":\"DISABLED\",\"reason\":\"Both\"}")   // the code review
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
        change(target, "{\"platformRole\":\"ADMIN\",\"reason\":\"For the fair again\"}").andExpect(status().isOk());
        change(target, "{\"platformRole\":\"USER\",\"status\":\"DISABLED\",\"reason\":\"Left for good\"}")
            .andExpect(status().isOk());                                         // one notice, not REMOVED then DISABLED
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).untilAsserted(() -> assertThat(jdbc.queryForList(
                "select title || '|' || body || '|' || link from notification.notifications where recipient_id = ? and type = 'ADMIN_RIGHTS_CHANGED' order by created_at",
                String.class, UUID.fromString(watcher)))
            .containsExactly(
                "An admin made Nina Partner an admin|Reason: “Runs events”|/admin/audit?person=" + target,
                "An admin removed Nina Partner's admin rights|Reason: “Stepped down”|/admin/audit?person=" + target,
                "An admin made Nina Partner an admin|Reason: “Back for the fair”|/admin/audit?person=" + target,
                "An admin disabled Nina Partner's account|Reason: “Left the school”|/admin/audit?person=" + target,
                "An admin made Nina Partner an admin|Reason: “For the fair again”|/admin/audit?person=" + target,
                "An admin disabled Nina Partner's account|Reason: “Left for good”|/admin/audit?person=" + target));
        assertThat(jdbc.queryForObject("select count(*) from notification.notifications where recipient_id = ? and type = 'ADMIN_RIGHTS_CHANGED'",
            Long.class, UUID.fromString(target))).isZero();
        // U-242 A: the disable removed admin rights too, so Enable gave back a member; Make admin… again is needed
        assertThat(jdbc.queryForObject("select platform_role || '|' || status from identity.users where id = ?", String.class,
            UUID.fromString(target))).isEqualTo("USER|DISABLED");
        assertThat(jdbc.queryForList("""
                select action || '|' || coalesce(details ->> 'withDisable', '-') from audit.entries
                where target_id = ? and action in ('ADMIN_GRANTED', 'ADMIN_REMOVED', 'ACCOUNT_DISABLED', 'ACCOUNT_ENABLED')""",
                String.class, target))
            .containsExactlyInAnyOrder("ADMIN_GRANTED|-", "ADMIN_REMOVED|-", "ADMIN_GRANTED|-", "ACCOUNT_DISABLED|-",
                "ADMIN_REMOVED|true", "ACCOUNT_ENABLED|-", "ADMIN_GRANTED|-", "ADMIN_REMOVED|-", "ACCOUNT_DISABLED|-");
    }

    /**
     * #1251 follow-ups: an account created as an admin is told as a grant; disabling an admin while echoing their current
     * role is a plain disable; AF-10's disabledAsAdmin says the rights ended with the disable, until Enable.
     */
    @org.junit.jupiter.api.Test
    void adminFollowUps() throws Exception {
        String watcher = account("watch-" + TestRequests.suffix(), "temporary-123");
        change(watcher, "{\"platformRole\":\"ADMIN\",\"reason\":\"Joins the team\"}").andExpect(status().isOk());
        String login = "born-" + TestRequests.suffix();
        String created = JsonPath.read(create(("{\"username\":\"%s\",\"displayName\":\"Bea Born\",\"email\":\"%s@example.test\","
                + "\"temporaryPassword\":\"temporary-123\",\"admin\":true,\"reason\":\"Runs the fair\"}").formatted(login, login))
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).untilAsserted(() -> assertThat(jdbc.queryForList(
                "select title || '|' || body from notification.notifications where recipient_id = ? and type = 'ADMIN_RIGHTS_CHANGED'",
                String.class, UUID.fromString(watcher)))
            .contains("An admin made Bea Born an admin|Reason: “Runs the fair”"));

        change(created, "{\"platformRole\":\"ADMIN\",\"status\":\"DISABLED\",\"reason\":\"Left\"}")   // the role is theirs already
            .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("DISABLED"))
            .andExpect(jsonPath("$.role").value("USER")).andExpect(jsonPath("$.disabledAsAdmin").value(true));
        change(created, "{\"status\":\"ACTIVE\",\"reason\":\"Back\"}").andExpect(status().isOk())
            .andExpect(jsonPath("$.disabledAsAdmin").value(false));
        change(created, "{\"status\":\"DISABLED\",\"reason\":\"Left again\"}").andExpect(status().isOk())
            .andExpect(jsonPath("$.disabledAsAdmin").value(false));                     // a member this time
        change(created, "{\"platformRole\":\"ADMIN\",\"reason\":\"Needed\"}")     // no admin rights while disabled
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("ACCOUNT_DISABLED"))
            .andExpect(jsonPath("$.detail").value("Bea Born's account is disabled. Enable it first, then make them an admin."));
        change(created, "{\"status\":\"ACTIVE\",\"reason\":\"Back again\"}").andExpect(status().isOk())
            .andExpect(jsonPath("$.role").value("USER"));                              // still a member
        assertThat(jdbc.queryForObject("""
            select details ->> 'reason' from audit.entries where action = 'USER_CREATED' and target_id = ?""", String.class, created))
            .isEqualTo("Runs the fair");                                              // created as an admin: why is kept
    }

    private String xsrfToken() throws Exception {
        return mvc.perform(get("/api/auth/csrf")).andReturn().getResponse().getCookie("XSRF-TOKEN").getValue();
    }

    private ResultActions login(String login, String password) throws Exception {
        String xsrf = xsrfToken();
        return mvc.perform(post("/api/auth/login").cookie(new Cookie("XSRF-TOKEN", xsrf)).header("X-XSRF-TOKEN", xsrf)
            .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"%s\",\"password\":\"%s\"}".formatted(login, password)));
    }

    private Cookie session(String login, String password) throws Exception {
        return login(login, password).andExpect(status().isOk()).andReturn().getResponse().getCookie("SESSION");
    }

    private ResultActions me(Cookie session) throws Exception {
        return mvc.perform(get("/api/me").cookie(session));
    }

    private ResultActions changeOwnPassword(Cookie session, String current, String next) throws Exception {
        String xsrf = xsrfToken();
        return mvc.perform(put("/api/me/password").cookie(session, new Cookie("XSRF-TOKEN", xsrf)).header("X-XSRF-TOKEN", xsrf)
            .contentType(MediaType.APPLICATION_JSON).content("{\"currentPassword\":\"%s\",\"newPassword\":\"%s\"}".formatted(current, next)));
    }

    @Test
    void adminsCreateLocalAccountsThatCanLogIn() throws Exception {
        String login = "nina-" + TestRequests.suffix();
        // #1251 (R9A-1): an admin from the start says why
        create("{\"username\":\"" + login + "\",\"displayName\":\"Nina\",\"temporaryPassword\":\"temporary-123\",\"admin\":true}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_REQUIRED"));
        create("{\"username\":\"" + login.toUpperCase() + "\",\"displayName\":\"Nina\",\"temporaryPassword\":\"temporary-123\",\"admin\":true,"
                + "\"reason\":\"Runs the club fair\"}")
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.login").value(login))                                // stored in lowercase
            .andExpect(jsonPath("$.provider").value("LOCAL"))
            .andExpect(jsonPath("$.role").value("ADMIN"))
            .andExpect(jsonPath("$.status").value("ACTIVE"));
        login(login, "temporary-123").andExpect(status().isOk()).andExpect(jsonPath("$.admin").value(true));

        create("{\"username\":\"" + login + "\",\"displayName\":\"Again\",\"temporaryPassword\":\"temporary-123\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("LOGIN_TAKEN"));
        create("{\"username\":\"x\",\"displayName\":\"X\",\"temporaryPassword\":\"temporary-123\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_LOGIN"));
        create("{\"username\":\"short-" + TestRequests.suffix() + "\",\"displayName\":\"S\",\"temporaryPassword\":\"123456789\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("WEAK_PASSWORD"));
        mvc.perform(post("/api/admin/users").with(user(UUID.randomUUID(), false)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"sneaky\",\"displayName\":\"S\",\"temporaryPassword\":\"temporary-123\"}"))
            .andExpect(status().isForbidden());
    }

    @Test
    void disablingOrChangingARoleEndsEverySessionAtOnce() throws Exception {
        String login = "omar-" + TestRequests.suffix();
        String id = account(login, "temporary-123");
        Cookie browser = session(login, "temporary-123");
        me(browser).andExpect(status().isOk());

        change(id, "{\"status\":\"DISABLED\",\"reason\":\"Left the school\"}").andExpect(status().isOk()).andExpect(jsonPath("$.status").value("DISABLED"));
        me(browser).andExpect(status().isUnauthorized());                               // BR-24, at once
        // #1215 (FD-1): the right password learns the account is disabled; a wrong one learns nothing.
        login(login, "temporary-123").andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ACCOUNT_DISABLED"))
            .andExpect(jsonPath("$.detail").value("This account is disabled. If you think that's a mistake, tell us."));
        login(login, "wrong-password-1").andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value("INVALID_CREDENTIALS"));
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).untilAsserted(() -> assertThat(jdbc.queryForList(
                "select title || '|' || email_requested || '|' || (body like '%tell us: http%/cant-log-in?reason=OTHER') from notification.notifications where recipient_id = ? and type = 'ACCOUNT_DISABLED'",
                String.class, UUID.fromString(id)))
            .containsExactly("Your Clubroom account is disabled|true|true"));                // #1070 (LM-5): by email, never the reason

        // #1251 (R9A-10/11): Enable and Make admin say why too
        change(id, "{\"status\":\"ACTIVE\"}").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_REQUIRED"));
        change(id, "{\"status\":\"ACTIVE\",\"reason\":\"Came back\"}").andExpect(status().isOk());
        Cookie again = session(login, "temporary-123");
        change(id, "{\"platformRole\":\"ADMIN\",\"reason\":\"" + "x".repeat(501) + "\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_TOO_LONG"));
        change(id, "{\"platformRole\":\"ADMIN\"}").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_REQUIRED"));
        change(id, "{\"platformRole\":\"ADMIN\",\"reason\":\"" + "x".repeat(500) + "\"}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.role").value("ADMIN"));
        change(id, "{\"platformRole\":\"ADMIN\",\"reason\":\"Pressed twice\"}").andExpect(status().isOk());   // changes nothing
        // Each change is its own entry, with its reason; a press that changed nothing writes none
        assertThat(jdbc.queryForList("select action || ':' || coalesce(details->>'reason', 'null') from audit.entries where target_id = ? order by at",
            String.class, id)).containsExactly("USER_CREATED:null", "ACCOUNT_DISABLED:Left the school", "ACCOUNT_ENABLED:Came back",
            "ADMIN_GRANTED:" + "x".repeat(500));
        me(again).andExpect(status().isUnauthorized());                                 // the session held the old role
        login(login, "temporary-123").andExpect(jsonPath("$.admin").value(true));

        change(ADMIN.toString(), "{\"platformRole\":\"USER\",\"reason\":\"No longer on the team\"}")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("CANNOT_CHANGE_SELF"));
        change(UUID.randomUUID().toString(), "{\"status\":\"DISABLED\",\"reason\":\"Left the school\"}").andExpect(status().isNotFound());
    }

    /** #1215 (MO-4): "Also remove their posts" takes a scope; anything else is refused before the account changes. */
    @Test
    void disablingCanRemoveTheirPostsWithinAScope() throws Exception {
        String id = account("pia-" + TestRequests.suffix(), "temporary-123");
        change(id, "{\"status\":\"DISABLED\",\"reason\":\"Spam\",\"removePosts\":\"YEAR\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REMOVE_POSTS_INVALID"));
        change(id, "{\"status\":\"DISABLED\",\"reason\":\"Spam\",\"removePosts\":\"WEEK\"}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("DISABLED"));
    }

    /** #1331: wrong current passwords on a change count toward the same pause as logins and confirmations. */
    @Test
    void wrongCurrentPasswordsPauseThePasswordChange() throws Exception {
        String login = "paula-" + TestRequests.suffix();
        account(login, "temporary-123");
        Cookie laptop = session(login, "temporary-123");
        for (int i = 0; i < 10; i++) {
            changeOwnPassword(laptop, "wrong-password-" + i, "my-own-secret").andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("WRONG_PASSWORD"));
        }
        changeOwnPassword(laptop, "temporary-123", "my-own-secret").andExpect(status().isTooManyRequests())
            .andExpect(jsonPath("$.code").value("PASSWORD_PAUSED"));
    }

    @Test
    void localUsersChangeTheirPasswordAndAdminsResetIt() throws Exception {
        String login = "petra-" + TestRequests.suffix();
        String id = account(login, "temporary-123");
        Cookie laptop = session(login, "temporary-123");
        Cookie phone = session(login, "temporary-123");
        me(laptop).andExpect(jsonPath("$.passwordChangeRequired").value(true));       // #1267: the admin's password is temporary

        changeOwnPassword(laptop, "wrong-password", "my-own-secret").andExpect(status().isUnprocessableEntity())
            .andExpect(jsonPath("$.code").value("WRONG_PASSWORD"));
        changeOwnPassword(laptop, "temporary-123", "short").andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("WEAK_PASSWORD"));
        changeOwnPassword(laptop, "temporary-123", "my-own-secret").andExpect(status().isNoContent());
        me(laptop).andExpect(status().isOk())                                           // this browser stays
            .andExpect(jsonPath("$.passwordChangeRequired").value(false));
        me(phone).andExpect(status().isUnauthorized());                                 // the others are logged out
        login(login, "temporary-123").andExpect(status().isUnauthorized());
        login(login, "my-own-secret").andExpect(status().isOk());

        mvc.perform(post("/api/admin/users/{id}/password", id).with(user(ADMIN, true)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON).content("{\"temporaryPassword\":\"fresh-start-1\"}"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_REQUIRED"));   // #1251: says why
        mvc.perform(post("/api/admin/users/{id}/password", id).with(user(ADMIN, true)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON).content("{\"temporaryPassword\":\"fresh-start-1\",\"reason\":\"Locked out\"}"))
            .andExpect(status().isNoContent());
        assertThat(jdbc.queryForObject("select details->>'reason' from audit.entries where action = 'USER_PASSWORD_RESET' and target_id = ?",
            String.class, id)).isEqualTo("Locked out");
        me(laptop).andExpect(status().isUnauthorized());
        me(session(login, "fresh-start-1")).andExpect(jsonPath("$.passwordChangeRequired").value(true));   // #1267: a reset too

        UUID student = provisioning.provisionFromFortyTwo(new FortyTwoProfile(System.nanoTime(), "stud-" + TestRequests.suffix(), null,
            "A Student", null, 2024, "march", false, false, List.of("Lisboa"), List.of())).id();
        mvc.perform(post("/api/admin/users/{id}/password", student).with(user(ADMIN, true)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON).content("{\"temporaryPassword\":\"fresh-start-1\",\"reason\":\"Locked out\"}"))
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("NOT_LOCAL_ACCOUNT"));
    }

    /** bcrypt reads at most 72 bytes: longer passwords are refused clearly, not with a 500 (accents count double). */
    @Test
    void passwordsLongerThanBcryptReadsAreRefused() throws Exception {
        String accented = "ção-á-é-í-ó-ú-".repeat(4);                            // 56 characters, 84 bytes
        create("{\"username\":\"long-%s\",\"displayName\":\"Long\",\"temporaryPassword\":\"%s\"}".formatted(TestRequests.suffix(), accented))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("PASSWORD_TOO_LONG"));

        String login = "olga-" + TestRequests.suffix();
        String id = account(login, "a".repeat(72));                                     // exactly the limit: fine
        Cookie session = session(login, "a".repeat(72));
        changeOwnPassword(session, "a".repeat(72), "b".repeat(80)).andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("PASSWORD_TOO_LONG"));
        mvc.perform(post("/api/admin/users/{id}/password", id).with(user(ADMIN, true)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON).content("{\"temporaryPassword\":\"%s\",\"reason\":\"Locked out\"}".formatted("c".repeat(73))))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("PASSWORD_TOO_LONG"));
    }

    @Test
    void theListFindsEveryAccountWhateverItsStatus() throws Exception {
        String prefix = "list" + TestRequests.suffix();
        account(prefix + "-ann", "temporary-123");
        String bob = account(prefix + "-bob", "temporary-123");
        change(bob, "{\"status\":\"DISABLED\",\"reason\":\"Left the school\"}").andExpect(status().isOk());

        mvc.perform(get("/api/admin/users").param("query", prefix).with(user(ADMIN, true)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.totalElements").value(2))
            .andExpect(jsonPath("$.items[*].login", hasItems(prefix + "-ann", prefix + "-bob")))
            .andExpect(jsonPath("$.items[1].status").value("DISABLED"));
        mvc.perform(get("/api/admin/users").param("query", prefix).param("size", "1").with(user(ADMIN, true)))
            .andExpect(jsonPath("$.items.length()").value(1))
            .andExpect(jsonPath("$.totalElements").value(2));
        mvc.perform(get("/api/admin/users").with(user(UUID.randomUUID(), false))).andExpect(status().isForbidden());
        // #1174: out of range is brought in, not a 500
        mvc.perform(get("/api/admin/users").param("page", "-1").param("size", "0").with(user(ADMIN, true)))
            .andExpect(status().isOk()).andExpect(jsonPath("$.page").value(0)).andExpect(jsonPath("$.size").value(1));
        mvc.perform(get("/api/admin/users").param("size", "100000").with(user(ADMIN, true))).andExpect(jsonPath("$.size").value(100));
    }

    /** U-16: Guests by default, Partners by choice, Staff and Alumni from 42, an admin's override; shown with the person. */
    @Test
    void labelsComeFromTheAccountAndAnAdminCanOverrideThem() throws Exception {
        String guest = account("guest-" + TestRequests.suffix(), "temporary-pass-1");
        String partnerLogin = "partner-" + TestRequests.suffix();
        String partner = JsonPath.read(create(("{\"username\":\"%s\",\"displayName\":\"Pat\",\"temporaryPassword\":\"temporary-pass-1\","
            + "\"label\":\"PARTNER\"}").formatted(partnerLogin)).andExpect(status().isCreated())
            .andExpect(jsonPath("$.label").value("PARTNER")).andReturn().getResponse().getContentAsString(), "$.id");
        mvc.perform(get("/api/users/{id}", guest).with(user(UUID.randomUUID(), false))).andExpect(jsonPath("$.label").value("GUEST"));
        create("{\"username\":\"x-%s\",\"displayName\":\"X\",\"temporaryPassword\":\"temporary-pass-1\",\"label\":\"STAFF\"}"
            .formatted(TestRequests.suffix())).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_LABEL"));

        change(partner, "{\"labelOverride\":\"NONE\"}").andExpect(jsonPath("$.label").doesNotExist())
            .andExpect(jsonPath("$.labelOverride").value("NONE"));
        change(partner, "{\"labelOverride\":\"\"}").andExpect(jsonPath("$.label").value("PARTNER"))
            .andExpect(jsonPath("$.labelOverride").doesNotExist());
        change(guest, "{\"labelOverride\":\"BOSS\"}").andExpect(status().isBadRequest());

        UUID staff = provisioning.provisionFromFortyTwo(new FortyTwoProfile(System.nanoTime(), "staff-" + TestRequests.suffix(), null,
            "A Staffer", null, null, null, false, true, List.of("Lisboa"), List.of())).id();
        UUID student = provisioning.provisionFromFortyTwo(new FortyTwoProfile(System.nanoTime(), "stud-" + TestRequests.suffix(), null,
            "A Student", null, 2024, "march", false, false, List.of("Lisboa"), List.of())).id();
        mvc.perform(get("/api/users/{id}", staff).with(user(UUID.randomUUID(), false))).andExpect(jsonPath("$.label").value("STAFF"));
        UUID parisStaff = provisioning.provisionFromFortyTwo(new FortyTwoProfile(System.nanoTime(), "paris-" + TestRequests.suffix(),
            null, "Paris Staffer", null, null, null, true, true, List.of("Paris"), List.of(), true, 1L)).id();   // #1323 (C-2)
        mvc.perform(get("/api/users/{id}", parisStaff).with(user(UUID.randomUUID(), false))).andExpect(jsonPath("$.label").doesNotExist());
        mvc.perform(get("/api/users/{id}", student).with(user(UUID.randomUUID(), false))).andExpect(jsonPath("$.label").doesNotExist());
    }
}
