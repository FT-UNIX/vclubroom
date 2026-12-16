package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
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
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/** #1226 (U-93 A, DL-8): an admin turns an account into a "Deleted account" placeholder, by hand. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class AccountDeletionIntegrationTests {

    private static final UUID ADMIN = UUID.randomUUID();

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    JdbcTemplate jdbc;

    private ResultActions as(UUID who, boolean admin, MockHttpServletRequestBuilder request, String body) throws Exception {
        return mvc.perform(request.with(user(who, admin)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(body));
    }

    private User local(PlatformRole role) {
        String login = "del" + TestRequests.suffix();
        return users.save(User.createLocal(login, "Rita " + login, login + "@example.test", "{noop}x-password-1", role, Instant.now()));
    }

    private ResultActions delete(UUID id, String name) throws Exception {
        return as(ADMIN, true, post("/api/admin/users/{id}/delete", id), "{\"confirmName\":\"" + name + "\",\"reason\":\"asked by email\"}");
    }

    @Autowired
    pt.vclubroom.identity.application.UserProvisioningService provisioning;

    private pt.vclubroom.identity.domain.FortyTwoProfile fortyTwo(long ftId, String login) {
        return new pt.vclubroom.identity.domain.FortyTwoProfile(ftId, login, null, "Ana " + login, null, 2024, "march", false, false,
            java.util.List.of("Lisboa"), java.util.List.of("42cursus"));
    }

    /** U-206 A: the same 42 person, back within 90 days, gets their Clubroom name again; anyone else can't take it. */
    @Test
    void theSamePersonGetsTheirNameBackAndIsShownAsDeletedMeanwhile() throws Exception {
        long ftId = System.nanoTime();
        UUID ana = provisioning.provisionFromFortyTwo(fortyTwo(ftId, "ana" + TestRequests.suffix())).id();
        String handle = jdbc.queryForObject("select handle from identity.users where id = ?", String.class, ana);
        delete(ana, handle).andExpect(status().isNoContent());
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/api/users/{id}", ana)
                .with(user(ADMIN, false)))
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.deleted").value(true))
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.displayName").value("Deleted account"));
        assertThat(jdbc.queryForObject("select count(*) from identity.erased_accounts where handle = ?", Integer.class, handle))
            .isOne();
        assertThat(jdbc.queryForObject("select count(*) from identity.erased_accounts where fingerprint like ?", Integer.class,
            "%" + ftId + "%")).as("one-way: never the 42 id").isZero();

        UUID back = provisioning.provisionFromFortyTwo(fortyTwo(ftId, "ana2" + TestRequests.suffix())).id();
        assertThat(back).isNotEqualTo(ana);
        assertThat(jdbc.queryForObject("select handle from identity.users where id = ?", String.class, back)).isEqualTo(handle);
    }

    @Autowired
    pt.vclubroom.identity.application.OAuthAppService apps;

    @Autowired
    pt.vclubroom.club.application.ClubService clubs;

    /** The code review: their apps go, they leave their clubs, and they're nobody's friend; what they posted stays. */
    @Test
    void aDeletedAccountsAppsClubsAndFriendshipsGo() throws Exception {
        User rita = local(PlatformRole.USER);
        User eve = local(PlatformRole.USER);
        var app = apps.register(rita.id(), new pt.vclubroom.identity.application.AppDetails("Rita's stats", null, null,
            java.util.List.of("https://rita.example/back")), false);
        UUID club = clubs.requestCreation(new pt.vclubroom.shared.security.Actor(rita.id(), false),
            new pt.vclubroom.club.application.CreateClubCommand("Rita " + TestRequests.suffix(), null, null, "Games", java.util.List.of())).id();
        clubs.approve(new pt.vclubroom.shared.security.Actor(ADMIN, true), club);
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select count(*) from membership.memberships where club_id = ? and user_id = ? and status = 'ACTIVE'", Integer.class, club, rita.id()) == 1);
        // PostgreSQL's order of uuids (user_a < user_b), not UUID.compareTo's signed one
        jdbc.update("insert into social.friendships (user_a, user_b, since) values (least(?, ?), greatest(?, ?), now())",
            rita.id(), eve.id(), rita.id(), eve.id());

        delete(rita.id(), rita.handle()).andExpect(status().isNoContent());
        assertThat(jdbc.queryForObject("select count(*) from public.oauth2_registered_client where client_id = ?", Integer.class,
            app.app().clientId())).isZero();
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).untilAsserted(() -> {
            assertThat(jdbc.queryForObject("select count(*) from membership.memberships where user_id = ? and status = 'ACTIVE'",
                Integer.class, rita.id())).isZero();
            assertThat(jdbc.queryForObject("select count(*) from social.friendships where user_a = ? or user_b = ?", Integer.class,
                rita.id(), rita.id())).isZero();
        });
    }

    /** U-205 A: deleted while disabled, the same 42 person can't come back within the year; nothing is stored. */
    @Test
    void someoneDeletedWhileDisabledCantComeBack() throws Exception {
        long ftId = System.nanoTime();
        UUID bo = provisioning.provisionFromFortyTwo(fortyTwo(ftId, "bo" + TestRequests.suffix())).id();
        String handle = jdbc.queryForObject("select handle from identity.users where id = ?", String.class, bo);
        jdbc.update("update identity.users set status = 'DISABLED' where id = ?", bo);
        delete(bo, handle).andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> provisioning.provisionFromFortyTwo(fortyTwo(ftId, "bo2" + TestRequests.suffix())))
            .isInstanceOf(pt.vclubroom.shared.error.ForbiddenException.class);
        assertThat(users.findByFtId(ftId)).isEmpty();
    }

    @Test
    void aDeletedAccountKeepsOnlyItsPlaceholderAndItsNameStaysReserved() throws Exception {
        User rita = local(PlatformRole.USER);
        UUID id = rita.id();
        jdbc.update("insert into identity.password_resets (token_hash, user_id, expires_at, created_at) values (?, ?, now() + interval '1 hour', now())",
            "h" + TestRequests.suffix(), id);

        delete(id, "someone-else").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("CONFIRMATION_MISMATCH"));
        as(ADMIN, true, post("/api/admin/users/{id}/delete", id), "{\"confirmName\":\"" + rita.handle() + "\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_REQUIRED"));
        delete(id, "@" + rita.handle()).andExpect(status().isNoContent());

        Map<String, Object> row = jdbc.queryForMap("select * from identity.users where id = ?", id);
        assertThat(row.get("status")).isEqualTo("DELETED");
        assertThat(row.get("display_name")).isEqualTo("Deleted account");
        assertThat(row.get("deleted_at")).isNotNull();
        assertThat((String) row.get("login")).startsWith("deleted-").isEqualTo(row.get("handle"));
        assertThat(row.get("email")).isNull();
        assertThat(row.get("password_hash")).isNull();
        assertThat(jdbc.queryForObject("select count(*) from identity.password_resets where user_id = ?", Integer.class, id)).isZero();
        assertThat(jdbc.queryForObject("""
            select count(*) from audit.entries where action = 'USER_DELETED' and target_id = ? and target_label = 'Deleted account'
                and details ->> 'reason' = 'asked by email' and details -> 'ticketNumber' is null""",
            Integer.class, id.toString())).isEqualTo(1);

        Instant until = jdbc.queryForObject("select until from identity.retired_handles where handle = ?", java.sql.Timestamp.class,
            rita.handle().toLowerCase()).toInstant();
        assertThat(until).isBetween(Instant.now().plus(Duration.ofDays(89)), Instant.now().plus(Duration.ofDays(91)));   // U-95 A
        User other = local(PlatformRole.USER);
        as(other.id(), false, put("/api/me/clubroom-name"), "{\"handle\":\"" + rita.handle() + "\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("HANDLE_TAKEN"));

        delete(id, rita.handle()).andExpect(jsonPath("$.code").value("ACCOUNT_DELETED"));
        as(ADMIN, true, patch("/api/admin/users/{id}", id), "{\"status\":\"ACTIVE\",\"reason\":\"asked to come back\"}")
            .andExpect(jsonPath("$.code").value("ACCOUNT_DELETED"));
        // the code review: nor does a new password bring it back
        as(ADMIN, true, post("/api/admin/users/{id}/password", id),
            "{\"temporaryPassword\":\"a temporary one 1\",\"reason\":\"asked by email\"}")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("ACCOUNT_DELETED"));
        assertThat(jdbc.queryForObject("select password_hash from identity.users where id = ?", String.class, id)).isNull();
    }

    /**
     * The code review (privacy): every push subscription (bound to a session or not) and the calendar feed's link go,
     * and the profile picture's and banner's files go back to the orphan sweep: none stays ATTACHED, so public.
     */
    @Test
    void aDeletedAccountsPushFeedAndProfileFilesGo() throws Exception {
        User rita = local(PlatformRole.USER);
        UUID id = rita.id();
        for (String session : new String[] {"s" + TestRequests.suffix(), null}) {
            jdbc.update("""
                insert into notification.push_subscriptions (id, user_id, endpoint, p256dh, auth, session_hash, created_at)
                values (?, ?, ?, 'k', 'a', ?, now())""", UUID.randomUUID(), id, "https://push.test/" + UUID.randomUUID(), session);
        }
        jdbc.update("insert into calendar.feed_tokens (user_id, token_hash, created_at) values (?, ?, now())", id,
            (UUID.randomUUID().toString() + UUID.randomUUID()).replace("-", ""));
        UUID otherFile = UUID.randomUUID();
        for (String purpose : new String[] {"PROFILE_PICTURE", "PROFILE_BANNER", "POST_ATTACHMENT"}) {
            UUID file = "POST_ATTACHMENT".equals(purpose) ? otherFile : UUID.randomUUID();
            jdbc.update("""
                insert into media.media_objects (id, owner_id, purpose, kind, content_type, size_bytes, bucket, storage_key,
                    status, created_at, attached_at) values (?, ?, ?, 'IMAGE', 'image/png', 1, 'b', ?, 'ATTACHED', now(), now())""",
                file, id, purpose, "k/" + file);
        }

        delete(id, rita.handle()).andExpect(status().isNoContent());

        assertThat(jdbc.queryForObject("select count(*) from notification.push_subscriptions where user_id = ?", Integer.class, id)).isZero();
        assertThat(jdbc.queryForObject("select count(*) from calendar.feed_tokens where user_id = ?", Integer.class, id)).isZero();
        assertThat(jdbc.queryForObject("""
            select count(*) from media.media_objects
            where owner_id = ? and purpose in ('PROFILE_PICTURE', 'PROFILE_BANNER') and (status <> 'READY' or attached_at is not null)""",
            Integer.class, id)).isZero();
        assertThat(jdbc.queryForObject("select status from media.media_objects where id = ?", String.class, otherFile))
            .as("a post's file stays with the post").isEqualTo("ATTACHED");
    }

    /**
     * The code review: the rollback's runbook turns placeholders DISABLED for v1.4.3 and back to DELETED; the sign-in
     * method CHECK lets a placeholder through either way (deleted_at).
     */
    @Test
    void aPlaceholderTurnsDisabledForARollbackAndBack() throws Exception {
        User rita = local(PlatformRole.USER);
        delete(rita.id(), rita.handle()).andExpect(status().isNoContent());
        assertThat(jdbc.update("update identity.users set status = 'DISABLED' where status = 'DELETED' and id = ?", rita.id())).isOne();
        assertThat(jdbc.update("""
            update identity.users set status = 'DELETED' where status = 'DISABLED' and deleted_at is not null and id = ?""",
            rita.id())).isOne();
    }

    /** RB-2: the Help request a deletion answers goes in the audit line, so Admin › Audit log can name it. */
    @Test
    void theHelpRequestItAnswersGoesInTheAuditLine() throws Exception {
        User bea = local(PlatformRole.USER);
        String body = "{\"confirmName\":\"" + bea.handle() + "\",\"reason\":\"asked in Help\",\"ticketNumber\":";
        for (String bad : new String[] {"0", "-3", "1.5", "\"x\"", "true", "\"T-\"", "\"#142\""}) {   // as Rust refuses them
            as(ADMIN, true, post("/api/admin/users/{id}/delete", bea.id()), body + bad + "}")
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("TICKET_NUMBER_INVALID"))
                .andExpect(jsonPath("$.detail").value("Use the Help request's number, like T-142."));
        }
        as(ADMIN, true, post("/api/admin/users/{id}/delete", bea.id()), body + "\"T-142\"}").andExpect(status().isNoContent());   // WQ-7
        assertThat(jdbc.queryForObject("""
            select (details ->> 'ticketNumber')::int from audit.entries where action = 'USER_DELETED' and target_id = ?""",
            Integer.class, bea.id().toString())).isEqualTo(142);
    }

    @Test
    void anAdminOrYourselfCantBeDeletedThisWay() throws Exception {
        User admin = local(PlatformRole.ADMIN);
        delete(admin.id(), admin.handle()).andExpect(jsonPath("$.code").value("ACCOUNT_IS_ADMIN"));
        as(admin.id(), true, post("/api/admin/users/{id}/delete", admin.id()),
            "{\"confirmName\":\"" + admin.handle() + "\",\"reason\":\"x\"}").andExpect(jsonPath("$.code").value("CANNOT_CHANGE_SELF"));
        User someone = local(PlatformRole.USER);
        as(ADMIN, true, patch("/api/admin/users/{id}", someone.id()), "{\"status\":\"DELETED\",\"reason\":\"x\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("STATUS_INVALID"));
    }
}
