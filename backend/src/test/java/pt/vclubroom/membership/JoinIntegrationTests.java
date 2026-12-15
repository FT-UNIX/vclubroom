package pt.vclubroom.membership;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.empty;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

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
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.support.TransactionTemplate;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.club.api.JoinPolicy;
import pt.vclubroom.club.application.ClubService;
import pt.vclubroom.club.application.CreateClubCommand;
import pt.vclubroom.club.persistence.ClubRepository;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.security.Actor;

/** Join, look at my membership, leave (E07-S02), over HTTP. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class JoinIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    ClubService clubs;

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    ClubRepository clubRepository;

    @Autowired
    TransactionTemplate tx;

    private final UUID founder = UUID.randomUUID();
    private final UUID student = UUID.randomUUID();

    /** An approved club whose founder already is its owner; OPEN or APPROVAL (the default). */
    private UUID activeClub(JoinPolicy policy) {
        UUID clubId = clubs.requestCreation(new Actor(founder, false),
            new CreateClubCommand("Hiking " + TestRequests.suffix(), null, null, "Sports", List.of())).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), clubId);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(clubId, founder));
        if (policy == JoinPolicy.OPEN) {                 // no API for it until E04-S04 (club settings)
            tx.executeWithoutResult(status -> clubRepository.findById(clubId).orElseThrow().changeJoinPolicy(policy, Instant.now()));
        }
        return clubId;
    }

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

    private org.springframework.test.web.servlet.ResultActions join(UUID clubId) throws Exception {
        return mvc.perform(post("/api/clubs/{id}/join", clubId).with(user(student, false)).with(xsrf(mvc)));
    }

    /** #1519 (CF-2): a plain removal ("asked", "stopped coming") lets them join an OPEN club again like anyone. */
    @Test
    void aPlainRemovalLetsThemJoinAgain() throws Exception {
        UUID clubId = activeClub(JoinPolicy.OPEN);
        join(clubId).andExpect(status().isCreated());
        mvc.perform(delete("/api/clubs/{id}/members/{userId}", clubId, student).with(user(founder, false)).with(xsrf(mvc))
                .contentType(org.springframework.http.MediaType.APPLICATION_JSON).content("{\"moderation\":false,\"reason\":\"ignored\"}"))
            .andExpect(status().isNoContent());
        mvc.perform(get("/api/clubs/{id}/membership/me", clubId).with(user(student, false))).andExpect(jsonPath("$.mustAsk").value(false));
        join(clubId).andExpect(status().isCreated());
        assertThat(jdbc.queryForObject("select count(*) from membership.memberships where club_id = ? and user_id = ? and end_reason is not null",
            Integer.class, clubId, student)).isZero();                                     // no reason kept for a plain one
        mvc.perform(delete("/api/clubs/{id}/members/{userId}", clubId, student).with(user(founder, false)).with(xsrf(mvc))
                .contentType(org.springframework.http.MediaType.APPLICATION_JSON).content("{\"moderation\":true}"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_REQUIRED"))
            .andExpect(jsonPath("$.detail").value("Add a reason. It goes in the audit log."));
    }

    /**
     * #1519: someone removed from an OPEN club asks again instead of walking back in, and the page knows (mustAsk); asking,
     * cancelling and asking again the same day rings the approvers once; after a no, the next ask waits 7 days.
     */
    @Test
    void someoneRemovedFromAnOpenClubAsksAndWaitsAfterANo() throws Exception {
        UUID clubId = activeClub(JoinPolicy.OPEN);
        join(clubId).andExpect(status().isCreated());
        mvc.perform(delete("/api/clubs/{id}/members/{userId}", clubId, student).with(user(founder, false)).with(xsrf(mvc))
                .contentType(org.springframework.http.MediaType.APPLICATION_JSON).content("{\"reason\":\"broke the club's rules\"}"))
            .andExpect(status().isNoContent());
        mvc.perform(get("/api/clubs/{id}/membership/me", clubId).with(user(student, false)))
            .andExpect(jsonPath("$.member").value(false)).andExpect(jsonPath("$.mustAsk").value(true));

        join(clubId).andExpect(status().isAccepted()).andExpect(jsonPath("$.status").value("REQUESTED"));
        // JR-1: the request says they were removed, and why (the owner moderates content)
        mvc.perform(get("/api/clubs/{id}/join-requests", clubId).with(user(founder, false)))
            .andExpect(jsonPath("$[0].removedAt").isNotEmpty())
            .andExpect(jsonPath("$[0].removalReason").value("broke the club's rules"));
        // ...an approver who doesn't moderate content sees that they were removed, not why
        UUID approver = UUID.randomUUID();
        mvc.perform(post("/api/clubs/{id}/join", clubId).with(user(approver, false)).with(xsrf(mvc))).andExpect(status().isCreated());
        UUID role = UUID.randomUUID();
        jdbc.update("insert into membership.club_roles (id, club_id, name, permissions, position, created_at) "
            + "values (?, ?, 'Door', '{MEMBER_APPROVE}', 5, now())", role, clubId);
        jdbc.update("insert into membership.membership_roles (membership_id, role_id) "
            + "select id, ? from membership.memberships where club_id = ? and user_id = ? and status = 'ACTIVE'", role, clubId, approver);
        mvc.perform(get("/api/clubs/{id}/join-requests", clubId).with(user(approver, false)))
            .andExpect(jsonPath("$[0].removedAt").isNotEmpty())
            .andExpect(jsonPath("$[0].removalReason").doesNotExist());
        assertThat(authorization.isActiveMember(clubId, student)).isFalse();
        mvc.perform(delete("/api/clubs/{id}/join-requests/mine", clubId).with(user(student, false)).with(xsrf(mvc)))
            .andExpect(status().is2xxSuccessful());
        String request = com.jayway.jsonpath.JsonPath.read(join(clubId).andExpect(status().isAccepted())
            .andReturn().getResponse().getContentAsString(), "$.requestId");
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> assertThat(jdbc.queryForObject("""
            select count(*) from notification.notifications where recipient_id = ? and type = 'JOIN_REQUEST_RECEIVED'""",
            Integer.class, founder)).isEqualTo(1));
        assertThat(jdbc.queryForObject("""
            select link from notification.notifications where recipient_id = ? and type = 'JOIN_REQUEST_RECEIVED'""",
            String.class, founder)).contains("/settings/requests?request=");          // #1070 (UXM-138): the card in view

        mvc.perform(post("/api/clubs/{id}/join-requests/{r}/reject", clubId, request).with(user(founder, false)).with(xsrf(mvc)))
            .andExpect(status().is2xxSuccessful());
        String club = clubRepository.findById(clubId).orElseThrow().name();
        String again = java.time.format.DateTimeFormatter.ofPattern("EEE d MMM", java.util.Locale.ENGLISH)
            .withZone(java.time.ZoneId.of("Europe/Lisbon")).format(Instant.now().plus(Duration.ofDays(7)));
        join(clubId).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("JOIN_REQUEST_TOO_SOON"))
            .andExpect(jsonPath("$.detail").value(club + " didn't accept your last request. You can ask again on " + again + "."));
        jdbc.update("update membership.join_requests set decided_at = decided_at - interval '7 days' where id = ?::uuid", request);
        join(clubId).andExpect(status().isAccepted());

        UUID other = activeClub(JoinPolicy.OPEN);                         // a club they were never removed from: as before
        mvc.perform(get("/api/clubs/{id}/membership/me", other).with(user(student, false))).andExpect(jsonPath("$.mustAsk").value(false));
    }

    @Test
    void anOpenClubAdmitsAtOnceAndOnlyOnce() throws Exception {
        UUID clubId = activeClub(JoinPolicy.OPEN);

        mvc.perform(post("/api/clubs/{id}/join", clubId).with(user(student, false)).with(xsrf(mvc)))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.status").value("JOINED"))
            .andExpect(jsonPath("$.membershipId").value(notNullValue()));
        mvc.perform(get("/api/clubs/{id}/membership/me", clubId).with(user(student, false)))
            .andExpect(jsonPath("$.member").value(true))
            .andExpect(jsonPath("$.owner").value(false))
            .andExpect(jsonPath("$.roles[0].name").value("Member"))
            .andExpect(jsonPath("$.permissions", empty()));
        mvc.perform(get("/api/me/memberships").with(user(student, false)))
            .andExpect(jsonPath("$[*].clubId", hasItem(clubId.toString())));

        mvc.perform(post("/api/clubs/{id}/join", clubId).with(user(student, false)).with(xsrf(mvc)))
            .andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("ALREADY_MEMBER"));
    }

    @Test
    void anApprovalClubTakesARequestOnlyOnce() throws Exception {
        UUID clubId = activeClub(JoinPolicy.APPROVAL);

        mvc.perform(post("/api/clubs/{id}/join", clubId).with(user(student, false)).with(xsrf(mvc))
                .contentType(MediaType.APPLICATION_JSON).content("{\"message\":\"I hike every weekend\"}"))
            .andExpect(status().isAccepted())
            .andExpect(jsonPath("$.status").value("REQUESTED"));
        mvc.perform(get("/api/clubs/{id}/membership/me", clubId).with(user(student, false)))
            .andExpect(jsonPath("$.member").value(false))
            .andExpect(jsonPath("$.pendingRequest.id").value(notNullValue()))
            .andExpect(jsonPath("$.pendingInvitation").value(nullValue()));

        mvc.perform(post("/api/clubs/{id}/join", clubId).with(user(student, false)).with(xsrf(mvc)))
            .andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("JOIN_ALREADY_REQUESTED"));
    }

    @Test
    void aClubThatIsNotActiveTakesNoMembers() throws Exception {
        UUID pending = clubs.requestCreation(new Actor(founder, false),
            new CreateClubCommand("Rowing " + TestRequests.suffix(), null, null, "Sports", List.of())).id();

        mvc.perform(post("/api/clubs/{id}/join", pending).with(user(student, false)).with(xsrf(mvc)))
            .andExpect(status().isUnprocessableEntity())
            .andExpect(jsonPath("$.code").value("CLUB_NOT_ACTIVE"));
    }

    @Test
    void membersLeaveButTheLastOwnerStays() throws Exception {
        UUID clubId = activeClub(JoinPolicy.OPEN);
        mvc.perform(post("/api/clubs/{id}/join", clubId).with(user(student, false)).with(xsrf(mvc)));

        mvc.perform(delete("/api/clubs/{id}/members/me", clubId).with(user(student, false)).with(xsrf(mvc)))
            .andExpect(status().isNoContent());
        mvc.perform(get("/api/clubs/{id}/membership/me", clubId).with(user(student, false)))
            .andExpect(jsonPath("$.member").value(false));
        mvc.perform(delete("/api/clubs/{id}/members/me", clubId).with(user(student, false)).with(xsrf(mvc)))
            .andExpect(status().isUnprocessableEntity())
            .andExpect(jsonPath("$.code").value("NOT_A_MEMBER"));

        mvc.perform(delete("/api/clubs/{id}/members/me", clubId).with(user(founder, false)).with(xsrf(mvc)))
            .andExpect(status().isUnprocessableEntity())
            .andExpect(jsonPath("$.code").value("LAST_OWNER"));
    }

    @Test
    void adminsHaveEveryPermissionWithoutBeingMembers() throws Exception {
        UUID clubId = activeClub(JoinPolicy.APPROVAL);

        mvc.perform(get("/api/clubs/{id}/membership/me", clubId).with(user(UUID.randomUUID(), true)))
            .andExpect(jsonPath("$.member").value(false))
            .andExpect(jsonPath("$.permissions", hasItem("CLUB_SETTINGS_MANAGE")));
    }
}
