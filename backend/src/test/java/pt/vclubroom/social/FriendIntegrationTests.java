package pt.vclubroom.social;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.is;
import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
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
import pt.vclubroom.social.api.Friends;

/** Friends (E26-S01): requests, silent declines, asking back, the cap, blocks, and cleanup when someone blocks. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class FriendIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    Friends friends;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    ObjectMapper json;

    private User person(String name) {
        String login = "frd-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private ResultActions as(User who, MockHttpServletRequestBuilder request) throws Exception {
        return mvc.perform(request.with(user(who.id(), false)).with(xsrf(mvc)));
    }

    private ResultActions ask(User from, User to) throws Exception {
        return as(from, post("/api/me/friend-requests").contentType(MediaType.APPLICATION_JSON)
            .content("{\"userId\":\"" + to.id() + "\"}"));
    }

    private UUID requestId(ResultActions result) throws Exception {
        JsonNode body = json.readTree(result.andReturn().getResponse().getContentAsString());
        return UUID.fromString(body.get("requestId").asText());
    }

    @Test
    void aRequestIsAcceptedAndUndone() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        UUID id = requestId(ask(ada, bob).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("REQUESTED")));
        ask(ada, bob).andExpect(jsonPath("$.requestId").value(id.toString()));                         // idempotent

        as(ada, get("/api/users/{id}/friendship", bob.id())).andExpect(jsonPath("$.status").value("REQUESTED"));
        as(bob, get("/api/users/{id}/friendship", ada.id())).andExpect(jsonPath("$.status").value("RECEIVED"))
            .andExpect(jsonPath("$.requestId").value(id.toString()));
        as(bob, get("/api/me/friend-requests")).andExpect(jsonPath("$.received", hasSize(1)))
            .andExpect(jsonPath("$.received[0].person.login").value(ada.login()))
            .andExpect(jsonPath("$.sent", hasSize(0)));

        as(ada, post("/api/me/friend-requests/{id}/accept", id)).andExpect(status().isNotFound());     // only the recipient
        as(bob, post("/api/me/friend-requests/{id}/accept", id)).andExpect(status().isNoContent());
        assertThat(friends.areFriends(ada.id(), bob.id())).isTrue();
        assertThat(friends.areFriends(bob.id(), ada.id())).isTrue();
        as(ada, get("/api/me/friends")).andExpect(jsonPath("$", hasSize(1)))
            .andExpect(jsonPath("$[0].person.login").value(bob.login()));
        as(bob, get("/api/me/friend-requests")).andExpect(jsonPath("$.received", hasSize(0)));
        ask(bob, ada).andExpect(jsonPath("$.status").value("FRIENDS"));

        as(bob, delete("/api/me/friends/{id}", ada.id())).andExpect(status().isNoContent());
        assertThat(friends.areFriends(ada.id(), bob.id())).isFalse();
        as(ada, get("/api/users/{id}/friendship", bob.id())).andExpect(jsonPath("$.status").value("NONE"));
    }

    @Test
    void askingSomeoneWhoAskedMeMakesUsFriends() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        ask(ada, bob).andExpect(status().isOk());
        ask(bob, ada).andExpect(jsonPath("$.status").value("FRIENDS"));
        assertThat(friends.areFriends(ada.id(), bob.id())).isTrue();
        Integer left = jdbc.queryForObject("select count(*) from social.friend_requests where sender_id in (?, ?)",
            Integer.class, ada.id(), bob.id());
        assertThat(left).isZero();
    }

    @Test
    void aDeclineIsSilentAndACancelRemovesTheRequest() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        UUID id = requestId(ask(ada, bob));
        as(ada, post("/api/me/friend-requests/{id}/decline", id)).andExpect(status().isNotFound());    // only the recipient
        as(bob, post("/api/me/friend-requests/{id}/decline", id)).andExpect(status().isNoContent());

        as(bob, get("/api/me/friend-requests")).andExpect(jsonPath("$.received", hasSize(0)));
        as(bob, get("/api/users/{id}/friendship", ada.id())).andExpect(jsonPath("$.status").value("NONE"));
        as(ada, get("/api/me/friend-requests")).andExpect(jsonPath("$.sent", hasSize(1)));             // still waiting, for Ada
        as(ada, get("/api/users/{id}/friendship", bob.id())).andExpect(jsonPath("$.status").value("REQUESTED"));
        ask(ada, bob).andExpect(jsonPath("$.status").value("REQUESTED"));

        as(bob, delete("/api/me/friend-requests/{id}", id)).andExpect(status().isNotFound());           // only the sender
        as(ada, delete("/api/me/friend-requests/{id}", id)).andExpect(status().isNoContent());
        as(ada, get("/api/me/friend-requests")).andExpect(jsonPath("$.sent", hasSize(0)));
    }

    @Test
    void requestsAreRefusedToMyselfAndToSomeoneIBlockedAndSilentToSomeoneWhoBlockedMe() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        ask(ada, ada).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("CANNOT_FRIEND_YOURSELF"));
        as(ada, post("/api/me/friend-requests").contentType(MediaType.APPLICATION_JSON)
            .content("{\"userId\":\"" + UUID.randomUUID() + "\"}")).andExpect(status().isNotFound());

        as(bob, put("/api/me/blocks/{id}", ada.id())).andExpect(status().isNoContent());
        ask(bob, ada).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("FRIEND_REQUEST_NOT_ALLOWED"));   // his own block
        // Bob's block stays silent: Ada's request looks sent, but never reaches Bob (E25-S01).
        ask(ada, bob).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("REQUESTED"));
        as(ada, get("/api/users/{id}/friendship", bob.id())).andExpect(jsonPath("$.status").value("REQUESTED"));
        as(bob, get("/api/me/friend-requests")).andExpect(jsonPath("$.received", hasSize(0)));
        as(bob, get("/api/users/{id}/friendship", ada.id())).andExpect(jsonPath("$.status").value("NONE"));
        Thread.sleep(1000);
        as(bob, get("/api/notifications")).andExpect(jsonPath("$.items[*].type", not(hasItem("FRIEND_REQUEST_RECEIVED"))));
    }

    @Test
    void blockingEndsTheFriendshipAndRemovesRequestsBothWays() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        User cy = person("Cy");
        ask(ada, bob);
        ask(bob, ada);                                                                                  // friends
        ask(cy, ada);
        assertThat(friends.areFriends(ada.id(), bob.id())).isTrue();

        as(ada, put("/api/me/blocks/{id}", bob.id())).andExpect(status().isNoContent());
        as(cy, put("/api/me/blocks/{id}", ada.id())).andExpect(status().isNoContent());
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> {
            assertThat(friends.areFriends(ada.id(), bob.id())).isFalse();
            assertThat(jdbc.queryForObject("select count(*) from social.friend_requests where sender_id = ?", Integer.class, cy.id()))
                .isZero();
        });
    }

    @Test
    void atMostFiftyRequestsWait() throws Exception {
        User ada = person("Ada");
        for (int i = 0; i < 50; i++) {
            ask(ada, person("P" + i)).andExpect(status().isOk());
        }
        ask(ada, person("One too many")).andExpect(status().isConflict())
            .andExpect(jsonPath("$.code", is("TOO_MANY_FRIEND_REQUESTS")));
    }

    /** A decline stays silent and stays: cancelling and asking again mustn't put the request (and a notification) back. */
    @Test
    void cancellingADeclinedRequestAndAskingAgainDoesntReachThemAgain() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        UUID id = requestId(ask(ada, bob));
        as(bob, post("/api/me/friend-requests/{id}/decline", id)).andExpect(status().isNoContent());
        as(ada, delete("/api/me/friend-requests/{id}", id)).andExpect(status().isNoContent());
        as(ada, get("/api/me/friend-requests")).andExpect(jsonPath("$.sent", hasSize(0)));             // gone, for Ada
        as(ada, get("/api/users/{id}/friendship", bob.id())).andExpect(jsonPath("$.status").value("NONE"));

        ask(ada, bob).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("REQUESTED"));
        as(ada, get("/api/me/friend-requests")).andExpect(jsonPath("$.sent", hasSize(1)));             // waiting, for Ada
        as(bob, get("/api/me/friend-requests")).andExpect(jsonPath("$.received", hasSize(0)));         // still declined
        // The same request, still declined: no new one was made, so no FriendRequestSent and no notification (S02).
        assertThat(jdbc.queryForObject("""
            select count(*) from social.friend_requests where id = ? and declined_at is not null and cancelled_at is null""",
            Integer.class, id)).isEqualTo(1);
        assertThat(jdbc.queryForObject("select count(*) from social.friend_requests where sender_id = ?", Integer.class, ada.id()))
            .isEqualTo(1);
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> as(bob, get("/api/notifications"))
            .andExpect(jsonPath("$.items[?(@.type == 'FRIEND_REQUEST_RECEIVED')]", hasSize(1))));      // the first ask only
    }

    @Test
    void theRecipientHearsOfARequestAndTheSenderOfItsAcceptanceOnly() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        UUID id = requestId(ask(ada, bob));
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> as(bob, get("/api/notifications"))
            .andExpect(jsonPath("$.items[*].type", hasItem("FRIEND_REQUEST_RECEIVED")))
            .andExpect(jsonPath("$.items[?(@.type == 'FRIEND_REQUEST_RECEIVED')].link", hasItem("/settings/privacy#friends"))));

        as(bob, post("/api/me/friend-requests/{id}/accept", id)).andExpect(status().isNoContent());
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> as(ada, get("/api/notifications"))
            .andExpect(jsonPath("$.items[?(@.type == 'FRIEND_REQUEST_ACCEPTED')].link", hasItem("/u/" + bob.login()))));
        as(bob, get("/api/notifications")).andExpect(jsonPath("$.items[*].type", not(hasItem("FRIEND_REQUEST_ACCEPTED"))));
    }

    @Test
    void aDeclineTellsNobody() throws Exception {
        User ada = person("Ada");
        User bob = person("Bob");
        UUID id = requestId(ask(ada, bob));
        as(bob, post("/api/me/friend-requests/{id}/decline", id)).andExpect(status().isNoContent());
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> as(bob, get("/api/notifications"))
            .andExpect(jsonPath("$.items[*].type", hasItem("FRIEND_REQUEST_RECEIVED"))));
        as(ada, get("/api/notifications")).andExpect(jsonPath("$.items", hasSize(0)));
    }
}
