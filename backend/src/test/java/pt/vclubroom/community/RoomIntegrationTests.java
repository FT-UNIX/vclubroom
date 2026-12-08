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

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

    private long say(User who, String slug, String json) throws Exception {
        String sent = as(who, post("/api/community/topics/{slug}/messages", slug), json).andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString();
        return ((Number) JsonPath.read(sent, "$.id")).longValue();
    }

    /** E58: authors edit their own messages, live; nobody else, and never a removed one. */
    @Test
    void authorsEditTheirOwnMessagesLive() throws Exception {
        User ana = person("Ana Edit");
        User rui = person("Rui Edit");
        long id = say(ana, "general", "{\"body\":\"helo\"}");
        as(ana, org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/community/messages/{id}", id), "{\"body\":\"hello\"}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.body").value("hello"))
            .andExpect(jsonPath("$.editedAt").value(org.hamcrest.Matchers.notNullValue()));
        verify(realtime).toTopic(any(), eq("message.updated"),
            org.mockito.ArgumentMatchers.argThat(m -> m instanceof pt.vclubroom.community.application.RoomMessageView v
                && v.id() == id && "hello".equals(v.body())));
        as(rui, org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/community/messages/{id}", id), "{\"body\":\"mine now\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ROOM_MESSAGE_NOT_YOURS"));
        as(ana, org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/community/messages/{id}", id), "{\"body\":\" \"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("ROOM_MESSAGE_EMPTY"));
        jdbc.update("update community.room_messages set hidden_at = now() where id = ?", id);     // a moderator removed it
        as(ana, org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/community/messages/{id}", id), "{\"body\":\"again\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CANNOT_EDIT"));
    }

    /** E58: a reply quotes a visible message of the same room; anything else is REPLY_NOT_FOUND. */
    @Test
    void repliesQuoteAVisibleMessageOfTheSameRoom() throws Exception {
        User ana = person("Ana Reply");
        User rui = person("Rui Reply");
        long question = say(ana, "projects", "{\"body\":\"who wants to pair?\"}");
        as(rui, post("/api/community/topics/{slug}/messages", "projects"), "{\"body\":\"me!\",\"replyToId\":" + question + "}")
            .andExpect(status().isCreated()).andExpect(jsonPath("$.replyTo.id").value(question))
            .andExpect(jsonPath("$.replyTo.body").value("who wants to pair?"))
            .andExpect(jsonPath("$.replyTo.author.displayName").value("Ana Reply"))
            .andExpect(jsonPath("$.replyTo.deleted").value(false));
        as(rui, post("/api/community/topics/{slug}/messages", "general"), "{\"body\":\"x\",\"replyToId\":" + question + "}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REPLY_NOT_FOUND"));      // another room
        jdbc.update("update community.room_messages set hidden_at = now() where id = ?", question);
        as(rui, post("/api/community/topics/{slug}/messages", "projects"), "{\"body\":\"x\",\"replyToId\":" + question + "}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REPLY_NOT_FOUND"));      // removed
        mvc.perform(get("/api/community/topics/{slug}/messages", "projects").with(user(rui.id(), false)))
            .andExpect(jsonPath("$.items[?(@.body == 'me!')].replyTo.deleted").value(hasItem(true)));
    }

    /**
     * E58: reactions with one emoji, live; counts are everyone's (the view is broadcast), myReactions the caller's own;
     * never on a removed message, nor in an archived topic's room.
     */
    @Test
    void reactionsCountEveryoneAndListMine() throws Exception {
        User ana = person("Ana React");
        User rui = person("Rui React");
        User cy = person("Cy React");
        long id = say(ana, "general", "{\"body\":\"shipped it\"}");
        as(rui, put("/api/community/messages/{id}/reactions/{e}", id, "🚀"), "").andExpect(status().isOk())
            .andExpect(jsonPath("$.reactionCounts['🚀']").value(1)).andExpect(jsonPath("$.myReactions[0]").value("🚀"));
        as(cy, put("/api/community/messages/{id}/reactions/{e}", id, "🚀"), "")
            .andExpect(jsonPath("$.reactionCounts['🚀']").value(2));
        verify(realtime, org.mockito.Mockito.atLeastOnce()).toTopic(any(), eq("message.updated"),
            org.mockito.ArgumentMatchers.argThat(m -> m instanceof pt.vclubroom.community.application.RoomMessageView v
                && v.id() == id && Long.valueOf(2).equals(v.reactionCounts().get("🚀")) && v.myReactions().isEmpty()));
        mvc.perform(get("/api/community/topics/{slug}/messages", "general").with(user(rui.id(), false)))
            .andExpect(jsonPath("$.items[?(@.id == " + id + ")].myReactions[0]").value(hasItem("🚀")));
        mvc.perform(get("/api/community/topics/{slug}/messages", "general").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items[?(@.id == " + id + ")].reactionCounts['🚀']").value(hasItem(2)));
        as(rui, delete("/api/community/messages/{id}/reactions/{e}", id, "🚀"), "")
            .andExpect(jsonPath("$.reactionCounts['🚀']").value(1)).andExpect(jsonPath("$.myReactions").isEmpty());
        as(rui, put("/api/community/messages/{id}/reactions/{e}", id, "nope"), "")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REACTION_INVALID"));
        as(rui, put("/api/community/messages/{id}/reactions/{e}", id, ":no_such_emoji:"), "")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REACTION_INVALID"));

        jdbc.update("update community.room_messages set hidden_at = now() where id = ?", id);     // a moderator removed it
        as(rui, put("/api/community/messages/{id}/reactions/{e}", id, "🚀"), "")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("CANNOT_REACT"));

        String slug = "closed-" + TestRequests.suffix().toLowerCase();
        jdbc.update("insert into community.topics (id, slug, name, position, created_at) values (gen_random_uuid(), ?, 'Closed', 99, now())", slug);
        long old = say(ana, slug, "{\"body\":\"last words\"}");
        jdbc.update("update community.topics set archived_at = now() where slug = ?", slug);    // nobody writes here any more
        as(rui, put("/api/community/messages/{id}/reactions/{e}", old, "🚀"), "").andExpect(status().isNotFound())
            .andExpect(jsonPath("$.code").value("COMMUNITY_TOPIC_NOT_FOUND"));
        as(ana, org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/community/messages/{id}", old), "{\"body\":\"x\"}")
            .andExpect(status().isNotFound());
    }

    @Autowired
    pt.vclubroom.media.persistence.MediaObjectRepository mediaObjects;

    private UUID readyPhoto(UUID owner) {
        var photo = pt.vclubroom.media.domain.MediaObject.pending(owner, pt.vclubroom.media.api.MediaPurpose.CHAT_ATTACHMENT,
            pt.vclubroom.media.api.MediaKind.IMAGE, "image/png", 1000, "photo.png", "media-private", Instant.now());
        photo.markReady(1000, "image/png");
        return mediaObjects.save(photo).id();
    }

    /** E58: attachments with club chat's upload; text or an attachment; up to 10; none shown once a moderator removed it. */
    @Test
    void picturesTravelWithTheirMessageUntilRemoved() throws Exception {
        User ana = person("Ana Media");
        User rui = person("Rui Media");
        UUID photo = readyPhoto(ana.id());
        String sent = as(ana, post("/api/community/topics/{slug}/messages", "projects"), "{\"mediaIds\":[\"" + photo + "\"]}")
            .andExpect(status().isCreated()).andExpect(jsonPath("$.body").value(""))
            .andExpect(jsonPath("$.media[0].id").value(photo.toString()))
            .andExpect(jsonPath("$.media[0].url").isNotEmpty())
            .andReturn().getResponse().getContentAsString();
        long id = ((Number) JsonPath.read(sent, "$.id")).longValue();
        verify(realtime).toTopic(any(), eq("message.created"),
            org.mockito.ArgumentMatchers.argThat(m -> m instanceof pt.vclubroom.community.application.RoomMessageView v
                && v.id() == id && v.media().size() == 1));
        mvc.perform(get("/api/community/topics/{slug}/messages", "projects").with(user(rui.id(), false)))
            .andExpect(jsonPath("$.items[?(@.id == " + id + ")].media[0].id").value(hasItem(photo.toString())));

        as(rui, post("/api/community/topics/{slug}/messages", "projects"), "{\"mediaIds\":[\"" + photo + "\"]}")
            .andExpect(status().is4xxClientError()).andExpect(jsonPath("$.code").value("MEDIA_NOT_ATTACHABLE"));   // not Rui's file
        StringBuilder eleven = new StringBuilder();
        for (int i = 0; i < 11; i++) {
            eleven.append(i == 0 ? "" : ",").append('"').append(UUID.randomUUID()).append('"');
        }
        as(ana, post("/api/community/topics/{slug}/messages", "projects"), "{\"body\":\"lots\",\"mediaIds\":[" + eleven + "]}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("TOO_MANY_ATTACHMENTS"));
        as(ana, post("/api/community/topics/{slug}/messages", "projects"), "{\"body\":\" \",\"mediaIds\":[]}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("ROOM_MESSAGE_EMPTY"));

        jdbc.update("update community.room_messages set hidden_at = now() where id = ?", id);     // a moderator removed it
        mvc.perform(get("/api/community/topics/{slug}/messages", "projects").with(user(rui.id(), false)))
            .andExpect(jsonPath("$.items[?(@.id == " + id + ")].media[*]").isEmpty());
    }
}
