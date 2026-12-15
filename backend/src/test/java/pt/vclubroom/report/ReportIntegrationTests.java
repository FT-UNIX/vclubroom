package pt.vclubroom.report;

import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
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
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.security.Actor;

/** Reports (E25-S02): routed to club moderators or admins, once per person and target, reporter never shown. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ReportIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbcTemplate;

    @Autowired
    ClubService clubs;

    @Autowired
    ClubRepository clubRepository;

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    UserRepository users;

    private User founder;
    private User member;
    private UUID clubId;
    private String forum;
    private String chat;

    private User person(String name, PlatformRole role) {
        String login = "rep-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", role, Instant.now()));
    }

    private ResultActions send(MockHttpServletRequestBuilder request, User as, String json) throws Exception {
        return mvc.perform(request.with(user(as.id(), as.isAdmin())).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @BeforeEach
    void aClubWithAMember() throws Exception {
        founder = person("Fay Founder", PlatformRole.USER);
        member = person("Mo Member", PlatformRole.USER);
        clubId = clubs.requestCreation(new Actor(founder.id(), false),
            new CreateClubCommand("Reports " + TestRequests.suffix(), null, null, "Games", List.of())).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), clubId);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(clubId, founder.id()));
        tx.executeWithoutResult(s -> clubRepository.findById(clubId).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        send(post("/api/clubs/{id}/join", clubId), member, "{}").andExpect(status().isCreated());
        String spaces = mvc.perform(get("/api/clubs/{id}/spaces", clubId).with(user(founder.id(), false))).andReturn().getResponse().getContentAsString();
        forum = JsonPath.<List<String>>read(spaces, "$[0].channels[?(@.type == 'FORUM')].id").getFirst();
        chat = JsonPath.<List<String>>read(spaces, "$[0].channels[?(@.type == 'CHAT')].id").getFirst();
    }

    private ResultActions report(User as, String type, String id) throws Exception {
        return send(post("/api/reports"), as, "{\"targetType\":\"" + type + "\",\"targetId\":\"" + id + "\",\"reason\":\"SPAM\",\"details\":\"Again\"}");
    }

    @Test
    void contentInAClubGoesToItsModeratorsOnceAndAnonymously() throws Exception {
        String postId = JsonPath.read(send(post("/api/channels/{id}/posts", forum), member, "{\"title\":\"Buy now\",\"body\":\"cheap\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        String msg = String.valueOf(JsonPath.<Number>read(send(post("/api/channels/{id}/messages", chat), member,
            "{\"body\":\"spam spam\",\"clientNonce\":\"" + UUID.randomUUID() + "\"}").andReturn().getResponse().getContentAsString(), "$.id"));

        report(member, "POST", postId).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("CANNOT_REPORT_YOURSELF"));
        String reportId = JsonPath.read(report(founder, "POST", postId).andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString(), "$.id");
        report(founder, "POST", postId).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ALREADY_REPORTED"));
        report(founder, "MESSAGE", msg).andExpect(status().isCreated());

        send(get("/api/clubs/{id}/reports", clubId), founder, "").andExpect(status().isOk())
            .andExpect(jsonPath("$", hasSize(2)))
            .andExpect(jsonPath("$[*].excerpt", hasItem("Buy now — cheap")))
            .andExpect(jsonPath("$[*].excerpt", hasItem("spam spam")))
            .andExpect(jsonPath("$[0].targetAuthor.id").value(member.id().toString()))
            .andExpect(jsonPath("$[0].reporterId").doesNotExist());
        send(get("/api/clubs/{id}/reports", clubId), member, "").andExpect(status().isForbidden());

        send(post("/api/reports/{id}/dismiss", reportId), member, "").andExpect(status().isForbidden());
        send(post("/api/reports/{id}/dismiss", reportId), founder, "").andExpect(status().isNoContent());
        send(post("/api/reports/{id}/handled", reportId), founder, "")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("REPORT_ALREADY_HANDLED"));
        send(get("/api/clubs/{id}/reports", clubId), founder, "").andExpect(jsonPath("$", hasSize(1)));
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> send(get("/api/notifications"), founder, "")
            .andExpect(jsonPath("$.items[*].type", hasItem("REPORT_HANDLED"))));
    }

    private int noticesOf(User who, String title) {
        return jdbcTemplate.queryForObject("select count(*) from notification.notifications where recipient_id = ? and title = ?",
            Integer.class, who.id(), title);
    }

    /**
     * #1215 (MO-1, MO-9): a report about the club's only moderator skips them and reaches the admins at once; they
     * never see or decide it. A moderator can send a report on to the admins, once.
     */
    @Test
    void reportsAlwaysReachSomeoneButNeverThePersonTheyAreAbout() throws Exception {
        User admin = person("Ada Admin", PlatformRole.ADMIN);
        String foundersPost = JsonPath.read(send(post("/api/channels/{id}/posts", forum), founder, "{\"title\":\"Mine\",\"body\":\"x\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        String aboutFounder = JsonPath.read(report(member, "POST", foundersPost).andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString(), "$.id");
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbcTemplate.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and data->>'reportId' = ?", Integer.class,
            admin.id(), aboutFounder) == 1);
        org.assertj.core.api.Assertions.assertThat(jdbcTemplate.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and data->>'reportId' = ?", Integer.class,
            founder.id(), aboutFounder)).isZero();
        send(get("/api/clubs/{id}/reports", clubId), founder, "").andExpect(jsonPath("$[*].id", org.hamcrest.Matchers.not(hasItem(aboutFounder))));
        send(post("/api/reports/{id}/dismiss", aboutFounder), founder, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("REPORT_ABOUT_YOU"));

        String membersPost = JsonPath.read(send(post("/api/channels/{id}/posts", forum), member, "{\"title\":\"Ads\",\"body\":\"x\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        String aboutMember = JsonPath.read(report(founder, "POST", membersPost).andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString(), "$.id");
        send(post("/api/reports/{id}/send-to-admins", aboutMember), member, "").andExpect(status().isForbidden());
        send(post("/api/reports/{id}/send-to-admins", aboutMember), founder, "").andExpect(status().isNoContent());
        send(post("/api/reports/{id}/send-to-admins", aboutMember), founder, "")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("REPORT_ALREADY_SENT"));
        send(get("/api/clubs/{id}/reports", clubId), founder, "")
            .andExpect(jsonPath("$[?(@.id == '" + aboutMember + "')].sentToAdmins").value(hasItem(true)));
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbcTemplate.queryForObject("select count(*) from notification.notifications where recipient_id = ? and body = ?", Integer.class, admin.id(), "A moderator sent it to admins.") == 1);
    }

    /** #1237: handlers see what was reported as it was then, and whether it was edited or deleted since. */
    @Test
    void aReportKeepsACopyOfWhatWasReported() throws Exception {
        String postId = JsonPath.read(send(post("/api/channels/{id}/posts", forum), member, "{\"title\":\"Meet me\",\"body\":\"at the door, or else\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        report(founder, "POST", postId).andExpect(status().isCreated());
        send(get("/api/clubs/{id}/reports", clubId), founder, "")
            .andExpect(jsonPath("$[0].snapshot.text").value("Meet me\n\nat the door, or else"))
            .andExpect(jsonPath("$[0].snapshot.at").isNotEmpty())
            .andExpect(jsonPath("$[0].snapshot.changed").doesNotExist());

        jdbcTemplate.update("update forum.posts set body = 'hello', edited_at = now() + interval '1 second' where id = ?::uuid", postId);
        send(get("/api/clubs/{id}/reports", clubId), founder, "")
            .andExpect(jsonPath("$[0].excerpt").value("Meet me — hello"))
            .andExpect(jsonPath("$[0].snapshot.text").value("Meet me\n\nat the door, or else"))
            .andExpect(jsonPath("$[0].snapshot.changed").value("EDITED"));

        jdbcTemplate.update("update forum.posts set status = 'DELETED', deleted_at = now(), deleted_by = author_id where id = ?::uuid", postId);
        send(get("/api/clubs/{id}/reports", clubId), founder, "")
            .andExpect(jsonPath("$[0].deleted").value(true))
            .andExpect(jsonPath("$[0].snapshot.text").value("Meet me\n\nat the door, or else"))
            .andExpect(jsonPath("$[0].snapshot.changed").value("DELETED"));

        // #365 (F365-1): a moderator's removal is told apart from the author's delete.
        jdbcTemplate.update("update forum.posts set deleted_by = ? where id = ?::uuid", founder.id(), postId);
        send(get("/api/clubs/{id}/reports", clubId), founder, "")
            .andExpect(jsonPath("$[0].deleted").value(true))
            .andExpect(jsonPath("$[0].snapshot.changed").value("REMOVED"));

        String person = JsonPath.read(report(founder, "USER", member.id().toString()).andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString(), "$.id");
        org.assertj.core.api.Assertions.assertThat(jdbcTemplate.queryForObject(
            "select snapshot_at from report.reports where id = ?::uuid", java.sql.Timestamp.class, person)).isNull();
    }

    /**
     * #376: a report whose channel no longer exists (only a database change can do that: channels are archived, never
     * deleted) stays in the moderators' queue as gone, and they can close it.
     */
    @Test
    void aReportWhoseChannelIsGoneStaysListedAsGone() throws Exception {
        String postId = JsonPath.read(send(post("/api/channels/{id}/posts", forum), member, "{\"title\":\"Gone soon\",\"body\":\"x\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        String reportId = JsonPath.read(report(founder, "POST", postId).andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString(), "$.id");
        jdbcTemplate.update("delete from space.channels where id = ?::uuid", forum);

        send(get("/api/clubs/{id}/reports", clubId), founder, "")
            .andExpect(jsonPath("$[?(@.id == '" + reportId + "')].deleted").value(org.hamcrest.Matchers.contains(true)))
            .andExpect(jsonPath("$[?(@.id == '" + reportId + "')].excerpt").value(org.hamcrest.Matchers.contains((Object) null)));
        send(post("/api/reports/{id}/dismiss", reportId), founder, "").andExpect(status().isNoContent());
    }

    @Test
    void peopleGoToPlatformAdmins() throws Exception {
        User admin = person("Al Admin", PlatformRole.ADMIN);
        String reportId = JsonPath.read(report(founder, "USER", member.id().toString()).andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString(), "$.id");
        report(founder, "USER", founder.id().toString()).andExpect(status().isBadRequest());

        send(get("/api/admin/reports"), admin, "").andExpect(jsonPath("$[?(@.id == '" + reportId + "')].link", hasItem("/u/" + member.login())));
        send(get("/api/clubs/{id}/reports", clubId), founder, "").andExpect(jsonPath("$", hasSize(0)));    // not the club's
        send(post("/api/reports/{id}/handled", reportId), founder, "").andExpect(status().isForbidden());
        send(post("/api/reports/{id}/handled", reportId), admin, "").andExpect(status().isNoContent());
    }

    @Test
    void unknownOrMalformedTargets() throws Exception {
        report(founder, "POST", UUID.randomUUID().toString()).andExpect(status().isNotFound())
            .andExpect(jsonPath("$.code").value("REPORT_TARGET_NOT_FOUND"));
        report(founder, "MESSAGE", "not-a-number").andExpect(status().isNotFound());
        report(founder, "CLUB", UUID.randomUUID().toString()).andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("REPORT_TARGET_INVALID"));
    }

    /** A Board-only forum: Bo (in Board) writes, Mo (in Board) reports. Max moderates the club but isn't in Board. */
    @Test
    void reportsStayWithPeopleWhoMayReadTheContent() throws Exception {
        User outsider = person("Out Sider", PlatformRole.USER);
        User mod = person("Max Mod", PlatformRole.USER);
        User bo = person("Bo Board", PlatformRole.USER);
        for (User u : List.of(mod, bo)) {
            send(post("/api/clubs/{id}/join", clubId), u, "{}").andExpect(status().isCreated());
        }
        String board = JsonPath.read(send(post("/api/clubs/{id}/groups", clubId), founder, "{\"name\":\"Board\"}")
            .andReturn().getResponse().getContentAsString(), "$.id");
        for (User u : List.of(member, bo)) {
            send(put("/api/clubs/{id}/groups/{g}/members/{u}", clubId, board, u.id()), founder, "").andExpect(status().isNoContent());
        }
        String rule = "{\"level\":\"GROUPS\",\"groupIds\":[\"" + board + "\"]}";
        String space = JsonPath.read(send(post("/api/clubs/{id}/spaces", clubId), founder,
            "{\"name\":\"Board room\",\"readRule\":" + rule + ",\"writeRule\":" + rule + "}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        String minutes = JsonPath.read(send(post("/api/spaces/{id}/channels", space), founder, "{\"type\":\"FORUM\",\"name\":\"Minutes\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        String modRole = JsonPath.read(send(post("/api/clubs/{id}/roles", clubId), founder,
            "{\"name\":\"Mods\",\"color\":\"#10b981\",\"permissions\":[\"CONTENT_MODERATE\"]}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        send(put("/api/clubs/{id}/members/{userId}/roles", clubId, mod.id()), founder, "{\"roleIds\":[\"" + modRole + "\"]}")
            .andExpect(status().is2xxSuccessful());
        String postId = JsonPath.read(send(post("/api/channels/{id}/posts", minutes), bo, "{\"title\":\"Treasurer\",\"body\":\"secret budget talk\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        send(get("/api/channels/{id}/posts", minutes), mod, "").andExpect(status().isForbidden());        // Max can't read it

        // Someone who can't read the content can't report it (nor learn it exists).
        report(outsider, "POST", postId).andExpect(status().isNotFound());
        report(member, "POST", postId).andExpect(status().isCreated());
        // A moderator who can't read the channel doesn't see what's in it through the queue.
        send(get("/api/clubs/{id}/reports", clubId), mod, "").andExpect(status().isOk())
            .andExpect(jsonPath("$[*].excerpt", org.hamcrest.Matchers.not(hasItem("Treasurer — secret budget talk"))));

        // #1425: nor once the channel is gone: the report shows (to be closed), without the copy taken at report time;
        // the owner, who reads every space, still has it.
        jdbcTemplate.update("delete from space.channels where id = ?::uuid", minutes);
        String row = "$[?(@.targetId == '" + postId + "')]";
        send(get("/api/clubs/{id}/reports", clubId), mod, "").andExpect(status().isOk())
            .andExpect(jsonPath(row + ".deleted").value(org.hamcrest.Matchers.contains(true)))
            .andExpect(jsonPath(row + ".snapshot").value(org.hamcrest.Matchers.contains((Object) null)));
        send(get("/api/clubs/{id}/reports", clubId), founder, "")
            .andExpect(jsonPath(row + ".snapshot.text").value(org.hamcrest.Matchers.contains("Treasurer\n\nsecret budget talk")));
    }

    /** #1425: like deciding it, nobody sends a report about themselves to the admins. */
    @Test
    void nobodySendsAReportAboutThemselvesToTheAdmins() throws Exception {
        String postId = JsonPath.read(send(post("/api/channels/{id}/posts", forum), founder, "{\"title\":\"Mine\",\"body\":\"x\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        String reportId = JsonPath.read(report(member, "POST", postId).andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString(), "$.id");
        send(post("/api/reports/{id}/send-to-admins", reportId), founder, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("REPORT_ABOUT_YOU"));
    }

    /** #1482: an admin's own reported post is for the other admins, never their own queue, as in every other queue. */
    @Test
    void anAdminsOwnReportedPostIsLeftOutOfTheirQueue() throws Exception {
        User writer = person("Wes Writer", PlatformRole.ADMIN);
        User other = person("Oda Other", PlatformRole.ADMIN);
        send(post("/api/clubs/{id}/join", clubId), writer, "{}").andExpect(status().isCreated());
        String postId = JsonPath.read(send(post("/api/channels/{id}/posts", forum), writer, "{\"title\":\"Mine\",\"body\":\"hm\"}")
            .andReturn().getResponse().getContentAsString(), "$.id");
        report(founder, "POST", postId).andExpect(status().isCreated());
        String row = "$.items[?(@.report.targetId == '" + postId + "')]";

        String theirs = send(get("/api/admin/reports/club-content").param("size", "100"), writer, "").andReturn().getResponse().getContentAsString();
        org.assertj.core.api.Assertions.assertThat(JsonPath.<List<Object>>read(theirs, row)).isEmpty();
        String others = send(get("/api/admin/reports/club-content").param("size", "100"), other, "").andReturn().getResponse().getContentAsString();
        org.assertj.core.api.Assertions.assertThat(JsonPath.<List<Object>>read(others, row)).hasSize(1);
        org.assertj.core.api.Assertions.assertThat(JsonPath.<Number>read(others, "$.totalElements").longValue())
            .isEqualTo(JsonPath.<Number>read(theirs, "$.totalElements").longValue() + 1);   // the count leaves it out too
    }

    /**
     * E34-S06: the admins' queue across clubs: one row per reported item with how many reported it and every report id;
     * admins decide club reports too. Also people search by email and the orphaned-club filter, for the same console.
     */
    @Test
    void adminsSeeReportedClubContentAcrossClubsAndOrphanedClubs() throws Exception {
        User admin = person("Ada Admin", PlatformRole.ADMIN);
        User third = person("Tia Third", PlatformRole.USER);
        send(post("/api/clubs/{id}/join", clubId), third, "{}").andExpect(status().isCreated());
        String postId = JsonPath.read(send(post("/api/channels/{id}/posts", forum), member, "{\"title\":\"Buy now\",\"body\":\"cheap\"}")
            .andReturn().getResponse().getContentAsString(), "$.id");
        report(founder, "POST", postId).andExpect(status().isCreated());
        report(third, "POST", postId).andExpect(status().isCreated());

        String queue = send(get("/api/admin/reports/club-content").param("size", "100"), admin, "").andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        String row = "$.items[?(@.report.targetId == '" + postId + "')]";
        org.assertj.core.api.Assertions.assertThat(JsonPath.<List<Integer>>read(queue, row + ".reporters")).containsExactly(2);
        org.assertj.core.api.Assertions.assertThat(JsonPath.<List<String>>read(queue, row + ".clubSlug")).hasSize(1).doesNotContainNull();
        org.assertj.core.api.Assertions.assertThat(JsonPath.<List<String>>read(queue, row + ".report.link")).hasSize(1).doesNotContainNull();
        List<String> ids = JsonPath.<List<List<String>>>read(queue, row + ".reportIds").getFirst();
        org.assertj.core.api.Assertions.assertThat(ids).hasSize(2);
        send(get("/api/admin/reports/club-content"), founder, "").andExpect(status().isForbidden());
        for (String id : ids) {
            send(post("/api/reports/{id}/handled", id), admin, "").andExpect(status().isNoContent());
        }
        String after = send(get("/api/admin/reports/club-content").param("size", "100"), admin, "").andReturn().getResponse().getContentAsString();
        org.assertj.core.api.Assertions.assertThat(JsonPath.<List<Object>>read(after, row)).isEmpty();

        // People: search by part of an email.
        send(get("/api/admin/users").param("query", third.email().substring(0, third.email().indexOf('@'))), admin, "")
            .andExpect(jsonPath("$.items[*].id", hasItem(third.id().toString())));

        // Clubs: once its owners are gone, the club is flagged and listed under ownerless.
        String slug = JsonPath.read(send(get("/api/clubs/{id}", clubId), admin, "").andReturn().getResponse().getContentAsString(), "$.slug");
        send(get("/api/admin/clubs").param("status", "ACTIVE").param("ownerless", "true").param("size", "100"), admin, "")
            .andExpect(jsonPath("$.items[?(@.id == '" + clubId + "')]", hasSize(0)));
        jdbcTemplate.update("""
            delete from membership.membership_roles mr using membership.club_roles r
            where mr.role_id = r.id and r.club_id = ? and r.system_role = 'OWNER'""", clubId);
        send(get("/api/admin/clubs").param("status", "ACTIVE").param("ownerless", "true").param("size", "100"), admin, "")
            .andExpect(jsonPath("$.items[?(@.id == '" + clubId + "')].ownerless", hasItem(true)))
            .andExpect(jsonPath("$.items[?(@.id == '" + clubId + "')].slug", hasItem(slug)));
    }
}
