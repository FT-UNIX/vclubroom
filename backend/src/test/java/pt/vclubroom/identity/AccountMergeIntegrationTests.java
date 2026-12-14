package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.hasItem;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import tools.jackson.databind.ObjectMapper;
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
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.support.TransactionTemplate;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.club.api.JoinPolicy;
import pt.vclubroom.club.application.ClubService;
import pt.vclubroom.club.application.CreateClubCommand;
import pt.vclubroom.club.persistence.ClubRepository;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.FortyTwoProfile;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.security.Actor;

/** E37-S04: an admin merges a duplicate account into the one the person keeps, after a dry run that changes nothing. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class AccountMergeIntegrationTests {

    private static final UUID ADMIN = UUID.randomUUID();

    @Autowired
    MockMvc mvc;

    @Autowired
    pt.vclubroom.calendar.application.FeedTokenService feeds;

    @Autowired
    UserRepository users;

    @Autowired
    ClubService clubs;

    @Autowired
    ClubRepository clubRepository;

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    ObjectMapper json;

    private ResultActions as(User who, MockHttpServletRequestBuilder request, String body) throws Exception {
        return mvc.perform(request.with(user(who.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(body));
    }

    private ResultActions admin(MockHttpServletRequestBuilder request, String body) throws Exception {
        return mvc.perform(request.with(user(ADMIN, true)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(body));
    }

    @Autowired
    pt.vclubroom.identity.application.TwoFactorService twoFactor;

    /** #1458: a second factor merged into an account without one still answers its codes there (it's re-sealed). */
    @Test
    void aMergedInSecondFactorWorksForTheAccountThatStays() throws Exception {
        User keep = local("Mo Keep");
        User dup = local("Mo Dup");
        while (Instant.now().getEpochSecond() % pt.vclubroom.identity.domain.Totp.PERIOD_SECONDS
            > pt.vclubroom.identity.domain.Totp.PERIOD_SECONDS - 10) {
            Thread.sleep(500);                                           // well inside a step
        }
        byte[] secret = base32Decode(twoFactor.start(dup.id()).secret());
        long step = pt.vclubroom.identity.domain.Totp.stepAt(Instant.now());
        twoFactor.confirm(dup.id(), pt.vclubroom.identity.domain.Totp.codeAt(secret, step - 1));
        jdbc.update("update identity.two_factor set failed_attempts = 3 where user_id = ?", dup.id());

        admin(post("/api/admin/users/{id}/merge", keep.id()),
            "{\"mergeInId\":\"" + dup.id() + "\",\"confirmLogin\":\"" + keep.login() + "\",\"reason\":\"same person\"}")
            .andExpect(status().isOk());

        assertThat(twoFactor.isOn(keep.id())).isTrue();
        assertThat(jdbc.queryForObject("select failed_attempts from identity.two_factor where user_id = ?", Integer.class, keep.id()))
            .isZero();
        twoFactor.verify(keep.id(), pt.vclubroom.identity.domain.Totp.codeAt(secret, step), null);   // no 500: it opens
    }

    private static byte[] base32Decode(String text) {
        String alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        int buffer = 0;
        int bits = 0;
        for (char c : text.replace("=", "").toUpperCase(java.util.Locale.ROOT).toCharArray()) {
            buffer = (buffer << 5) | alphabet.indexOf(c);
            bits += 5;
            if (bits >= 8) {
                out.write((buffer >> (bits - 8)) & 0xff);
                bits -= 8;
            }
        }
        return out.toByteArray();
    }

    private User local(String name) {
        String login = "mrg-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x-password-1", PlatformRole.USER, Instant.now()));
    }

    private User student(String name) {
        String login = "stu" + TestRequests.suffix();
        return users.save(User.registerFromFortyTwo(new FortyTwoProfile(System.nanoTime(), login, login + "@student.42lisboa.com", name,
            null, null, null, false, false, List.of(), List.of()), Instant.now(), false));
    }

    private UUID club(User founder, User... members) throws Exception {
        UUID id = clubs.requestCreation(new Actor(founder.id(), false),
            new CreateClubCommand("Merge club " + TestRequests.suffix(), null, null, "Games", List.of())).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), id);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(id, founder.id()));
        tx.executeWithoutResult(s -> clubRepository.findById(id).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        for (User m : members) {
            as(m, post("/api/clubs/{id}/join", id), "{}").andExpect(status().isCreated());
        }
        return id;
    }

    private void report(User reporter, String type, User about, String pictureUrl) {
        jdbc.update("""
            insert into report.reports (id, reporter_id, target_type, target_id, target_author_id, reason, created_at, picture_ref, picture_url)
            values (?, ?, ?, ?, ?, 'OTHER', now(), ?, ?)""", UUID.randomUUID(), reporter.id(), type, about.id().toString(), about.id(),
            pictureUrl == null ? null : "FORTY_TWO", pictureUrl);
    }

    private void befriend(User a, User b) throws Exception {
        as(a, post("/api/me/friend-requests"), "{\"userId\":\"" + b.id() + "\"}").andExpect(status().isOk());
        as(b, post("/api/me/friend-requests"), "{\"userId\":\"" + a.id() + "\"}").andExpect(jsonPath("$.status").value("FRIENDS"));
    }

    private String talk(User from, User to, String text) throws Exception {
        String id = json.readTree(as(from, post("/api/conversations"), "{\"userIds\":[\"" + to.id() + "\"]}")
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString()).get("id").asText();
        as(from, post("/api/conversations/{id}/messages", id), "{\"body\":\"" + text + "\"}").andExpect(status().isCreated());
        return id;
    }

    private int count(String sql, Object... args) {
        return jdbc.queryForObject(sql, Integer.class, args);
    }

    private int activeMemberships(UUID userId, UUID clubId) {
        return count("select count(*) from membership.memberships where user_id = ? and club_id = ? and status = 'ACTIVE'", userId, clubId);
    }

    @Test
    void aDuplicateIsMergedIntoTheAccountThatStays() throws Exception {
        User keep = local("Ana Keep");
        User dup = student("Ana Dup");
        User cy = local("Cy");
        User eve = local("Eve");
        UUID owned = club(dup, keep);                      // dup owns it, keep is a member: keep becomes an owner
        UUID both = club(cy, keep, dup);                   // both in it: one membership stays
        UUID onlyDup = club(cy, dup);
        UUID removedDup = club(cy, keep, dup);             // dup was removed: keep is removed too (sanctions carry over)
        as(cy, delete("/api/clubs/{c}/members/{u}", removedDup, dup.id()), "").andExpect(status().is2xxSuccessful());
        befriend(dup, cy);
        befriend(keep, cy);
        befriend(keep, dup);
        talk(dup, cy, "from the other account");
        String kept = talk(keep, cy, "from the kept account");
        feeds.rotate(dup.id());                            // #1114: the duplicate's calendar link ends with it
        talk(keep, dup, "talking to myself");
        as(dup, put("/api/me/blocks/{id}", eve.id()), "").andExpect(status().is2xxSuccessful());
        report(cy, "USER", dup, null);                     // reports about both accounts, and dup's picture, follow to keep
        report(cy, "USER", keep, null);
        report(cy, "PROFILE_PICTURE", dup, "https://cdn.intra.42.fr/users/dup.jpg");
        // #1458: dup's browsers stop getting pushes (they'd get keep's); keep's own settings win.
        jdbc.update("""
            insert into notification.push_subscriptions (id, user_id, platform, endpoint, p256dh, auth, created_at)
            values (gen_random_uuid(), ?, 'web', ?, 'k', 'a', now())""", dup.id(), "https://fcm.googleapis.com/fcm/send/" + dup.id());
        jdbc.update("insert into notification.settings (user_id, show_message_text) values (?, false)", dup.id());
        jdbc.update("insert into notification.settings (user_id, show_message_text) values (?, true)", keep.id());
        // #1142: dup's club blocks carry over (not from a club keep will own), and blocks dup gave are keep's.
        UUID blockedFrom = club(cy, keep);                 // keep is in it: dup's block ends that, as a removal does
        String clubBlock = "insert into membership.club_blocks (club_id, user_id, blocked_by, blocked_at) values (?, ?, ?, now())";
        jdbc.update(clubBlock, blockedFrom, dup.id(), cy.id());
        jdbc.update(clubBlock, owned, dup.id(), cy.id());
        jdbc.update(clubBlock, both, eve.id(), dup.id());
        UUID ownedBlocked = club(dup);                     // keep was blocked from a club dup owns: keep owns it now, unblocked
        jdbc.update(clubBlock, ownedBlocked, keep.id(), dup.id());

        admin(get("/api/admin/users/{id}/merge", keep.id()).param("mergeIn", dup.id().toString()), "")
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.blockers").isEmpty())
            .andExpect(jsonPath("$.keep.login").value(keep.login()))
            .andExpect(jsonPath("$.mergeIn.fortyTwoLogin").value(dup.login()))
            .andExpect(jsonPath("$.moves[?(@.key == 'CLUBS_BOTH')].count", hasItem(2)))
            .andExpect(jsonPath("$.moves[?(@.key == 'OWNED_CLUBS')].count", hasItem(2)))
            .andExpect(jsonPath("$.moves[?(@.key == 'RESTRICTIONS')].count", hasItem(2)))   // the removal and the block
            .andExpect(jsonPath("$.moves[?(@.key == 'CONVERSATIONS_JOINED')].count", hasItem(1)))
            .andExpect(jsonPath("$.moves[?(@.key == 'CONVERSATIONS_BETWEEN')].count", hasItem(1)))
            .andExpect(jsonPath("$.moves[?(@.key == 'SIGN_IN_42')].names[0]").value(dup.login()));
        assertThat(activeMemberships(dup.id(), onlyDup)).isEqualTo(1);           // the dry run wrote nothing
        assertThat(activeMemberships(keep.id(), removedDup)).isEqualTo(1);

        String body = "{\"mergeInId\":\"%s\",\"confirmLogin\":\"%s\",\"reason\":%s}";
        admin(post("/api/admin/users/{id}/merge", keep.id()), body.formatted(dup.id(), keep.login(), "\" \""))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_REQUIRED"));
        admin(post("/api/admin/users/{id}/merge", keep.id()), body.formatted(dup.id(), dup.login(), "\"T-7\""))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("CONFIRMATION_MISMATCH"));
        admin(post("/api/admin/users/{id}/merge", keep.id()), body.formatted(dup.id(), keep.login().toUpperCase(), "\"T-7, same person\""))
            .andExpect(status().isOk());

        assertThat(jdbc.queryForObject("select merged_into from identity.users where id = ?", UUID.class, dup.id())).isEqualTo(keep.id());
        assertThat(feeds.hasCalendarLink(keep.id()) || feeds.hasCalendarLink(dup.id())).as("#1114: not moved, ended").isFalse();
        assertThat(jdbc.queryForList("select target_type from report.reports where reporter_id = ? and target_id = ? order by target_type",
            String.class, cy.id(), keep.id().toString())).containsExactly("PROFILE_PICTURE", "USER");
        assertThat(jdbc.queryForObject("select count(*) from report.reports where target_id = ?", Integer.class, dup.id().toString())).isZero();
        assertThat(jdbc.queryForObject("select status from identity.users where id = ?", String.class, dup.id())).isEqualTo("DISABLED");
        assertThat(jdbc.queryForObject("select ft_login from identity.users where id = ?", String.class, keep.id())).isEqualTo(dup.login());
        assertThat(jdbc.queryForObject("select password_hash from identity.users where id = ?", String.class, keep.id())).isEqualTo("{noop}x-password-1");
        assertThat(authorization.isOwner(owned, keep.id())).isTrue();
        assertThat(activeMemberships(keep.id(), owned)).isEqualTo(1);
        assertThat(activeMemberships(keep.id(), both)).isEqualTo(1);
        assertThat(activeMemberships(keep.id(), onlyDup)).isEqualTo(1);
        assertThat(activeMemberships(keep.id(), removedDup)).isZero();
        assertThat(count("select count(*) from membership.memberships where user_id = ?", dup.id())).isZero();
        assertThat(count("select count(*) from social.friendships where user_a = least(?::uuid, ?::uuid) and user_b = greatest(?::uuid, ?::uuid)",
            keep.id(), cy.id(), keep.id(), cy.id())).isEqualTo(1);
        assertThat(count("select count(*) from social.friendships where user_a = ? or user_b = ?", dup.id(), dup.id())).isZero();
        assertThat(count("select count(*) from conversation.messages where conversation_id = ?::uuid", kept)).isEqualTo(2);
        assertThat(count("select count(*) from conversation.conversations where direct_key like ?", "%" + dup.id() + "%")).isZero();
        assertThat(count("select count(*) from identity.blocks where blocker_id = ? and blocked_id = ?", keep.id(), eve.id())).isEqualTo(1);
        assertThat(count("select count(*) from notification.push_subscriptions where user_id in (?, ?)", keep.id(), dup.id())).isZero();
        assertThat(count("select count(*) from membership.club_blocks where user_id = ? and club_id = ?", keep.id(), blockedFrom)).isEqualTo(1);
        assertThat(activeMemberships(keep.id(), blockedFrom)).isZero();
        assertThat(count("select count(*) from membership.memberships where user_id = ? and club_id = ? and status = 'REMOVED' and ended_by = ?",
            keep.id(), blockedFrom, cy.id())).isEqualTo(1);
        assertThat(count("select count(*) from membership.club_blocks where user_id = ? and club_id = ?", keep.id(), owned)).isZero();
        assertThat(authorization.isOwner(ownedBlocked, keep.id())).isTrue();
        assertThat(count("select count(*) from membership.club_blocks where user_id = ? and club_id = ?", keep.id(), ownedBlocked)).isZero();
        assertThat(count("select count(*) from membership.club_blocks where user_id = ? and blocked_by = ?", eve.id(), keep.id())).isEqualTo(1);
        assertThat(count("select count(*) from membership.club_blocks where user_id = ? or blocked_by = ?", dup.id(), dup.id())).isZero();
        assertThat(jdbc.queryForObject("select show_message_text from notification.settings where user_id = ?", Boolean.class, keep.id())).isTrue();
        assertThat(count("select count(*) from notification.settings where user_id = ?", dup.id())).isZero();
        assertThat(jdbc.queryForObject("""
            select details->>'reason' from audit.entries where action = 'ACCOUNT_MERGED' and target_id = ?""", String.class, keep.id().toString()))
            .isEqualTo("T-7, same person");

        as(cy, get("/api/users/by-login/{login}/profile", dup.login()), "")
            .andExpect(status().isOk()).andExpect(jsonPath("$.person.login").value(keep.login()));     // old links lead on
        admin(get("/api/admin/users/{id}/merge", keep.id()).param("mergeIn", dup.id().toString()), "")
            .andExpect(jsonPath("$.blockers[0]").value("ALREADY_MERGED"));
        admin(patch("/api/admin/users/{id}", dup.id()), "{\"status\":\"ACTIVE\",\"reason\":\"Back\"}")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("ACCOUNT_MERGED"));
        admin(get("/api/admin/users").param("query", dup.login()), "")
            .andExpect(jsonPath("$.items[0].mergedIntoHandle").value(keep.login()));
    }

    /**
     * #1525 (#1458): nothing merges into an admin. A disabled duplicate merged into the last admin would disable them
     * (past LAST_ADMIN), and a password account merged into a 42-only admin would give them a password someone knows.
     */
    @Test
    void nothingMergesIntoAnAdmin() throws Exception {
        String words = "Login methods can't move into an admin account. Close the duplicate account instead.";
        User onlyAdmin = users.save(User.createLocal("adm-" + TestRequests.suffix(), "Only Admin", null, "{noop}x-password-1",
            PlatformRole.ADMIN, Instant.now()));
        User duplicate = local("Disabled Dup");
        duplicate.disable(Instant.now());
        users.save(duplicate);
        admin(get("/api/admin/users/{id}/merge", onlyAdmin.id()).param("mergeIn", duplicate.id().toString()), "")
            .andExpect(jsonPath("$.blockers").value(org.hamcrest.Matchers.hasItem("MERGE_INTO_ADMIN")));
        admin(post("/api/admin/users/{id}/merge", onlyAdmin.id()),
            "{\"mergeInId\":\"" + duplicate.id() + "\",\"confirmLogin\":\"" + onlyAdmin.login() + "\",\"reason\":\"x\"}")
            .andExpect(jsonPath("$.code").value("MERGE_INTO_ADMIN")).andExpect(jsonPath("$.detail").value(words));
        assertThat(users.findById(onlyAdmin.id()).orElseThrow().isActive()).isTrue();

        User fortyTwoAdmin = student("Ft Admin");
        fortyTwoAdmin.changeRole(PlatformRole.ADMIN, Instant.now());
        users.save(fortyTwoAdmin);
        User withPassword = local("Has Password");
        admin(post("/api/admin/users/{id}/merge", fortyTwoAdmin.id()),
            "{\"mergeInId\":\"" + withPassword.id() + "\",\"confirmLogin\":\"" + fortyTwoAdmin.login() + "\",\"reason\":\"x\"}")
            .andExpect(jsonPath("$.code").value("MERGE_INTO_ADMIN"));
        assertThat(users.findById(fortyTwoAdmin.id()).orElseThrow().passwordHash()).isNull();
    }

    @Test
    void someMergesAreRefused() throws Exception {
        User keep = student("Kay");
        User other = student("Oth");
        admin(get("/api/admin/users/{id}/merge", keep.id()).param("mergeIn", other.id().toString()), "")
            .andExpect(jsonPath("$.blockers[0]").value("DIFFERENT_42"));
        admin(post("/api/admin/users/{id}/merge", keep.id()),
            "{\"mergeInId\":\"" + other.id() + "\",\"confirmLogin\":\"" + keep.login() + "\",\"reason\":\"x\"}")
            .andExpect(jsonPath("$.code").value("DIFFERENT_42"));
        User admin = users.save(User.createLocal("adm-" + TestRequests.suffix(), "Ad", null, "{noop}x-password-1", PlatformRole.ADMIN, Instant.now()));
        admin(get("/api/admin/users/{id}/merge", keep.id()).param("mergeIn", admin.id().toString()), "")
            .andExpect(jsonPath("$.blockers").value(org.hamcrest.Matchers.contains("MERGE_IN_ADMIN")));
        admin(get("/api/admin/users/{id}/merge", keep.id()).param("mergeIn", keep.id().toString()), "")
            .andExpect(jsonPath("$.blockers[0]").value("SAME_ACCOUNT"));

        // #1458: never into an admin account, and never into your own
        User dup = local("Ad Dup");
        admin(get("/api/admin/users/{id}/merge", admin.id()).param("mergeIn", dup.id().toString()), "")
            .andExpect(jsonPath("$.blockers").value(org.hamcrest.Matchers.contains("MERGE_INTO_ADMIN")));
        admin(post("/api/admin/users/{id}/merge", admin.id()),
            "{\"mergeInId\":\"" + dup.id() + "\",\"confirmLogin\":\"" + admin.login() + "\",\"reason\":\"x\"}")
            .andExpect(jsonPath("$.code").value("MERGE_INTO_ADMIN"))
            .andExpect(jsonPath("$.detail").value("Login methods can't move into an admin account. Close the duplicate account instead."));
        mvc.perform(get("/api/admin/users/{id}/merge", admin.id()).param("mergeIn", dup.id().toString()).with(user(admin.id(), true)))
            .andExpect(jsonPath("$.blockers").value(org.hamcrest.Matchers.contains("MERGE_OWN_ACCOUNT")));
        mvc.perform(post("/api/admin/users/{id}/merge", admin.id()).with(user(admin.id(), true)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"mergeInId\":\"" + dup.id() + "\",\"confirmLogin\":\"" + admin.login() + "\",\"reason\":\"x\"}"))
            .andExpect(jsonPath("$.code").value("MERGE_OWN_ACCOUNT"))
            .andExpect(jsonPath("$.detail").value("You can't merge an account into your own."));
        assertThat(jdbc.queryForObject("select merged_into from identity.users where id = ?", UUID.class, dup.id())).isNull();
    }
}
