package pt.vclubroom.community;

import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.not;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import java.time.Instant;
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
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.community.application.RoomService;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.realtime.api.RealtimePublisher;
import pt.vclubroom.realtime.spi.SubscriptionAuthorizer;
import pt.vclubroom.shared.security.Actor;

/** Live rooms per topic (E32-S02): history, sending live, deleting, blocks, archived topics, subscriptions. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class RoomIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @MockitoSpyBean
    RealtimePublisher realtime;

    @Autowired
    java.util.List<SubscriptionAuthorizer> authorizers;

    private User person(String name) {
        String login = "rm-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private ResultActions as(User who, MockHttpServletRequestBuilder request, String json) throws Exception {
        return mvc.perform(request.with(user(who.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Test
    void messagesArriveLiveAndStayInTheRoomsHistory() throws Exception {
        User ana = person("Ana");
        User rui = person("Rui");
        String text = "Anyone up for pair programming? " + TestRequests.suffix();
        String sent = as(ana, post("/api/community/topics/{slug}/messages", "projects"), "{\"body\":\"" + text + "\"}")
            .andExpect(status().isCreated()).andExpect(jsonPath("$.author.displayName").value("Ana"))
            .andReturn().getResponse().getContentAsString();
        String topicId = JsonPath.read(sent, "$.topicId");
        verify(realtime).toTopic(eq(RoomService.topic(UUID.fromString(topicId))), eq("message.created"), any());

        mvc.perform(get("/api/community/topics/{slug}/messages", "projects").with(user(rui.id(), false)))
            .andExpect(jsonPath("$.items[-1].body").value(text));                         // oldest first: the newest is last
        Number id = JsonPath.read(sent, "$.id");
        as(rui, delete("/api/community/messages/{id}", id), "").andExpect(status().isForbidden());
        as(ana, delete("/api/community/messages/{id}", id), "").andExpect(status().isNoContent());
        verify(realtime).toTopic(eq(RoomService.topic(UUID.fromString(topicId))), eq("message.deleted"), any());
        mvc.perform(get("/api/community/topics/{slug}/messages", "projects").with(user(rui.id(), false)))
            .andExpect(jsonPath("$.items[?(@.id == " + id + ")].deleted").value(hasItem(true)))
            .andExpect(jsonPath("$.items[*].body", not(hasItem(text))));
    }

    @Test
    void historyHidesPeopleAcrossABlock() throws Exception {
        User ana = person("Ana");
        User pest = person("Pest");
        String text = "pest says " + TestRequests.suffix();
        as(pest, post("/api/community/topics/{slug}/messages", "general"), "{\"body\":\"" + text + "\"}").andExpect(status().isCreated());
        as(pest, put("/api/me/blocks/{id}", ana.id()), "").andExpect(status().isNoContent());   // they blocked me
        mvc.perform(get("/api/community/topics/{slug}/messages", "general").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items[*].body", not(hasItem(text))));
    }

    @Test
    void limitsAndUnknownTopics() throws Exception {
        User ana = person("Ana");
        as(ana, post("/api/community/topics/{slug}/messages", "general"), "{\"body\":\"  \"}")
            .andExpect(jsonPath("$.code").value("ROOM_MESSAGE_EMPTY"));
        as(ana, post("/api/community/topics/{slug}/messages", "general"), "{\"body\":\"" + "x".repeat(1001) + "\"}")
            .andExpect(jsonPath("$.code").value("ROOM_MESSAGE_TOO_LONG"));
        as(ana, post("/api/community/topics/{slug}/messages", "no-such-topic"), "{\"body\":\"hi\"}").andExpect(status().isNotFound());
    }

    @Test
    void anyoneSignedInMayFollowARoom() {
        String destination = RoomService.topic(UUID.randomUUID());
        SubscriptionAuthorizer rooms = authorizers.stream().filter(a -> a.supports(destination)).findFirst().orElseThrow();
        org.assertj.core.api.Assertions.assertThat(rooms.canSubscribe(new Actor(UUID.randomUUID(), false), destination)).isTrue();
        org.assertj.core.api.Assertions.assertThat(rooms.supports("/topic/community/x/messages")).isFalse();
    }

    /** E58: a retried send with the same clientNonce answers the message it created, pushed once; the nonce comes back. */
    @Test
    void aRetriedSendWithTheSameNonceIsTheSameMessage() throws Exception {
        User ana = person("Ana Nonce");
        User rui = person("Rui Nonce");
        UUID nonce = UUID.randomUUID();
        String text = "only once " + TestRequests.suffix();
        String body = "{\"body\":\"" + text + "\",\"clientNonce\":\"" + nonce + "\"}";

        String sent = as(ana, post("/api/community/topics/{slug}/messages", "help"), body).andExpect(status().isCreated())
            .andExpect(jsonPath("$.clientNonce").value(nonce.toString())).andReturn().getResponse().getContentAsString();
        Number id = JsonPath.read(sent, "$.id");
        as(ana, post("/api/community/topics/{slug}/messages", "help"), body).andExpect(status().isCreated())
            .andExpect(jsonPath("$.id").value(id)).andExpect(jsonPath("$.clientNonce").value(nonce.toString()));
        as(rui, post("/api/community/topics/{slug}/messages", "help"), "{\"body\":\"mine\",\"clientNonce\":\"" + nonce + "\"}")
            .andExpect(status().isCreated()).andExpect(jsonPath("$.id").value(not(id)));
        as(ana, post("/api/community/topics/{slug}/messages", "help"), "{\"body\":\"" + text + "\"}").andExpect(status().isCreated())
            .andExpect(jsonPath("$.id").value(not(id))).andExpect(jsonPath("$.clientNonce").value(org.hamcrest.Matchers.nullValue()));

        mvc.perform(get("/api/community/topics/{slug}/messages", "help").with(user(rui.id(), false)))
            .andExpect(jsonPath("$.items[?(@.body == '" + text + "')]", org.hamcrest.Matchers.hasSize(2)));
        verify(realtime, org.mockito.Mockito.times(1)).toTopic(any(), eq("message.created"),
            org.mockito.ArgumentMatchers.argThat(m -> m instanceof pt.vclubroom.community.application.RoomMessageView v
                && v.id() == id.longValue()));
    }
}
