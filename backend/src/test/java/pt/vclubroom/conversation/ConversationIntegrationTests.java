package pt.vclubroom.conversation;

import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.hasSize;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import tools.jackson.databind.JsonNode;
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
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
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
import pt.vclubroom.realtime.api.RealtimePublisher;
import pt.vclubroom.shared.security.Actor;

/** Direct messages (E27-S01): who may message whom, privacy, edits and deletes, read positions, blocks, live pushes. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ConversationIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

    @Autowired
    UserRepository users;

    @Autowired
    ObjectMapper json;

    @Autowired
    ClubService clubs;

    @Autowired
    ClubRepository clubRepository;

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    TransactionTemplate tx;

    @MockitoSpyBean
    RealtimePublisher realtime;

    private User person(String name) {
        String login = "dm-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private ResultActions as(User who, MockHttpServletRequestBuilder request) throws Exception {
        return mvc.perform(request.with(user(who.id(), false)).with(xsrf(mvc)));
    }

    private ResultActions as(User who, MockHttpServletRequestBuilder request, String body) throws Exception {
        return as(who, request.contentType(MediaType.APPLICATION_JSON).content(body));
    }

    /** Friends straight away, for groups too big for the friend-request limits. */
    private void friends(User a, User b) {
        jdbc.update("insert into social.friendships (user_a, user_b, since) values (least(?::uuid, ?::uuid), greatest(?::uuid, ?::uuid), now())",
            a.id(), b.id(), a.id(), b.id());
    }

    private void befriend(User a, User b) throws Exception {
        as(a, post("/api/me/friend-requests"), "{\"userId\":\"" + b.id() + "\"}").andExpect(status().isOk());
        as(b, post("/api/me/friend-requests"), "{\"userId\":\"" + a.id() + "\"}").andExpect(jsonPath("$.status").value("FRIENDS"));
    }

    private ResultActions start(User from, User to) throws Exception {
        return as(from, post("/api/conversations"), "{\"userIds\":[\"" + to.id() + "\"]}");
    }

    private String conversation(User from, User to) throws Exception {
        return json.readTree(start(from, to).andExpect(status().isOk()).andReturn().getResponse().getContentAsString()).get("id").asText();
    }

    private long say(User who, String conversationId, String text) throws Exception {
        JsonNode m = json.readTree(as(who, post("/api/conversations/{id}/messages", conversationId), "{\"body\":\"" + text + "\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString());
        return m.get("id").asLong();
    }

    private UUID sharedClub(User founder, User... members) throws Exception {
        UUID id = clubs.requestCreation(new Actor(founder.id(), false),
            new CreateClubCommand("DM club " + TestRequests.suffix(), null, null, "Games", List.of())).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), id);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(id, founder.id()));
        tx.executeWithoutResult(s -> clubRepository.findById(id).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        for (User m : members) {
            as(m, post("/api/clubs/{id}/join", id), "{}").andExpect(status().isCreated());
        }
        return id;
    }

    @Test
    void friendsTalkPrivatelyAndLive() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        User eve = person("Eve");
        befriend(ada, bob);
        String id = conversation(ada, bob);
        start(bob, ada).andExpect(jsonPath("$.id").value(id));                                     // one per pair

        long first = say(ada, id, "hi Bob");
        say(bob, id, "hi Ada");
        // Bob: Ada's message, and his own echoed to his other tabs. Eve, and any shared topic: nothing.
        verify(realtime, times(2)).toUser(eq(bob.id()), eq("/queue/conversations"), eq("message.created"), any());
        verify(realtime, never()).toUser(eq(eve.id()), any(), any(), any());
        verify(realtime, never()).toTopic(eq("/topic/conversations/" + id), any(), any());

        as(bob, get("/api/conversations/{id}/messages", id)).andExpect(jsonPath("$", hasSize(2)))
            .andExpect(jsonPath("$[0].body").value("hi Bob")).andExpect(jsonPath("$[0].author.login").value(ada.login()));
        as(eve, get("/api/conversations/{id}/messages", id)).andExpect(status().isNotFound());       // private
        as(eve, post("/api/conversations/{id}/messages", id), "{\"body\":\"me too\"}").andExpect(status().isNotFound());
        as(ada, get("/api/conversations")).andExpect(jsonPath("$[0].id").value(id))
            .andExpect(jsonPath("$[0].people[0].login").value(bob.login()))
            .andExpect(jsonPath("$[0].lastMessage.body").value("hi Ada"))
            .andExpect(jsonPath("$[0].unread").value(1)).andExpect(jsonPath("$[0].canWrite").value(true));

        as(ada, put("/api/conversations/{id}/read", id), "{\"lastSeenMessageId\":" + (first + 1000) + "}").andExpect(status().isNoContent());
        as(ada, get("/api/conversations/{id}", id)).andExpect(jsonPath("$.unread").value(0));
        as(ada, put("/api/conversations/{id}/read", id), "{\"lastSeenMessageId\":" + first + "}");       // never moves back
        as(ada, get("/api/conversations/{id}", id)).andExpect(jsonPath("$.unread").value(0));
    }

    @Test
    void strangersAreRefusedUnlessTheyShareAClubWithSomeoneWhoAcceptsThat() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        User cy = person("Cy");
        start(ada, bob).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MESSAGE_NOT_ALLOWED"));
        as(ada, get("/api/users/{id}/can-message", bob.id())).andExpect(jsonPath("$.allowed").value(false))
            .andExpect(jsonPath("$.reason").value("FRIENDS_ONLY"));                         // #1351 (PV-5)
        User dan = person("Dan Open");
        as(dan, put("/api/me/messaging"), "{\"fromClubMembers\":true}").andExpect(status().isOk());
        as(ada, get("/api/users/{id}/can-message", dan.id())).andExpect(jsonPath("$.allowed").value(false))
            .andExpect(jsonPath("$.reason").value("NO_SHARED_CLUB"));                       // club members, but none shared

        sharedClub(cy, ada, bob);
        start(ada, bob).andExpect(status().isForbidden());                                          // bob hasn't opted in
        as(bob, get("/api/me/messaging")).andExpect(jsonPath("$.fromClubMembers").value(false));
        as(bob, put("/api/me/messaging"), "{\"fromClubMembers\":true}").andExpect(jsonPath("$.fromClubMembers").value(true));
        as(ada, get("/api/users/{id}/can-message", bob.id())).andExpect(jsonPath("$.allowed").value(true))
            .andExpect(jsonPath("$.reason").doesNotExist());
        as(bob, put("/api/me/blocks/{id}", ada.id())).andExpect(status().isNoContent());   // across a block: no reason shows
        as(ada, get("/api/users/{id}/can-message", bob.id())).andExpect(jsonPath("$.allowed").value(false))
            .andExpect(jsonPath("$.reason").doesNotExist());
        as(bob, delete("/api/me/blocks/{id}", ada.id())).andExpect(status().isNoContent());
        String id = conversation(ada, bob);
        say(ada, id, "hello from the club");

        as(bob, put("/api/me/messaging"), "{\"fromClubMembers\":false}");
        as(ada, post("/api/conversations/{id}/messages", id), "{\"body\":\"again\"}").andExpect(status().isForbidden());
        as(ada, get("/api/conversations/{id}", id)).andExpect(jsonPath("$.canWrite").value(false));
        as(ada, get("/api/conversations/{id}/messages", id)).andExpect(jsonPath("$", hasSize(1)));     // still readable
    }

    @Test
    void aBlockEitherWayRefusesTheSameWayAndMakesTheConversationReadOnly() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        befriend(ada, bob);
        String id = conversation(ada, bob);
        long mine = say(ada, id, "before");

        as(bob, put("/api/me/blocks/{id}", ada.id())).andExpect(status().isNoContent());
        as(ada, post("/api/conversations/{id}/messages", id), "{\"body\":\"after\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MESSAGE_NOT_ALLOWED"));  // same as a stranger
        as(bob, post("/api/conversations/{id}/messages", id), "{\"body\":\"after\"}").andExpect(status().isForbidden());
        as(bob, get("/api/conversations/{id}", id)).andExpect(jsonPath("$.canWrite").value(false));
        as(ada, delete("/api/conversation-messages/{id}", mine)).andExpect(status().isNoContent());   // my own, still
    }

    @Test
    void authorsEditAndDeleteTheirOwnMessagesOnly() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        befriend(ada, bob);
        String id = conversation(ada, bob);
        long m = say(ada, id, "helo");

        as(bob, patch("/api/conversation-messages/{id}", m), "{\"body\":\"hacked\"}").andExpect(status().isForbidden());
        as(ada, patch("/api/conversation-messages/{id}", m), "{\"body\":\"hello\"}")
            .andExpect(jsonPath("$.body").value("hello")).andExpect(jsonPath("$.editedAt").isNotEmpty());
        verify(realtime).toUser(eq(bob.id()), eq("/queue/conversations"), eq("message.updated"), any());
        as(ada, patch("/api/conversation-messages/{id}", m), "{\"body\":\"  \"}").andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("MESSAGE_BODY_INVALID"));

        as(bob, delete("/api/conversation-messages/{id}", m)).andExpect(status().isForbidden());
        as(ada, delete("/api/conversation-messages/{id}", m)).andExpect(status().isNoContent());
        as(bob, get("/api/conversations/{id}/messages", id)).andExpect(jsonPath("$[0].deleted").value(true))
            .andExpect(jsonPath("$[0].body").doesNotExist());
        verify(realtime).toUser(eq(bob.id()), eq("/queue/conversations"), eq("message.deleted"), any());
    }

    @Test
    void historyPagesBackFiftyAtATime() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        befriend(ada, bob);
        String id = conversation(ada, bob);
        long firstId = 0;
        for (int i = 0; i < 55; i++) {
            long m = say(ada, id, "m" + i);
            if (i == 0) {
                firstId = m;
            }
        }
        JsonNode latest = json.readTree(as(bob, get("/api/conversations/{id}/messages", id)).andExpect(jsonPath("$", hasSize(50)))
            .andExpect(jsonPath("$[49].body").value("m54")).andReturn().getResponse().getContentAsString());
        as(bob, get("/api/conversations/{id}/messages", id).param("before", latest.get(0).get("id").asText()))
            .andExpect(jsonPath("$", hasSize(5))).andExpect(jsonPath("$[0].id").value(firstId));
    }

    @Test
    void startingNeedsExactlyOneOtherPerson() throws Exception {
        User ada = person("Ada");
        as(ada, post("/api/conversations"), "{\"userIds\":[]}").andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("CONVERSATION_PEOPLE_INVALID"));
        as(ada, post("/api/conversations"), "{\"userIds\":[\"" + ada.id() + "\"]}").andExpect(status().isBadRequest());
        start(ada, person("Ghost")).andExpect(status().isForbidden());
        as(ada, post("/api/conversations"), "{\"userIds\":[\"" + UUID.randomUUID() + "\"]}").andExpect(status().isForbidden());
    }

    private String group(User from, String title, User... people) throws Exception {
        StringBuilder ids = new StringBuilder();
        for (User u : people) {
            ids.append(ids.isEmpty() ? "" : ",").append('"').append(u.id()).append('"');
        }
        return json.readTree(as(from, post("/api/conversations"), "{\"userIds\":[" + ids + "],\"title\":\"" + title + "\"}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.kind").value("GROUP")).andReturn().getResponse().getContentAsString())
            .get("id").asText();
    }

    @Test
    void aGroupOfFriendsTalksAndChangesWithSystemLines() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        User cy = person("Cy");
        User dan = person("Dan");
        User eve = person("Eve");
        befriend(ada, bob);
        befriend(ada, cy);
        befriend(ada, dan);
        String id = group(ada, "Trip", bob, cy);
        as(bob, get("/api/conversations/{id}", id)).andExpect(jsonPath("$.title").value("Trip"))
            .andExpect(jsonPath("$.people", hasSize(2))).andExpect(jsonPath("$.createdBy").value(ada.id().toString()))
            .andExpect(jsonPath("$.canWrite").value(true));
        say(bob, id, "bob and cy aren't friends, and can still talk here");
        as(eve, get("/api/conversations/{id}/messages", id)).andExpect(status().isNotFound());

        as(bob, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + dan.id() + "\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MESSAGE_NOT_ALLOWED"));   // dan isn't bob's friend
        as(ada, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + dan.id() + "\"}")
            .andExpect(jsonPath("$.people", hasSize(3)));
        as(dan, get("/api/conversations/{id}/messages", id))
            .andExpect(jsonPath("$", hasSize(1))).andExpect(jsonPath("$[0].body").value("Ada added Dan. Dan can see messages from now on."));   // from joining on

        as(bob, delete("/api/conversations/{id}/participants/{u}", id, cy.id())).andExpect(status().isForbidden())
            .andExpect(jsonPath("$.code").value("NOT_GROUP_CREATOR"));
        as(bob, delete("/api/conversations/{id}/participants/{u}", id, bob.id())).andExpect(status().isNoContent());   // leaves
        as(bob, get("/api/conversations/{id}", id)).andExpect(status().isNotFound());
        // Bob heard of Dan joining and of his own leaving (his other tabs drop the conversation).
        verify(realtime, times(2)).toUser(eq(bob.id()), eq("/queue/conversations"), eq("conversation.updated"), any());
        as(ada, delete("/api/conversations/{id}/participants/{u}", id, cy.id())).andExpect(status().isNoContent());
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).untilAsserted(() ->     // #1203: told, not by whom
            as(cy, get("/api/notifications")).andExpect(jsonPath("$.items[?(@.type == 'GROUP_REMOVED')].title")
                .value(org.hamcrest.Matchers.contains(org.hamcrest.Matchers.startsWith("You were removed from")))));
        as(bob, get("/api/notifications")).andExpect(jsonPath("$.items[?(@.type == 'GROUP_REMOVED')]", hasSize(0)));   // he left
        as(ada, patch("/api/conversations/{id}", id), "{\"title\":\"Weekend trip\"}").andExpect(jsonPath("$.title").value("Weekend trip"));

        JsonNode lines = json.readTree(as(ada, get("/api/conversations/{id}/messages", id)).andReturn().getResponse().getContentAsString());
        java.util.List<String> system = new java.util.ArrayList<>();
        lines.forEach(m -> { if (m.get("system").asBoolean()) system.add(m.get("body").asText()); });
        org.assertj.core.api.Assertions.assertThat(system)
            .containsExactly("Ada added Dan. Dan can see messages from now on.", "Bob left", "Ada removed Cy", "Ada named the conversation \u201cWeekend trip\u201d");
        long line = lines.get(lines.size() - 1).get("id").asLong();
        as(ada, patch("/api/conversation-messages/{id}", line), "{\"body\":\"edited\"}").andExpect(status().isForbidden());
        as(dan, get("/api/conversations/{id}", id)).andExpect(jsonPath("$.unread").value(0));     // system lines aren't unread
    }

    /** Someone added later reads from joining on: reacting to or quoting an earlier message doesn't show it either. */
    @Test
    void someoneAddedLaterCantReadEarlierMessagesByReactingOrReplying() throws Exception {
        User ada = person("Ada Early");
        User bob = person("Bob Early");
        User cy = person("Cy Early");
        User dan = person("Dan Late");
        befriend(ada, bob);
        befriend(ada, cy);
        befriend(ada, dan);
        String id = group(ada, "Surprise", bob, cy);
        long secret = say(ada, id, "Dan's birthday gift: a bike");
        as(ada, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + dan.id() + "\"}").andExpect(status().isOk());

        as(dan, put("/api/conversation-messages/{m}/reactions/{e}", secret, "👀"))
            .andExpect(status().isNotFound());
        as(dan, post("/api/conversations/{id}/messages", id), "{\"body\":\"?\",\"replyToId\":" + secret + "}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REPLY_NOT_FOUND"));
        // Nor do changes to it reach him live
        as(ada, patch("/api/conversation-messages/{id}", secret), "{\"body\":\"Dan's birthday gift: a red bike\"}").andExpect(status().isOk());
        as(bob, put("/api/conversation-messages/{m}/reactions/{e}", secret, "🚲")).andExpect(status().isOk());
        verify(realtime, org.mockito.Mockito.never()).toUser(eq(dan.id()), eq("/queue/conversations"), eq("message.updated"), any());

        // #1405: nor through someone else's reply: its preview of the earlier message shows neither who nor what.
        String reply = "{\"body\":\"Shh, he's here\",\"replyToId\":" + secret + "}";
        as(ada, post("/api/conversations/{id}/messages", id), reply).andExpect(status().isCreated());
        as(dan, get("/api/conversations/{id}/messages", id))
            .andExpect(jsonPath("$[?(@.body == \"Shh, he's here\")].replyTo.beforeYouJoined").value(org.hamcrest.Matchers.contains(true)))
            .andExpect(jsonPath("$[?(@.body == \"Shh, he's here\")].replyTo.body").value(org.hamcrest.Matchers.contains((Object) null)))
            .andExpect(jsonPath("$[?(@.body == \"Shh, he's here\")].replyTo.author").value(org.hamcrest.Matchers.contains((Object) null)));
        as(bob, get("/api/conversations/{id}/messages", id))
            .andExpect(jsonPath("$[?(@.body == \"Shh, he's here\")].replyTo.body")
                .value(org.hamcrest.Matchers.contains("Dan's birthday gift: a red bike")))
            .andExpect(jsonPath("$[?(@.body == \"Shh, he's here\")].replyTo.beforeYouJoined").value(org.hamcrest.Matchers.contains(false)));
        verify(realtime).toUser(eq(dan.id()), eq("/queue/conversations"), eq("message.created"),
            org.mockito.ArgumentMatchers.<Object>argThat(v -> v instanceof pt.vclubroom.conversation.application.DirectMessageView m
                && m.replyTo() != null && m.replyTo().beforeYouJoined() && m.replyTo().body() == null && m.replyTo().author() == null));
        // Deleted since: still nothing of it, not even that it went.
        as(ada, delete("/api/conversation-messages/{id}", secret)).andExpect(status().is2xxSuccessful());
        as(dan, get("/api/conversations/{id}/messages", id))
            .andExpect(jsonPath("$[?(@.body == \"Shh, he's here\")].replyTo.deleted").value(org.hamcrest.Matchers.contains(false)));
    }

    /** #1203: a block between anyone in a group and someone added refuses them, either way, without saying who blocked. */
    @Test
    void nobodyJoinsAGroupWithSomeoneTheyHaveABlockWith() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        User cy = person("Cy");
        User marta = person("Marta");
        befriend(ada, bob);
        befriend(ada, cy);
        befriend(ada, marta);
        as(cy, put("/api/me/blocks/{id}", marta.id())).andExpect(status().isNoContent());

        as(ada, post("/api/conversations"), "{\"userIds\":[\"" + cy.id() + "\",\"" + marta.id() + "\"]}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("GROUP_ADD_NOT_ALLOWED"))
            .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.endsWith(" can't be added to this group.")));
        String id = group(ada, "Trip", bob, cy);
        as(ada, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + marta.id() + "\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.detail").value("Marta can't be added to this group."));
        as(cy, get("/api/conversations/{id}", id)).andExpect(jsonPath("$.hasBlockedParticipant").value(false));

        as(marta, put("/api/me/blocks/{id}", bob.id())).andExpect(status().isNoContent());   // the other way round, too
        as(cy, delete("/api/me/blocks/{id}", marta.id())).andExpect(status().isNoContent());
        as(ada, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + marta.id() + "\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.detail").value("Marta can't be added to this group."));

        as(bob, put("/api/me/blocks/{id}", cy.id())).andExpect(status().isNoContent());     // already together: a banner for Bob
        as(bob, get("/api/conversations/{id}", id)).andExpect(jsonPath("$.hasBlockedParticipant").value(true));
        as(cy, get("/api/conversations/{id}", id)).andExpect(jsonPath("$.hasBlockedParticipant").value(false));

        say(ada, id, "before");
        long hidden = say(cy, id, "from someone Bob blocked");
        as(bob, get("/api/conversations/{id}", id)).andExpect(jsonPath("$.unread").value(1))      // Ada's line, not Cy's
            .andExpect(jsonPath("$.lastMessage.body").value("before"));
        as(bob, get("/api/conversations/{id}/messages", id))
            .andExpect(jsonPath("$[?(@.id == " + hidden + ")].fromBlocked").value(org.hamcrest.Matchers.contains(true)))
            .andExpect(jsonPath("$[?(@.body == 'before')].fromBlocked").value(org.hamcrest.Matchers.contains(false)));
        as(ada, get("/api/conversations/{id}/messages", id))
            .andExpect(jsonPath("$[?(@.id == " + hidden + ")].fromBlocked").value(org.hamcrest.Matchers.contains(false)));
        as(bob, get("/api/conversations/{id}", id))                   // #1212: the picker leaves Cy out for Bob
            .andExpect(jsonPath("$.mentionable", org.hamcrest.Matchers.contains(ada.id().toString())));
        jdbc.update("update conversation.participants set last_read_at = now() - interval '1 hour' where conversation_id = ?::uuid", id);
        say(bob, id, "<@" + cy.id() + "> and <@" + ada.id() + ">");     // Bob blocked Cy: a mention of Cy tells nobody
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).untilAsserted(() ->
            as(ada, get("/api/notifications")).andExpect(jsonPath("$.items[?(@.type == 'DIRECT_MESSAGE_MENTION')]", hasSize(1))));
        as(cy, get("/api/notifications")).andExpect(jsonPath("$.items[?(@.type == 'DIRECT_MESSAGE_MENTION')]", hasSize(0)));
    }

    /** #1203 (PF-2): someone who left comes back only if they say yes; two No thanks in 30 days stop the invitations. */
    @Test
    void someoneWhoLeftIsInvitedBackAndChooses() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        User cy = person("Cy");
        befriend(ada, bob);
        befriend(ada, cy);
        String id = group(ada, "Trip", bob, cy);
        as(bob, delete("/api/conversations/{id}/participants/{u}", id, bob.id())).andExpect(status().isNoContent());

        as(ada, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + bob.id() + "\"}")
            .andExpect(jsonPath("$.people", hasSize(1))).andExpect(jsonPath("$.invited[0].id").value(bob.id().toString()));
        as(bob, get("/api/conversations/{id}", id)).andExpect(status().isNotFound());        // not back until he says so
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).untilAsserted(() ->
            as(bob, get("/api/notifications")).andExpect(jsonPath("$.items[?(@.type == 'GROUP_INVITED')].title")
                .value(org.hamcrest.Matchers.contains("Ada wants to add you back to Trip"))));   // NT-T8
        String invite = json.readTree(as(bob, get("/api/conversations/invites")).andExpect(jsonPath("$", hasSize(1)))
            .andExpect(jsonPath("$[0].title").value("Trip")).andExpect(jsonPath("$[0].invitedBy.id").value(ada.id().toString()))
            .andReturn().getResponse().getContentAsString()).get(0).get("id").asText();
        as(bob, get("/api/notifications")).andExpect(jsonPath("$.items[?(@.type == 'GROUP_INVITED')].link")
            .value(org.hamcrest.Matchers.contains("/messages?invite=" + invite)));          // the page answers it by id
        as(bob, post("/api/conversations/invites/{i}/decline", invite)).andExpect(status().isNoContent());
        as(bob, post("/api/conversations/invites/{i}/decline", invite)).andExpect(status().isNotFound());

        as(cy, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + bob.id() + "\"}")
            .andExpect(status().isForbidden());                                                // Cy and Bob aren't friends
        as(ada, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + bob.id() + "\"}");
        invite = json.readTree(as(bob, get("/api/conversations/invites")).andReturn().getResponse().getContentAsString())
            .get(0).get("id").asText();
        as(bob, post("/api/conversations/invites/{i}/decline", invite)).andExpect(status().isNoContent());
        as(ada, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + bob.id() + "\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("GROUP_INVITE_PAUSED"));

        jdbc.update("update conversation.group_invites set decided_at = decided_at - interval '31 days' where user_id = ?", bob.id());
        as(ada, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + bob.id() + "\"}").andExpect(status().isOk());
        invite = json.readTree(as(bob, get("/api/conversations/invites")).andReturn().getResponse().getContentAsString())
            .get(0).get("id").asText();
        as(bob, post("/api/conversations/invites/{i}/join", invite)).andExpect(jsonPath("$.people", hasSize(2)))
            .andExpect(jsonPath("$.invited", hasSize(0)));
        as(bob, get("/api/conversations/{id}/messages", id))
            .andExpect(jsonPath("$", hasSize(1))).andExpect(jsonPath("$[0].body").value("Bob joined and can see messages from now on."));
    }

    @Test
    void groupsNeedPeopleWhoWouldAcceptAMessageAndStayWithinTwenty() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        User stranger = person("Stranger");
        befriend(ada, bob);
        as(ada, post("/api/conversations"), "{\"userIds\":[\"" + bob.id() + "\",\"" + stranger.id() + "\"]}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("MESSAGE_NOT_ALLOWED"));
        StringBuilder twenty = new StringBuilder();
        for (int i = 0; i < 20; i++) {
            twenty.append(i == 0 ? "" : ",").append('"').append(UUID.randomUUID()).append('"');
        }
        as(ada, post("/api/conversations"), "{\"userIds\":[" + twenty + "]}").andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("CONVERSATION_PEOPLE_INVALID"));
        String direct = conversation(ada, bob);
        as(ada, post("/api/conversations/{id}/participants", direct), "{\"userId\":\"" + stranger.id() + "\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("NOT_A_GROUP"));
    }

    @Test
    void aRecipientIsNotifiedOncePerConversationUntilReadAndNotWhileReading() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        befriend(ada, bob);
        String id = conversation(ada, bob);
        say(ada, id, "one");
        say(ada, id, "two");
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> as(bob, get("/api/notifications"))
            .andExpect(jsonPath("$.items[?(@.type == 'NEW_DIRECT_MESSAGE')]", hasSize(1)))
            .andExpect(jsonPath("$.items[?(@.type == 'NEW_DIRECT_MESSAGE')].link", org.hamcrest.Matchers.hasItem("/messages/" + id)))
            .andExpect(jsonPath("$.items[?(@.type == 'NEW_DIRECT_MESSAGE')].body",
                org.hamcrest.Matchers.hasItem("Open the conversation to read it."))));         // never quotes the message
        as(ada, get("/api/notifications")).andExpect(jsonPath("$.items[?(@.type == 'NEW_DIRECT_MESSAGE')]", hasSize(0)));

        long last = say(ada, id, "three");
        as(bob, put("/api/conversations/{id}/read", id), "{\"lastSeenMessageId\":" + last + "}");       // bob is reading now
        say(ada, id, "four");
        Thread.sleep(1500);
        as(bob, get("/api/notifications")).andExpect(jsonPath("$.items[?(@.type == 'NEW_DIRECT_MESSAGE')]", hasSize(1)));
    }

    @Test
    void participantsReportADirectMessageToAdminsWhoSeeOnlyThatMessage() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        User eve = person("Eve");
        befriend(ada, bob);
        String id = conversation(ada, bob);
        say(ada, id, "nothing to see");
        long bad = say(ada, id, "something abusive");

        as(eve, post("/api/reports"), "{\"targetType\":\"DIRECT_MESSAGE\",\"targetId\":\"" + bad + "\",\"reason\":\"HARASSMENT\"}")
            .andExpect(status().isNotFound());                                                          // not in it
        as(ada, post("/api/reports"), "{\"targetType\":\"DIRECT_MESSAGE\",\"targetId\":\"" + bad + "\",\"reason\":\"HARASSMENT\"}")
            .andExpect(status().isBadRequest());                                                        // your own
        as(bob, post("/api/reports"), "{\"targetType\":\"DIRECT_MESSAGE\",\"targetId\":\"" + bad + "\",\"reason\":\"HARASSMENT\"}")
            .andExpect(status().isCreated());

        User admin = person("Admin");
        mvc.perform(get("/api/admin/reports").with(user(admin.id(), true)))
            .andExpect(jsonPath("$[?(@.targetId == '" + bad + "')].excerpt", org.hamcrest.Matchers.contains("something abusive")))
            .andExpect(jsonPath("$[?(@.targetId == '" + bad + "')].clubId", org.hamcrest.Matchers.contains((Object) null)))
            .andExpect(jsonPath("$[*].excerpt", org.hamcrest.Matchers.not(org.hamcrest.Matchers.hasItem("nothing to see"))));
    }

    /** #1334: typing in a club's chat goes to each reader's own queue, never across a block, never on the channel's topic. */
    @Test
    void clubChatTypingReachesEachReaderButNeverAcrossABlock() throws Exception {
        User ada = person("Ada Typist");
        User bob = person("Bob Reader");
        User cy = person("Cy Blocker");
        UUID founder = UUID.randomUUID();
        UUID club = clubs.requestCreation(new Actor(founder, false),
            new CreateClubCommand("Typing " + TestRequests.suffix(), null, null, "Games", List.of())).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), club);
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).until(() -> authorization.isOwner(club, founder));
        tx.executeWithoutResult(t -> clubRepository.findById(club).orElseThrow()
            .changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        for (User u : List.of(ada, bob, cy)) {
            as(u, post("/api/clubs/{id}/join", club), "{}").andExpect(status().isCreated());
        }
        String spaces = as(bob, get("/api/clubs/{id}/spaces", club)).andReturn().getResponse().getContentAsString();
        String lounge = com.jayway.jsonpath.JsonPath.<List<String>>read(spaces, "$[0].channels[?(@.type == 'CHAT')].id").getFirst();
        as(cy, put("/api/me/blocks/{id}", ada.id())).andExpect(status().isNoContent());

        as(ada, post("/api/channels/{id}/typing", lounge), "{}").andExpect(status().isNoContent());
        verify(realtime, times(1)).toSubscribersOf(eq("/topic/channels/" + lounge + "/messages"),
            eq(java.util.Set.of(cy.id(), ada.id())), eq("/queue/chat"), eq("chat.typing"), any());
        verify(realtime, never()).toTopic(eq("/topic/channels/" + lounge + "/messages"), eq("typing"), any());
    }

    /** E40-S01: typing reaches the others, at most every two seconds, and never from someone Invisible or with it off. */
    @Test
    void typingReachesTheOthersUnlessInvisibleOrTurnedOff() throws Exception {
        User ada = person("Ada Typist");
        User bob = person("Bob Reader");
        User eve = person("Eve Outsider");
        befriend(ada, bob);
        String id = conversation(ada, bob);

        as(ada, post("/api/conversations/{id}/typing", id)).andExpect(status().isNoContent());
        as(ada, post("/api/conversations/{id}/typing", id)).andExpect(status().isNoContent());     // within 2 s: dropped
        verify(realtime, times(1)).toUser(eq(bob.id()), eq("/queue/conversations"), eq("conversation.typing"), any());
        verify(realtime, never()).toUser(eq(ada.id()), eq("/queue/conversations"), eq("conversation.typing"), any());
        as(eve, post("/api/conversations/{id}/typing", id)).andExpect(status().isNotFound());

        as(bob, get("/api/me/typing")).andExpect(jsonPath("$.show").value(true));                // on by default
        as(bob, put("/api/me/typing"), "{\"show\":false}").andExpect(jsonPath("$.show").value(false));
        as(bob, post("/api/conversations/{id}/typing", id)).andExpect(status().isNoContent());
        as(ada, put("/api/me/status"), "{\"mode\":\"INVISIBLE\"}").andExpect(status().isOk());
        Thread.sleep(2_100);                                                                       // past the throttle
        as(ada, post("/api/conversations/{id}/typing", id)).andExpect(status().isNoContent());
        verify(realtime, never()).toUser(eq(ada.id()), eq("/queue/conversations"), eq("conversation.typing"), any());
        verify(realtime, times(1)).toUser(eq(bob.id()), eq("/queue/conversations"), eq("conversation.typing"), any());
    }

    /** #1539: a group of 20 that someone left takes them back by invitation (the 20th place is theirs), not a 21st. */
    @Test
    void theTwentiethPersonRejoinsByInvitation() throws Exception {
        User ada = person("Ada Full");
        List<User> others = new java.util.ArrayList<>();
        for (int i = 0; i < 19; i++) {
            User other = person("Member " + i);
            friends(ada, other);                                       // past the request limits
            others.add(other);
        }
        String id = group(ada, "Twenty", others.toArray(User[]::new));
        User bob = others.getFirst();
        as(bob, delete("/api/conversations/{id}/participants/{u}", id, bob.id())).andExpect(status().isNoContent());
        as(ada, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + bob.id() + "\"}").andExpect(status().isOk());
        String invite = json.readTree(as(bob, get("/api/conversations/invites")).andReturn().getResponse().getContentAsString())
            .get(0).get("id").asText();
        as(bob, post("/api/conversations/invites/{i}/join", invite)).andExpect(status().isOk())
            .andExpect(jsonPath("$.people", hasSize(19)));                                    // the other 19
        User extra = person("Twenty-first");
        friends(ada, extra);
        as(ada, post("/api/conversations/{id}/participants", id), "{\"userId\":\"" + extra.id() + "\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("GROUP_FULL"));
    }

    /** E38-S01: replies quote what they answer; reactions with any emoji, live, without people across a block. */
    @Test
    void repliesAndReactionsInAGroup() throws Exception {
        User ada = person("Ada Group");
        User bob = person("Bob Group");
        User cy = person("Cy Group");
        befriend(ada, bob);
        befriend(ada, cy);
        String id = group(ada, "Plans", bob, cy);
        long question = say(ada, id, "Pizza tonight?");

        as(bob, post("/api/conversations/{id}/messages", id), "{\"body\":\"Yes!\",\"replyToId\":" + question + "}")
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.replyTo.id").value(question))
            .andExpect(jsonPath("$.replyTo.body").value("Pizza tonight?"))
            .andExpect(jsonPath("$.replyTo.author.id").value(ada.id().toString()));
        String other = conversation(ada, bob);
        long elsewhere = say(ada, other, "psst");
        as(bob, post("/api/conversations/{id}/messages", id), "{\"body\":\"x\",\"replyToId\":" + elsewhere + "}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REPLY_NOT_FOUND"));

        as(bob, put("/api/conversation-messages/{m}/reactions/{e}", question, "🍕")).andExpect(status().isOk())
            .andExpect(jsonPath("$.reactionCounts['🍕']").value(1)).andExpect(jsonPath("$.myReactions[0]").value("🍕"));
        as(cy, put("/api/conversation-messages/{m}/reactions/{e}", question, "🍕")).andExpect(jsonPath("$.reactionCounts['🍕']").value(2));
        verify(realtime, org.mockito.Mockito.atLeastOnce()).toUser(eq(ada.id()), eq("/queue/conversations"), eq("message.updated"), any());
        as(cy, put("/api/conversation-messages/{m}/reactions/{e}", question, "not an emoji"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REACTION_INVALID"));

        as(ada, put("/api/me/blocks/{id}", cy.id())).andExpect(status().isNoContent());           // Cy's reaction hides for Ada
        String page = as(ada, get("/api/conversations/{id}/messages", id)).andReturn().getResponse().getContentAsString();
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<List<Integer>>read(page, "$[?(@.id == " + question + ")].reactionCounts['🍕']")).containsExactly(1);
        as(bob, delete("/api/conversation-messages/{m}/reactions/{e}", question, "🍕")).andExpect(jsonPath("$.myReactions").isEmpty());

        as(ada, delete("/api/conversation-messages/{m}", question)).andExpect(status().isNoContent());   // the quote says so
        String after = as(bob, get("/api/conversations/{id}/messages", id)).andReturn().getResponse().getContentAsString();
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<List<Boolean>>read(after, "$[?(@.body == 'Yes!')].replyTo.deleted")).containsExactly(true);
    }

    @Autowired
    pt.vclubroom.media.persistence.MediaObjectRepository mediaObjects;

    private UUID readyPhoto(UUID owner) {
        var photo = pt.vclubroom.media.domain.MediaObject.pending(owner, pt.vclubroom.media.api.MediaPurpose.CHAT_ATTACHMENT,
            pt.vclubroom.media.api.MediaKind.IMAGE, "image/png", 1000, "photo.png", "media-private", Instant.now());
        photo.markReady(1000, "image/png");
        return mediaObjects.save(photo).id();
    }

    /** E38-S02: attachments with chat's upload; a message needs text or an attachment; up to 10. */
    @Test
    void picturesTravelWithTheirMessage() throws Exception {
        User ada = person("Ada Photos");
        User bob = person("Bob Photos");
        befriend(ada, bob);
        String id = conversation(ada, bob);
        UUID photo = readyPhoto(ada.id());

        as(ada, post("/api/conversations/{id}/messages", id), "{\"body\":\"\",\"mediaIds\":[\"" + photo + "\"]}")
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.media[0].id").value(photo.toString()))
            .andExpect(jsonPath("$.media[0].url").isNotEmpty());
        as(bob, get("/api/conversations/{id}/messages", id)).andExpect(jsonPath("$[0].media[0].id").value(photo.toString()));

        as(ada, post("/api/conversations/{id}/messages", id), "{\"body\":\"  \"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MESSAGE_BODY_INVALID"));
        UUID bobs = readyPhoto(bob.id());                                                   // someone else's upload
        as(ada, post("/api/conversations/{id}/messages", id), "{\"body\":\"x\",\"mediaIds\":[\"" + bobs + "\"]}")
            .andExpect(status().is4xxClientError());
        StringBuilder many = new StringBuilder();
        for (int n = 0; n < 11; n++) {
            many.append(n == 0 ? "" : ",").append('"').append(UUID.randomUUID()).append('"');
        }
        as(ada, post("/api/conversations/{id}/messages", id), "{\"body\":\"x\",\"mediaIds\":[" + many + "]}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("TOO_MANY_ATTACHMENTS"));
    }

    /** E38-S03: mentions are tokens of people in the group; the views name them; only they get a mention notification. */
    @Test
    void mentionsInAGroupNotifyOnlyThePeopleMentioned() throws Exception {
        User ada = person("Ada Mention");
        User bob = person("Bob Mention");
        User cy = person("Cy Mention");
        User eve = person("Eve Outside");
        befriend(ada, bob);
        befriend(ada, cy);
        String id = group(ada, "Crew", bob, cy);

        as(ada, post("/api/conversations/{id}/messages", id), "{\"body\":\"hey <@" + bob.id() + "> look\"}")
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.body").value("hey <@" + bob.id() + "> look"))
            .andExpect(jsonPath("$.mentions[0].id").value(bob.id().toString()))
            .andExpect(jsonPath("$.mentions[0].login").value(bob.login()));
        as(ada, post("/api/conversations/{id}/messages", id), "{\"body\":\"and <@" + eve.id() + ">\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MENTION_NOT_IN_CONVERSATION"));

        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> as(bob, get("/api/notifications"))
            .andExpect(jsonPath("$.items[?(@.type == 'DIRECT_MESSAGE_MENTION')]", hasSize(1)))
            .andExpect(jsonPath("$.items[?(@.type == 'DIRECT_MESSAGE_MENTION')].title").value(org.hamcrest.Matchers.hasItem("Ada Mention mentioned you in Crew"))));
        as(cy, get("/api/notifications")).andExpect(jsonPath("$.items[?(@.type == 'DIRECT_MESSAGE_MENTION')]", hasSize(0)));
    }

    /** E38-S04: anyone in a group sets its picture (private) and description; each change is a line; not in 1:1. */
    @Test
    void anyoneInAGroupGivesItAPictureAndADescription() throws Exception {
        User ada = person("Ada Look");
        User bob = person("Bob Look");
        User cy = person("Cy Look");
        befriend(ada, bob);
        befriend(ada, cy);
        String id = group(ada, "Hikers", bob, cy);
        var picture = pt.vclubroom.media.domain.MediaObject.pending(bob.id(), pt.vclubroom.media.api.MediaPurpose.GROUP_PICTURE,
            pt.vclubroom.media.api.MediaKind.IMAGE, "image/png", 1000, "trail.png", "media-private", Instant.now());
        picture.markReady(1000, "image/png");
        UUID pictureId = mediaObjects.save(picture).id();

        as(bob, put("/api/conversations/{id}/picture", id), "{\"mediaId\":\"" + pictureId + "\"}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.picture.id").value(pictureId.toString()));
        as(cy, put("/api/conversations/{id}/description", id), "{\"description\":\"Sunday walks\"}")
            .andExpect(jsonPath("$.description").value("Sunday walks"));
        as(ada, get("/api/conversations/{id}", id))
            .andExpect(jsonPath("$.picture.url").isNotEmpty()).andExpect(jsonPath("$.description").value("Sunday walks"));
        as(ada, get("/api/conversations/{id}/messages", id))
            .andExpect(jsonPath("$[?(@.system == true)].body", org.hamcrest.Matchers.hasItems(
                "Bob Look changed the picture", "Cy Look changed the description")));

        as(cy, put("/api/conversations/{id}/description", id), "{\"description\":\"" + "x".repeat(201) + "\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("CONVERSATION_DESCRIPTION_INVALID"));
        as(bob, put("/api/conversations/{id}/picture", id), "{\"mediaId\":null}").andExpect(jsonPath("$.picture").doesNotExist());
        String direct = conversation(ada, bob);
        as(ada, put("/api/conversations/{id}/description", direct), "{\"description\":\"x\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("NOT_A_GROUP"));
    }

    /** E58: a retried send with the same clientNonce answers the message it created; the nonce comes back, and live too. */
    @Test
    void aRetriedSendWithTheSameNonceIsTheSameMessage() throws Exception {
        User ada = person("Ada Nonce");
        User bob = person("Bob Nonce");
        befriend(ada, bob);
        String id = conversation(ada, bob);
        UUID nonce = UUID.randomUUID();
        String body = "{\"body\":\"once only\",\"clientNonce\":\"" + nonce + "\"}";

        long first = json.readTree(as(ada, post("/api/conversations/{id}/messages", id), body).andExpect(status().isCreated())
            .andExpect(jsonPath("$.clientNonce").value(nonce.toString())).andReturn().getResponse().getContentAsString()).get("id").asLong();
        as(ada, post("/api/conversations/{id}/messages", id), body).andExpect(status().isCreated())
            .andExpect(jsonPath("$.id").value(first)).andExpect(jsonPath("$.clientNonce").value(nonce.toString()));
        as(bob, post("/api/conversations/{id}/messages", id), "{\"body\":\"same nonce, other author\",\"clientNonce\":\"" + nonce + "\"}")
            .andExpect(status().isCreated()).andExpect(jsonPath("$.id").value(org.hamcrest.Matchers.not(first)));
        as(ada, post("/api/conversations/{id}/messages", id), "{\"body\":\"no nonce\"}").andExpect(status().isCreated())
            .andExpect(jsonPath("$.clientNonce").value(org.hamcrest.Matchers.nullValue()));
        as(ada, post("/api/conversations/{id}/messages", id), "{\"body\":\"no nonce\"}").andExpect(status().isCreated());

        as(bob, get("/api/conversations/{id}/messages", id)).andExpect(jsonPath("$", hasSize(4)));
        verify(realtime, times(1)).toUser(eq(bob.id()), eq("/queue/conversations"), eq("message.created"),
            org.mockito.ArgumentMatchers.argThat(m -> m instanceof pt.vclubroom.conversation.application.DirectMessageView v
                && v.id() == first && nonce.equals(v.clientNonce())));
    }
}
