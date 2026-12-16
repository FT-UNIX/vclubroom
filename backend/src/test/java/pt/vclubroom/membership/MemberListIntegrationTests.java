package pt.vclubroom.membership;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.hasItem;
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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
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

/** The member list and member removal (E07-S04): members see each other; MEMBER_REMOVE never touches owners. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class MemberListIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    ClubService clubs;

    @Autowired
    ClubRepository clubRepository;

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    UserRepository users;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    org.springframework.context.ApplicationEventPublisher events;

    private final UUID admin = UUID.randomUUID();
    private UUID founder;
    private UUID bob;
    private UUID carol;
    private UUID clubId;

    private UUID person(String name) {
        String login = name.toLowerCase().replace(' ', '.') + "-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now())).id();
    }

    private ResultActions members(UUID as, String query) throws Exception {
        return mvc.perform(get("/api/clubs/{id}/members" + query, clubId).with(user(as, as.equals(admin))));
    }

    private ResultActions remove(UUID as, UUID who) throws Exception {
        return mvc.perform(delete("/api/clubs/{id}/members/{userId}", clubId, who).with(user(as, as.equals(admin))).with(xsrf(mvc)));
    }

    /** An OPEN club: its founder (the owner), and bob and carol, who joined. */
    @BeforeEach
    void aClubWithMembers() throws Exception {
        founder = person("Ada Founder");
        bob = person("Bob Martins");
        carol = person("Carol Silva");
        clubId = clubs.requestCreation(new Actor(founder, false),
            new CreateClubCommand("Chess " + TestRequests.suffix(), null, null, "Games", List.of())).id();
        clubs.approve(new Actor(admin, true), clubId);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(clubId, founder));
        tx.executeWithoutResult(s -> clubRepository.findById(clubId).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        for (UUID who : List.of(carol, bob)) {
            mvc.perform(post("/api/clubs/{id}/join", clubId).with(user(who, false)).with(xsrf(mvc))).andExpect(status().isCreated());
        }
    }

    @Test
    void membersSeeWhoIsInTheClubOwnersFirst() throws Exception {
        members(bob, "")
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.items[*].displayName", contains("Ada Founder", "Bob Martins", "Carol Silva")))
            .andExpect(jsonPath("$.items[0].owner").value(true))
            .andExpect(jsonPath("$.items[0].roles[*].name", hasItem("Owner")))
            .andExpect(jsonPath("$.items[1].owner").value(false))
            .andExpect(jsonPath("$.totalElements").value(3));
        members(bob, "?query=SIL").andExpect(jsonPath("$.items[*].displayName", contains("Carol Silva")));
        members(bob, "?page=1&size=1").andExpect(jsonPath("$.items[*].displayName", contains("Bob Martins")))
            .andExpect(jsonPath("$.totalElements").value(3));

        members(UUID.randomUUID(), "").andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MEMBERS_ONLY"));
        members(admin, "").andExpect(status().isOk());                                       // R-08
    }

    /** #1212: pickers leave out people with a block either way; an ownership invitation across one is refused. */
    @Test
    void pickersAndOwnershipInvitationsRespectBlocks() throws Exception {
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put("/api/me/blocks/{id}", founder)
            .with(user(bob, false)).with(xsrf(mvc))).andExpect(status().isNoContent());     // Bob blocked Ada
        mvc.perform(get("/api/clubs/{id}/members", clubId).with(user(founder, false)))
            .andExpect(jsonPath("$.items[*].userId", org.hamcrest.Matchers.hasItem(bob.toString())));   // the list shows everyone
        mvc.perform(get("/api/clubs/{id}/members", clubId).param("excludeBlocked", "true").with(user(founder, false)))
            .andExpect(jsonPath("$.items[*].userId", org.hamcrest.Matchers.not(org.hamcrest.Matchers.hasItem(bob.toString()))))
            .andExpect(jsonPath("$.items[*].userId", org.hamcrest.Matchers.hasItem(carol.toString())));
        mvc.perform(post("/api/clubs/{id}/ownership-invitations", clubId).with(user(founder, false)).with(xsrf(mvc))
                .contentType(org.springframework.http.MediaType.APPLICATION_JSON).content("{\"inviteeId\":\"" + bob + "\",\"transfer\":false}"))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("OWNERSHIP_INVITE_NOT_ALLOWED"))
            .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.matchesPattern("Bob Martins can't be invited to own Chess .+\\.")));
    }

    @Test
    void ownersRemoveMembersButNobodyRemovesAnOwner() throws Exception {
        remove(bob, carol).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PERMISSION_DENIED"));

        remove(founder, carol).andExpect(status().isNoContent());
        assertThat(authorization.activeMemberIds(clubId)).doesNotContain(carol);
        assertThat(jdbc.queryForObject("select status from membership.memberships where club_id = ? and user_id = ?",
            String.class, clubId, carol)).isEqualTo("REMOVED");
        remove(founder, carol).andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("MEMBER_NOT_FOUND"));

        remove(founder, founder).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CANNOT_REMOVE_SELF"));
        remove(admin, founder).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CANNOT_REMOVE_OWNER"));
        members(founder, "").andExpect(jsonPath("$.items[*].displayName", contains("Ada Founder", "Bob Martins")));
    }

    private ResultActions block(UUID as, UUID who, String reason) throws Exception {
        return mvc.perform(post("/api/clubs/{id}/members/{userId}/block", clubId, who).with(user(as, false)).with(xsrf(mvc))
            .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
            .content(reason == null ? "{}" : "{\"reason\":\"" + reason + "\",\"note\":\"Please stop.\"}"));
    }

    /** #1142 (U-290 A, OM-4, AM-8): removed and blocked people can't join, ask or use invite links; unblocking lets them. */
    @Test
    void removedAndBlockedPeopleCantComeBackUntilUnblocked() throws Exception {
        block(bob, carol, null).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PERMISSION_DENIED"));
        block(founder, founder, null).andExpect(status().isForbidden());
        block(founder, carol, "Rule 9: No spam, scams or piracy").andExpect(status().isNoContent());
        assertThat(authorization.activeMemberIds(clubId)).doesNotContain(carol);

        mvc.perform(post("/api/clubs/{id}/join", clubId).with(user(carol, false)).with(xsrf(mvc)))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CLUB_BLOCKED"))
            .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.startsWith("You can't join ")));
        mvc.perform(get("/api/clubs/{id}/membership/me", clubId).with(user(carol, false)))
            .andExpect(jsonPath("$.blocked").value(true)).andExpect(jsonPath("$.member").value(false));
        mvc.perform(get("/api/clubs/{id}/blocked-members", clubId).with(user(founder, false)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[0].userId").value(carol.toString()))
            .andExpect(jsonPath("$[0].displayName").value("Carol Silva"))
            .andExpect(jsonPath("$[0].blockedBy.userId").value(founder.toString()))
            .andExpect(jsonPath("$[0].blockedBy.name").value("Ada Founder"))
            .andExpect(jsonPath("$[0].blockedBy.role").value("Owner"))
            .andExpect(jsonPath("$[0].reason").value("Rule 9: No spam, scams or piracy"))   // UXW-82
            .andExpect(jsonPath("$[0].canUnblock").value(true));
        mvc.perform(get("/api/clubs/{id}/blocked-members", clubId).with(user(bob, false))).andExpect(status().isForbidden());

        // #1142 review: nothing in the club is writable to her, even where anyone may write; a stranger still may.
        jdbc.update("update space.spaces set read_level = 'PUBLIC', write_level = 'PUBLIC' where club_id = ?", clubId);
        mvc.perform(get("/api/clubs/{id}/spaces", clubId).with(user(carol, false)))
            .andExpect(jsonPath("$[0].canWrite").value(false));
        mvc.perform(get("/api/clubs/{id}/spaces", clubId).with(user(person("Eve Stranger"), false)))
            .andExpect(jsonPath("$[0].canWrite").value(true));
        // Too long a reason or note is refused, never cut short.
        block(founder, bob, "x".repeat(301)).andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("REASON_TOO_LONG"));

        // She's told she was removed, with the reason, never that she's blocked, never by whom.
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> assertThat(jdbc.queryForList(
            "select body from notification.notifications where recipient_id = ? and type = 'CLUB_MEMBERSHIP_REMOVED'", String.class, carol))
            .singleElement().satisfies(body -> assertThat(body)
                .startsWith("Reason: Rule 9: No spam, scams or piracy\nPlease stop.\n")
                .contains("You can't join or ask to join ").contains(" again unless the club lets you back.")
                .doesNotContain("block").doesNotContain("Ada")
                .endsWith("Think this was a mistake? Tell us in Help & feedback.")));
        // #1070 (UXM-138): no link: the app opens the notice's own page, where a review is asked for
        assertThat(jdbc.queryForObject("select link from notification.notifications where recipient_id = ? and type = 'CLUB_MEMBERSHIP_REMOVED'",
            String.class, carol)).isNull();

        // Blocking someone who isn't a member works too; unblocking twice says so.
        UUID dan = person("Dan Outsider");
        block(founder, dan, null).andExpect(status().isNoContent());
        mvc.perform(delete("/api/clubs/{id}/members/{userId}/block", clubId, carol).with(user(founder, false)).with(xsrf(mvc)))
            .andExpect(status().isNoContent());
        mvc.perform(delete("/api/clubs/{id}/members/{userId}/block", clubId, carol).with(user(founder, false)).with(xsrf(mvc)))
            .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("NOT_BLOCKED"));
        // Unblocked, she may come back, but a block was a moderation removal (#1519, CF-2): she asks, she isn't let straight in
        mvc.perform(post("/api/clubs/{id}/join", clubId).with(user(carol, false)).with(xsrf(mvc))).andExpect(status().isAccepted());
    }

    private ResultActions send(org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder request, UUID as, String json)
        throws Exception {
        return mvc.perform(request.with(user(as, false)).with(xsrf(mvc)).contentType(org.springframework.http.MediaType.APPLICATION_JSON)
            .content(json));
    }

    private String role(String name, String permissions) throws Exception {
        return com.jayway.jsonpath.JsonPath.read(send(post("/api/clubs/{id}/roles", clubId), founder,
                "{\"name\":\"" + name + "\",\"color\":\"#10b981\",\"permissions\":[" + permissions + "]}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
    }

    private void give(UUID who, String roleId) throws Exception {
        send(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put("/api/clubs/{id}/members/{userId}/roles", clubId, who),
            founder, "{\"roleIds\":[\"" + roleId + "\"]}").andExpect(status().is2xxSuccessful());
    }

    /** #1079: a moderator can't remove or block themself (it would end as a removal); leaving is the way out. */
    @Test
    void nobodyRemovesThemself() throws Exception {
        give(bob, role("Helpers", "\"MEMBER_REMOVE\""));
        remove(bob, bob).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CANNOT_REMOVE_SELF"))
            .andExpect(jsonPath("$.detail").value("You can't remove yourself. To leave, use Leave club in the club's menu."));
        block(bob, bob, null).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CANNOT_REMOVE_SELF"));
        assertThat(authorization.activeMemberIds(clubId)).contains(bob);
        assertThat(jdbc.queryForObject("select count(*) from membership.club_blocks where club_id = ? and user_id = ?",
            Integer.class, clubId, bob)).isZero();
    }

    /** CB-1: a request waiting when someone is blocked ends with the block; approving it can't let them in. */
    @Test
    void aRequestWaitingAtBlockTimeNeverLetsThemIn() throws Exception {
        tx.executeWithoutResult(s -> clubRepository.findById(clubId).orElseThrow().changeJoinPolicy(JoinPolicy.APPROVAL, Instant.now()));
        UUID dan = person("Dan Asking");
        mvc.perform(post("/api/clubs/{id}/join", clubId).with(user(dan, false)).with(xsrf(mvc))).andExpect(status().isAccepted());
        UUID request = jdbc.queryForObject("select id from membership.join_requests where club_id = ? and user_id = ?", UUID.class, clubId, dan);
        block(founder, dan, null).andExpect(status().isNoContent());
        assertThat(jdbc.queryForObject("select status from membership.join_requests where id = ?", String.class, request)).isEqualTo("REJECTED");
        send(post("/api/clubs/{id}/join-requests/{r}/approve", clubId, request), founder, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CLUB_BLOCKED"));
        assertThat(authorization.activeMemberIds(clubId)).doesNotContain(dan);
        // Told once, the ordinary way: switching to open finds nothing left to decline.
        send(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/clubs/{id}", clubId), founder,
            "{\"joinPolicy\":\"OPEN\"}").andExpect(status().isOk());
        String declined = "select count(*) from notification.notifications where recipient_id = ? and type = 'JOIN_REQUEST_DECIDED'";
        await().during(Duration.ofSeconds(2)).atMost(Duration.ofSeconds(10))
            .until(() -> jdbc.queryForObject(declined, Long.class, dan), count -> count == 1);
        assertThat(jdbc.queryForObject("select title from notification.notifications where recipient_id = ? and type = 'JOIN_REQUEST_DECIDED'",
            String.class, dan)).startsWith("Your request to join ").endsWith(" was declined");
        assertThat(authorization.activeMemberIds(clubId)).doesNotContain(dan);

        // Even a request that somehow still waits: the queue says they're blocked, approving is refused, nobody gets in.
        jdbc.update("update membership.join_requests set status = 'PENDING', decided_at = null, decided_by = null where id = ?", request);
        mvc.perform(get("/api/clubs/{id}/join-requests", clubId).with(user(founder, false)))
            .andExpect(jsonPath("$[?(@.id == '" + request + "')].blocked").value(org.hamcrest.Matchers.contains(true)));
        send(post("/api/clubs/{id}/join-requests/{r}/approve", clubId, request), founder, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CLUB_BLOCKED"));
        assertThat(authorization.activeMemberIds(clubId)).doesNotContain(dan);
    }

    /** CB-3: lifting a block takes what the blocker holds now; owners always can, and once the blocker left, anyone who removes. */
    @Test
    void liftingABlockTakesTheBlockersRank() throws Exception {
        String mods = role("Mods", "\"MEMBER_REMOVE\",\"CONTENT_MODERATE\"");
        String helpers = role("Helpers", "\"MEMBER_REMOVE\"");
        give(bob, mods);
        give(carol, helpers);
        UUID dan = person("Dan Blocked");
        block(bob, dan, null).andExpect(status().isNoContent());

        mvc.perform(get("/api/clubs/{id}/blocked-members", clubId).with(user(carol, false)))
            .andExpect(jsonPath("$[0].blockedBy.name").value("Bob Martins")).andExpect(jsonPath("$[0].blockedBy.role").value("Mods"))
            .andExpect(jsonPath("$[0].canUnblock").value(false));
        mvc.perform(delete("/api/clubs/{id}/members/{userId}/block", clubId, dan).with(user(carol, false)).with(xsrf(mvc)))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("BLOCK_OUTRANKED"));
        block(carol, dan, "mine now").andExpect(status().isForbidden())                  // blocking again can't take it over
            .andExpect(jsonPath("$.code").value("BLOCK_OUTRANKED"));
        mvc.perform(get("/api/clubs/{id}/blocked-members", clubId).with(user(carol, false)))
            .andExpect(jsonPath("$[0].blockedBy.name").value("Bob Martins"));
        mvc.perform(get("/api/clubs/{id}/blocked-members", clubId).with(user(founder, false)))
            .andExpect(jsonPath("$[0].canUnblock").value(true));

        mvc.perform(delete("/api/clubs/{id}/members/me", clubId).with(user(bob, false)).with(xsrf(mvc))).andExpect(status().is2xxSuccessful());
        mvc.perform(get("/api/clubs/{id}/blocked-members", clubId).with(user(carol, false)))
            .andExpect(jsonPath("$[0].blockedBy").value(org.hamcrest.Matchers.nullValue()))
            .andExpect(jsonPath("$[0].canUnblock").value(true));
        mvc.perform(delete("/api/clubs/{id}/members/{userId}/block", clubId, dan).with(user(carol, false)).with(xsrf(mvc)))
            .andExpect(status().isNoContent());
    }

    /**
     * #1142: a block that lands between a revival's approval and its handover leaves the club with the owners it had,
     * and the handover is done, never retried. An admin's stale Find-an-owner pick is refused with what to do.
     */
    @Test
    void aBlockedPersonNeverTakesTheClubOver() throws Exception {
        UUID dan = person("Dan Blocked");
        block(founder, dan, null).andExpect(status().isNoContent());
        UUID request = UUID.randomUUID();
        tx.executeWithoutResult(s -> events.publishEvent(new pt.vclubroom.club.events.ClubRevived(clubId, "Club", 2, dan,
            UUID.randomUUID(), request, Instant.now())));
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject("""
            select count(*) from public.event_publication where completion_date is not null
            and event_type like '%ClubRevived' and serialized_event like ?""", Long.class, "%" + request + "%") > 0);
        assertThat(authorization.isOwner(clubId, founder)).isTrue();
        assertThat(authorization.activeMemberIds(clubId)).doesNotContain(dan);

        mvc.perform(post("/api/admin/clubs/{id}/owners", clubId).with(user(UUID.randomUUID(), true)).with(xsrf(mvc))   // #496: with a reason,
                .contentType(org.springframework.http.MediaType.APPLICATION_JSON)                                       // still refused for the block
                .content("{\"userId\":\"" + dan + "\",\"reason\":\"The club needs an owner\"}"))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CLUB_BLOCKED"))
            .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.endsWith(
                ". Unblock them in the club's Settings › Blocked first, or pick someone else.")));
    }

    /** #1185: a plain removal can carry a reason and note; with none, it says she can join again. */
    @Test
    void aRemovalTellsThePersonWhatItMeans() throws Exception {
        remove(founder, bob).andExpect(status().isNoContent());
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> assertThat(jdbc.queryForList(
            "select body from notification.notifications where recipient_id = ? and type = 'CLUB_MEMBERSHIP_REMOVED'", String.class, bob))
            .singleElement().isEqualTo("You can join again from the club's page."));
    }
}
