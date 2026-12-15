package pt.vclubroom.membership;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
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
import pt.vclubroom.membership.events.MemberRolesChanged;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.space.api.SpaceAccessPolicy;

/** Custom club roles (E13-S02): the catalogue, CRUD, assignment, effective permissions and anti-escalation (BR-14). */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
@RecordApplicationEvents
class RoleIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    ClubService clubs;

    @Autowired
    ClubRepository clubRepository;

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    SpaceAccessPolicy spaceAccess;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    ApplicationEvents events;

    @Autowired
    UserRepository users;

    private UUID founder;   // a real account, so the owner's own row shows in the member list
    private UUID ada;
    private UUID bob;
    private UUID clubId;
    private UUID generalSpace;

    private ResultActions send(MockHttpServletRequestBuilder request, UUID as, String json) throws Exception {
        return mvc.perform(request.with(user(as, false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private String createRole(UUID as, String name, String permissions) throws Exception {
        return JsonPath.read(send(post("/api/clubs/{id}/roles", clubId), as,
            "{\"name\":\"" + name + "\",\"color\":\"#10b981\",\"permissions\":[" + permissions + "]}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
    }

    private ResultActions assign(UUID as, UUID member, String... roleIds) throws Exception {
        String ids = String.join(",", java.util.Arrays.stream(roleIds).map(id -> "\"" + id + "\"").toList());
        return send(put("/api/clubs/{id}/members/{userId}/roles", clubId, member), as, "{\"roleIds\":[" + ids + "]}");
    }

    private ResultActions scheduleEvent(UUID as) throws Exception {
        Instant start = Instant.now().plus(Duration.ofDays(2)).truncatedTo(ChronoUnit.SECONDS);
        return send(post("/api/clubs/{id}/events", clubId), as, """
            {"spaceId":"%s","title":"Blitz night","startsAt":"%s","endsAt":"%s"}""".formatted(generalSpace, start, start.plus(Duration.ofHours(2))));
    }

    private String roleId(String name) throws Exception {
        List<String> ids = JsonPath.read(mvc.perform(get("/api/clubs/{id}/roles", clubId).with(user(founder, false)))
            .andReturn().getResponse().getContentAsString(), "$[?(@.name == '" + name + "')].id");
        return ids.getFirst();
    }

    private UUID person(String name) {
        String login = name.toLowerCase().replace(' ', '.') + "-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now())).id();
    }

    /** An OPEN club: its founder (owner) and two members, ada and bob. */
    @BeforeEach
    void aClubWithMembers() throws Exception {
        founder = person("Fay Founder");
        ada = person("Ada Lopes");
        bob = person("Bob Martins");
        clubId = clubs.requestCreation(new Actor(founder, false),
            new CreateClubCommand("Chess " + TestRequests.suffix(), null, null, "Games", List.of())).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), clubId);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(clubId, founder)
            && !spaceAccess.readableForumChannels(clubId, new Actor(founder, false)).isEmpty());
        generalSpace = UUID.fromString(JsonPath.read(mvc.perform(get("/api/clubs/{id}/spaces", clubId).with(user(founder, false)))
            .andReturn().getResponse().getContentAsString(), "$[0].id"));
        tx.executeWithoutResult(s -> clubRepository.findById(clubId).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        for (UUID who : List.of(ada, bob)) {
            send(post("/api/clubs/{id}/join", clubId), who, "{}").andExpect(status().isCreated());
        }
    }

    /** #1367: changing a role's permissions tells its holders; deleting it tells each one what they keep (R2C-7, R2C-16). */
    @Test
    void holdersAreToldWhenTheirRoleChangesOrGoes() throws Exception {
        String role = createRole(founder, "Helpers", "\"CONTENT_MODERATE\"");
        assign(founder, ada, role).andExpect(status().isOk());
        assign(founder, bob, role).andExpect(status().isOk());
        org.assertj.core.api.Assertions.assertThat(events.stream(pt.vclubroom.membership.events.MemberRolesChanged.class))
            .allSatisfy(e -> org.assertj.core.api.Assertions.assertThat(e.gained()).containsExactly("Helpers"));   // LM-4

        send(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/clubs/{id}/roles/{roleId}", clubId, role),
            founder, "{\"permissions\":[\"CONTENT_MODERATE\",\"EVENT_MANAGE\"]}").andExpect(status().isOk());
        org.assertj.core.api.Assertions.assertThat(events.stream(pt.vclubroom.membership.events.RolePermissionsChanged.class))
            .singleElement().satisfies(e -> org.assertj.core.api.Assertions.assertThat(e.holderIds()).containsExactlyInAnyOrder(ada, bob));

        long before = events.stream(pt.vclubroom.membership.events.MemberRolesChanged.class).count();
        send(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete("/api/clubs/{id}/roles/{roleId}", clubId, role),
            founder, "").andExpect(status().is2xxSuccessful());
        var told = events.stream(pt.vclubroom.membership.events.MemberRolesChanged.class).skip(before).toList();
        org.assertj.core.api.Assertions.assertThat(told).extracting(pt.vclubroom.membership.events.MemberRolesChanged::userId)
            .containsExactlyInAnyOrder(ada, bob);
        org.assertj.core.api.Assertions.assertThat(told).allSatisfy(e ->
            org.assertj.core.api.Assertions.assertThat(e.roleIds()).doesNotContain(UUID.fromString(role)));
        org.assertj.core.api.Assertions.assertThat(told).allSatisfy(e ->
            org.assertj.core.api.Assertions.assertThat(e.lost()).containsExactly("Helpers"));
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> mvc.perform(get("/api/notifications").with(user(ada, false)))
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                "$.items[?(@.type == 'CLUB_ROLES_CHANGED')].title", org.hamcrest.Matchers.hasItems(
                    org.hamcrest.Matchers.startsWith("You now have the Helpers role in Chess "),
                    org.hamcrest.Matchers.startsWith("You no longer have the Helpers role in Chess "))))
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                "$.items[?(@.type == 'CLUB_ROLES_CHANGED')].body",
                org.hamcrest.Matchers.everyItem(org.hamcrest.Matchers.allOf(org.hamcrest.Matchers.endsWith(" changed your roles."),
                    org.hamcrest.Matchers.not(org.hamcrest.Matchers.startsWith("Someone")))))));   // #1070 (LM-4): the people rule
    }

    @Test
    void anOwnerCreatesARoleAndItsHoldersCanDoWhatItAllows() throws Exception {
        mvc.perform(get("/api/permissions").with(user(ada, false)))
            .andExpect(jsonPath("$", hasSize(pt.vclubroom.membership.api.ClubPermission.values().length)))
            .andExpect(jsonPath("$[?(@.code == 'EVENT_MANAGE')].label", contains("Manage events")));

        String eventLead = createRole(founder, "Event lead", "\"EVENT_MANAGE\"");
        send(post("/api/clubs/{id}/roles", clubId), founder, "{\"name\":\"event LEAD\",\"permissions\":[]}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ROLE_NAME_TAKEN"));
        mvc.perform(get("/api/clubs/{id}/roles", clubId).with(user(ada, false)))
            .andExpect(jsonPath("$[*].name", contains("Owner", "Event lead", "Member")))
            .andExpect(jsonPath("$[1].permissions", contains("EVENT_MANAGE")))
            .andExpect(jsonPath("$[2].memberCount").value(3));

        scheduleEvent(ada).andExpect(status().isForbidden());
        assign(founder, ada, eventLead).andExpect(status().isOk());
        assertThat(events.stream(MemberRolesChanged.class).filter(e -> e.userId().equals(ada))).hasSize(1);
        scheduleEvent(ada).andExpect(status().isCreated());                                   // effective at once
        mvc.perform(get("/api/clubs/{id}/members", clubId).param("roleId", eventLead).with(user(bob, false)))
            .andExpect(jsonPath("$.items[*].userId", contains(ada.toString())));

        send(delete("/api/clubs/{id}/roles/{roleId}", clubId, eventLead), founder, "").andExpect(status().isNoContent());
        scheduleEvent(ada).andExpect(status().isForbidden());
        mvc.perform(get("/api/clubs/{id}/members", clubId).param("query", "Ada Lopes").with(user(bob, false)))
            .andExpect(jsonPath("$.items[0].roles[*].name", contains("Member")));
    }

    @Test
    void theMemberRoleCanBeWidenedButSystemRolesStayAndOwnerIsUntouchable() throws Exception {
        String member = roleId("Member");
        String owner = roleId("Owner");
        send(patch("/api/clubs/{id}/roles/{roleId}", clubId, member), founder, "{\"permissions\":[\"EVENT_MANAGE\"]}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.permissions", contains("EVENT_MANAGE")));
        scheduleEvent(bob).andExpect(status().isCreated());                                   // every member now

        send(patch("/api/clubs/{id}/roles/{roleId}", clubId, member), founder, "{\"name\":\"Fans\"}")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("SYSTEM_ROLE_IMMUTABLE"));
        send(patch("/api/clubs/{id}/roles/{roleId}", clubId, owner), founder, "{\"permissions\":[]}")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("SYSTEM_ROLE_IMMUTABLE"));
        send(delete("/api/clubs/{id}/roles/{roleId}", clubId, member), founder, "")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("SYSTEM_ROLE_IMMUTABLE"));
        assign(founder, bob, owner)
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("ROLE_NOT_ASSIGNABLE"));
    }

    @Test
    void nobodyGrantsWhatTheyDoNotHold() throws Exception {
        String roleManager = createRole(founder, "Role manager", "\"ROLE_MANAGE\"");
        String eventLead = createRole(founder, "Event lead", "\"EVENT_MANAGE\"");
        send(post("/api/clubs/{id}/roles", clubId), ada, "{\"name\":\"Mine\",\"permissions\":[]}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PERMISSION_DENIED"));

        assign(founder, ada, roleManager).andExpect(status().isOk());                          // ada manages roles now
        send(post("/api/clubs/{id}/roles", clubId), ada, "{\"name\":\"Events too\",\"permissions\":[\"EVENT_MANAGE\"]}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PERMISSION_ESCALATION"));
        createRole(ada, "Helpers", "");                                                        // below her own
        send(post("/api/clubs/{id}/roles", clubId), ada, "{\"name\":\"Twin\",\"permissions\":[\"ROLE_MANAGE\"]}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ROLE_WOULD_EQUAL_YOU"));    // U-299 A: not level
        assign(ada, bob, eventLead)
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PERMISSION_ESCALATION"));
        send(patch("/api/clubs/{id}/roles/{roleId}", clubId, eventLead), ada, "{\"name\":\"Events\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PERMISSION_ESCALATION"));
        send(delete("/api/clubs/{id}/roles/{roleId}", clubId, eventLead), ada, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PERMISSION_ESCALATION"));

        assign(founder, bob, eventLead).andExpect(status().isOk());
        assign(ada, bob)                                                                       // bob can do more than ada
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MEMBER_ABOVE_YOU"));
        scheduleEvent(bob).andExpect(status().isCreated());
    }

    @Test
    void nobodyActsOnAMemberWhoCanDoMoreThanThem() throws Exception {
        String moderator = createRole(founder, "Moderator", "\"ROLE_MANAGE\",\"MEMBER_REMOVE\"");
        String eventLead = createRole(founder, "Event lead", "\"EVENT_MANAGE\"");
        assign(founder, ada, moderator).andExpect(status().isOk());
        assign(founder, bob, eventLead).andExpect(status().isOk());

        assign(ada, bob).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MEMBER_ABOVE_YOU"));
        send(delete("/api/clubs/{id}/members/{userId}", clubId, bob), ada, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MEMBER_ABOVE_YOU"));
        assign(ada, founder).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MEMBER_ABOVE_YOU"));
        assign(ada, ada, moderator).andExpect(status().isOk());                               // herself: never above her

        assign(founder, ada, moderator, eventLead).andExpect(status().isOk());                // now ada holds all of bob's
        assign(ada, bob).andExpect(status().isOk());
        send(delete("/api/clubs/{id}/members/{userId}", clubId, bob), ada, "").andExpect(status().isNoContent());
    }

    /**
     * U-299 A: equals don't act on each other. Two Moderators can't remove or re-role one another, a role manager can't
     * change a role level with their own, nor make one; and the lists say so per row (canChangeRoles, canRemove,
     * a role's canAct); the owner still can.
     */
    /** #525 (U-299 A): a role edit can't make a holder your equal through their other roles. */
    @Test
    void aRoleEditMakesNobodyYourEqualThroughTheirOtherRoles() throws Exception {
        String lead = createRole(founder, "Lead", "\"ROLE_MANAGE\",\"MEMBER_REMOVE\",\"CONTENT_MODERATE\"");
        String x = createRole(founder, "Door", "\"MEMBER_REMOVE\"");
        String y = createRole(founder, "Mods", "\"CONTENT_MODERATE\"");
        assign(founder, ada, lead).andExpect(status().isOk());
        assign(founder, bob, x, y).andExpect(status().isOk());
        String bobs = users.findById(bob).orElseThrow().displayName();

        send(patch("/api/clubs/{id}/roles/{roleId}", clubId, x), ada, "{\"permissions\":[\"MEMBER_REMOVE\",\"ROLE_MANAGE\"]}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MEMBER_WOULD_EQUAL_YOU"))
            .andExpect(jsonPath("$.detail").value("That would give " + bobs + " every power you have, so only an owner can do that."));
        send(patch("/api/clubs/{id}/roles/{roleId}", clubId, x), founder, "{\"permissions\":[\"MEMBER_REMOVE\",\"ROLE_MANAGE\"]}")
            .andExpect(status().isOk());                                                     // an owner may
    }

    /** #525: removing yourself would end as a removal; Leave club is the way out. */
    @Test
    void nobodyRemovesThemself() throws Exception {
        String door = createRole(founder, "Door", "\"MEMBER_REMOVE\"");
        assign(founder, ada, door).andExpect(status().isOk());
        send(delete("/api/clubs/{id}/members/{userId}", clubId, ada), ada, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CANNOT_REMOVE_SELF"))
            .andExpect(jsonPath("$.detail").value("You can't remove yourself. To leave, use Leave club in the club's menu."));
    }

    @Test
    void equalsDontActOnEachOther() throws Exception {
        String moderator = createRole(founder, "Moderator", "\"ROLE_MANAGE\",\"MEMBER_REMOVE\"");
        String helpers = createRole(founder, "Helpers", "\"MEMBER_REMOVE\"");
        assign(founder, ada, moderator).andExpect(status().isOk());
        assign(founder, bob, moderator).andExpect(status().isOk());
        String bobs = users.findById(bob).orElseThrow().displayName();

        send(delete("/api/clubs/{id}/members/{userId}", clubId, bob), ada, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MEMBER_ABOVE_YOU"))
            .andExpect(jsonPath("$.detail").value(bobs + " has the same powers as you, so only an owner can change their roles or remove them."));
        assign(ada, bob).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MEMBER_ABOVE_YOU"));
        send(patch("/api/clubs/{id}/roles/{roleId}", clubId, moderator), ada, "{\"name\":\"Mods\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ROLE_NOT_BELOW_YOU"))
            .andExpect(jsonPath("$.detail").value("Moderator has every power you have, so only an owner can change it."));
        send(delete("/api/clubs/{id}/roles/{roleId}", clubId, moderator), ada, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ROLE_NOT_BELOW_YOU"));
        send(patch("/api/clubs/{id}/roles/{roleId}", clubId, helpers), ada, "{\"name\":\"Helpers team\"}").andExpect(status().isOk());

        mvc.perform(get("/api/clubs/{id}/members", clubId).with(user(ada, false)))
            .andExpect(jsonPath("$.items[?(@.userId == '" + bob + "')].canChangeRoles", contains(false)))
            .andExpect(jsonPath("$.items[?(@.userId == '" + bob + "')].canRemove", contains(false)))
            .andExpect(jsonPath("$.items[?(@.userId == '" + ada + "')].canChangeRoles", contains(true)))   // her own roles
            .andExpect(jsonPath("$.items[?(@.userId == '" + ada + "')].canRemove", contains(false)))       // never herself
            .andExpect(jsonPath("$.items[?(@.userId == '" + founder + "')].canRemove", contains(false)));
        mvc.perform(get("/api/clubs/{id}/roles", clubId).with(user(ada, false)))
            .andExpect(jsonPath("$[?(@.id == '" + moderator + "')].canAct", contains(false)))
            .andExpect(jsonPath("$[?(@.id == '" + helpers + "')].canAct", contains(true)));
        mvc.perform(get("/api/clubs/{id}/members", clubId).with(user(founder, false)))
            .andExpect(jsonPath("$.items[?(@.userId == '" + bob + "')].canRemove", contains(true)))
            .andExpect(jsonPath("$.items[?(@.userId == '" + founder + "')].canChangeRoles", contains(true)));   // owner on own row
        // ...nor make a role level with her own, nor make someone level with her
        send(post("/api/clubs/{id}/roles", clubId), ada, "{\"name\":\"Twin\",\"permissions\":[\"ROLE_MANAGE\",\"MEMBER_REMOVE\"]}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ROLE_WOULD_EQUAL_YOU"))
            .andExpect(jsonPath("$.detail").value("Twin would have every power you have, so only an owner can do that."));
        send(patch("/api/clubs/{id}/roles/{roleId}", clubId, helpers), ada, "{\"permissions\":[\"ROLE_MANAGE\",\"MEMBER_REMOVE\"]}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ROLE_WOULD_EQUAL_YOU"));
        UUID cy = person("Cy Newcomer");
        send(post("/api/clubs/{id}/join", clubId), cy, "{}").andExpect(status().isCreated());
        assign(ada, cy, moderator).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MEMBER_WOULD_EQUAL_YOU"))
            .andExpect(jsonPath("$.detail").value("That would give Cy Newcomer every power you have, so only an owner can do that."));
        send(delete("/api/clubs/{id}/members/{userId}", clubId, bob), founder, "").andExpect(status().isNoContent());
    }
}
