package pt.vclubroom.chat;

import static org.hamcrest.Matchers.hasSize;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;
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
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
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
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.security.Actor;

/** Chat over HTTP in a real club's Lounge (E10-S02). */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ChatIntegrationTests {

    @Autowired
    MockMvc mvc;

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

    private final UUID founder = UUID.randomUUID();
    private final UUID member = UUID.randomUUID();
    private final UUID stranger = UUID.randomUUID();
    private UUID clubId;
    private String lounge;

    /** An OPEN club with a member; its General space has the Lounge chat channel (E05-S01). */
    @BeforeEach
    void aClubWithItsLounge() throws Exception {
        clubId = clubs.requestCreation(new Actor(founder, false),
            new CreateClubCommand("Go " + TestRequests.suffix(), null, null, "Games", List.of(), pt.vclubroom.club.api.JoinPolicy.OPEN)).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), clubId);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(clubId, founder));
        tx.executeWithoutResult(s -> clubRepository.findById(clubId).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        send(post("/api/clubs/{id}/join", clubId), member, "{}").andExpect(status().isCreated());
        String spaces = mvc.perform(get("/api/clubs/{id}/spaces", clubId).with(user(founder, false)))
            .andReturn().getResponse().getContentAsString();
        lounge = JsonPath.<List<String>>read(spaces, "$[0].channels[?(@.type == 'CHAT')].id").getFirst();
    }

    private ResultActions send(MockHttpServletRequestBuilder request, UUID as, String json) throws Exception {
        return mvc.perform(request.with(user(as, false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private ResultActions say(UUID as, String body, UUID nonce) throws Exception {
        return send(post("/api/channels/{id}/messages", lounge), as, "{\"body\":\"" + body + "\",\"clientNonce\":\"" + nonce + "\"}");
    }

    private long idOf(ResultActions result) throws Exception {
        return ((Number) JsonPath.read(result.andReturn().getResponse().getContentAsString(), "$.id")).longValue();
    }

    /** #1522 (NIT): one message sent several times at once (a double tap, a retry racing the first): one message, no 500. */
    @Test
    void oneMessageSentSeveralTimesAtOnceIsOneMessage() throws Exception {
        UUID nonce = UUID.randomUUID();
        var pool = java.util.concurrent.Executors.newFixedThreadPool(6);
        try {
            var start = new java.util.concurrent.CountDownLatch(1);
            List<java.util.concurrent.Future<org.springframework.mock.web.MockHttpServletResponse>> sends = new java.util.ArrayList<>();
            for (int i = 0; i < 6; i++) {
                sends.add(pool.submit(() -> {
                    start.await();
                    return say(member, "once", nonce).andReturn().getResponse();
                }));
            }
            start.countDown();
            java.util.Set<Object> ids = new java.util.HashSet<>();
            for (var send : sends) {
                var response = send.get(30, java.util.concurrent.TimeUnit.SECONDS);
                org.assertj.core.api.Assertions.assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(201);
                ids.add(JsonPath.read(response.getContentAsString(), "$.id"));
            }
            org.assertj.core.api.Assertions.assertThat(ids).hasSize(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void historyComesOldestFirstPageByPageAndRetriesNeverDuplicate() throws Exception {
        UUID nonce = UUID.randomUUID();
        long first = idOf(say(founder, "hi", nonce).andExpect(status().isCreated()));
        say(member, "hello", UUID.randomUUID()).andExpect(status().isCreated());
        say(founder, "ready?", UUID.randomUUID()).andExpect(status().isCreated());
        say(founder, "hi", nonce)                                                       // the same send, retried
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.id").value(first));

        String page = mvc.perform(get("/api/channels/{id}/messages", lounge).param("limit", "2").with(user(stranger, false)))
            .andExpect(status().isOk())                                                  // a PUBLIC space: readable
            .andExpect(jsonPath("$.items[*].body", contains("hello", "ready?")))
            .andExpect(jsonPath("$.nextBefore").value(notNullValue()))
            .andReturn().getResponse().getContentAsString();
        mvc.perform(get("/api/channels/{id}/messages", lounge).param("limit", "2")
                .param("before", String.valueOf(((Number) JsonPath.read(page, "$.nextBefore")).longValue())).with(user(stranger, false)))
            .andExpect(jsonPath("$.items[*].body", contains("hi")))
            .andExpect(jsonPath("$.nextBefore").value(nullValue()));
    }

    @Test
    void onlyWritersSendAndMessagesNeedText() throws Exception {
        say(stranger, "let me in", UUID.randomUUID())
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CHANNEL_WRITE_DENIED"));
        say(member, "  ", UUID.randomUUID())
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("EMPTY_MESSAGE"));
        send(post("/api/channels/{id}/messages", lounge), member, "{\"body\":\"no nonce\"}").andExpect(status().isBadRequest());
    }

    /** E40-S01: only people who may write in the channel can say they're typing (pushes: ConversationIntegrationTests). */
    @Test
    void onlyWritersSayTheyreTyping() throws Exception {
        send(post("/api/channels/{id}/typing", lounge), member, "{}").andExpect(status().isNoContent());
        send(post("/api/channels/{id}/typing", lounge), stranger, "{}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CHANNEL_WRITE_DENIED"));
    }

    @Test
    void authorsEditTheirOwnAndModeratorsDelete() throws Exception {
        long mine = idOf(say(member, "gg", UUID.randomUUID()));
        long theirs = idOf(say(founder, "rematch?", UUID.randomUUID()));

        send(patch("/api/messages/{id}", mine), member, "{\"body\":\"good game\"}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.body").value("good game")).andExpect(jsonPath("$.editedAt").value(notNullValue()));
        send(patch("/api/messages/{id}", theirs), member, "{\"body\":\"no\"}")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("CANNOT_EDIT"));
        send(delete("/api/messages/{id}", theirs), member, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CANNOT_DELETE"));
        send(delete("/api/messages/{id}", mine), founder, "")                             // the owner moderates
            .andExpect(status().isOk()).andExpect(jsonPath("$.deleted").value(true)).andExpect(jsonPath("$.body").value(nullValue()));
    }

    @Test
    void earlierErasAreReadOnlyAndArchivedClubsTooForSending() throws Exception {
        long old = idOf(say(member, "era one", UUID.randomUUID()));
        jdbc.update("update club.clubs set current_era = current_era + 1 where id = ?", clubId);   // as after a revival

        send(patch("/api/messages/{id}", old), member, "{\"body\":\"edited later\"}")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("HISTORY_READ_ONLY"));
        mvc.perform(get("/api/channels/{id}/messages", lounge).param("era", "1").with(user(member, false)))
            .andExpect(jsonPath("$.items[*].body", contains("era one")));
        jdbc.update("update club.clubs set current_era = current_era - 1 where id = ?", clubId);
        clubs.archive(new Actor(UUID.randomUUID(), true), clubId, "Done");
        say(member, "anyone?", UUID.randomUUID())
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CHANNEL_WRITE_DENIED"));
    }

    /** E34-S04: "Busy now": channels with activity in the last hour, busiest first; a quiet club has none. */
    @Test
    void busyNowListsLivelyChannelsBusiestFirst() throws Exception {
        mvc.perform(get("/api/clubs/{id}/busy", clubId).with(user(member, false))).andExpect(jsonPath("$", hasSize(0)));
        String spaces = mvc.perform(get("/api/clubs/{id}/spaces", clubId).with(user(founder, false))).andReturn().getResponse().getContentAsString();
        String forum = JsonPath.<List<String>>read(spaces, "$[0].channels[?(@.type == 'FORUM')].id").getFirst();
        send(post("/api/channels/{id}/posts", forum), founder, "{\"title\":\"Welcome\",\"body\":\"Hi all\"}").andExpect(status().isCreated());
        say(founder, "hi", UUID.randomUUID()).andExpect(status().isCreated());
        say(member, "hello", UUID.randomUUID()).andExpect(status().isCreated());
        say(member, "ready?", UUID.randomUUID()).andExpect(status().isCreated());

        mvc.perform(get("/api/clubs/{id}/busy", clubId).with(user(stranger, false)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$", hasSize(2)))
            .andExpect(jsonPath("$[0].channelId").value(lounge))                       // two people beat one
            .andExpect(jsonPath("$[0].kind").value("CHAT"))
            .andExpect(jsonPath("$[0].messagesLastHour").value(3))
            .andExpect(jsonPath("$[0].peopleLastHour").value(2))
            .andExpect(jsonPath("$[0].spaceSlug").isNotEmpty())
            .andExpect(jsonPath("$[1].channelId").value(forum))
            .andExpect(jsonPath("$[1].messagesLastHour").value(1));
    }

    @Autowired
    pt.vclubroom.identity.persistence.UserRepository userRepository;

    @org.springframework.test.context.bean.override.mockito.MockitoSpyBean
    pt.vclubroom.realtime.api.RealtimePublisher realtime;

    @Autowired
    tools.jackson.databind.ObjectMapper topicJson;

    private UUID realMember(String name) throws Exception {
        String login = "chat-" + TestRequests.suffix();
        UUID id = userRepository.save(pt.vclubroom.identity.domain.User.createLocal(login, name, login + "@example.test", "{noop}x",
            pt.vclubroom.identity.api.PlatformRole.USER, Instant.now())).id();
        send(post("/api/clubs/{id}/join", clubId), id, "{}").andExpect(status().isCreated());
        return id;
    }

    private ResultActions sayReplying(UUID as, String body, long replyToId) throws Exception {
        return send(post("/api/channels/{id}/messages", lounge), as,
            "{\"body\":\"" + body + "\",\"clientNonce\":\"" + UUID.randomUUID() + "\",\"replyToId\":" + replyToId + "}");
    }

    /** E58: a reply quotes a message of the same channel; anything else is REPLY_NOT_FOUND. */
    @Test
    void repliesQuoteAMessageOfTheSameChannel() throws Exception {
        long question = idOf(say(founder, "pizza tonight?", UUID.randomUUID()));
        sayReplying(member, "yes!", question).andExpect(status().isCreated())
            .andExpect(jsonPath("$.replyTo.id").value(question))
            .andExpect(jsonPath("$.replyTo.body").value("pizza tonight?"))
            .andExpect(jsonPath("$.replyTo.deleted").value(false))
            .andExpect(jsonPath("$.reactionCounts").isEmpty())
            .andExpect(jsonPath("$.myReactions").isEmpty());
        sayReplying(member, "to nothing", Long.MAX_VALUE)
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REPLY_NOT_FOUND"));

        String spaces = mvc.perform(get("/api/clubs/{id}/spaces", clubId).with(user(founder, false))).andReturn().getResponse().getContentAsString();
        String forum = JsonPath.<List<String>>read(spaces, "$[0].channels[?(@.type == 'FORUM')].id").getFirst();
        jdbc.update("""
            insert into chat.messages (channel_id, space_id, club_id, author_id, era, body, client_nonce, created_at)
            select ?::uuid, space_id, club_id, author_id, era, 'elsewhere', gen_random_uuid(), now() from chat.messages where id = ?""",
            forum, question);                                                             // a message of another channel
        long elsewhere = jdbc.queryForObject("select max(id) from chat.messages where body = 'elsewhere'", Long.class);
        sayReplying(member, "x", elsewhere).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REPLY_NOT_FOUND"));

        long gone = idOf(say(founder, "oops", UUID.randomUUID()));
        send(delete("/api/messages/{id}", gone), founder, "").andExpect(status().isOk());
        sayReplying(member, "x", gone).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REPLY_NOT_FOUND"));
        send(delete("/api/messages/{id}", question), founder, "").andExpect(status().isOk());   // the quote then says so
        mvc.perform(get("/api/channels/{id}/messages", lounge).with(user(member, false)))
            .andExpect(jsonPath("$.items[?(@.body == 'yes!')].replyTo.deleted").value(contains(true)))
            .andExpect(jsonPath("$.items[?(@.body == 'yes!')].replyTo.body").value(contains(nullValue())));
    }

    /**
     * E58: reactions by people who may write, live with the new counts; each caller's copy leaves out people across a
     * block and lists their own; never in an earlier era, never with something that isn't one emoji.
     */
    @Test
    void writersReactAndCountsLeaveOutPeopleAcrossABlock() throws Exception {
        UUID ana = realMember("Ana Chat");
        UUID cy = realMember("Cy Chat");
        long message = idOf(say(founder, "we won!", UUID.randomUUID()));

        send(put("/api/messages/{id}/reactions/{e}", message, "🎉"), ana, "").andExpect(status().isOk())
            .andExpect(jsonPath("$.reactionCounts['🎉']").value(1)).andExpect(jsonPath("$.myReactions[0]").value("🎉"));
        send(put("/api/messages/{id}/reactions/{e}", message, "🎉"), cy, "")
            .andExpect(jsonPath("$.reactionCounts['🎉']").value(2));
        send(put("/api/messages/{id}/reactions/{e}", message, "🎉"), cy, "")                      // idempotent
            .andExpect(jsonPath("$.reactionCounts['🎉']").value(2));
        // #1688: the channel hears the shared copy (each reader refetches its counts), and no copy carries reactions
        org.mockito.Mockito.verify(realtime, org.mockito.Mockito.atLeastOnce()).toTopic(
            org.mockito.ArgumentMatchers.eq("/topic/channels/" + lounge + "/messages"), org.mockito.ArgumentMatchers.eq("message.reactions"),
            org.mockito.ArgumentMatchers.argThat(v -> {
                tools.jackson.databind.JsonNode pushed = topicJson.valueToTree(v);
                return pushed.get("id").asLong() == message && pushed.get("channelId").asString().equals(String.valueOf(lounge))
                    && pushed.get("body").asString().equals("we won!")
                    && !pushed.has("reactionCounts") && !pushed.has("myReactions");
            }));
        org.mockito.Mockito.verify(realtime, org.mockito.Mockito.never()).toTopic(
            org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString(),
            org.mockito.ArgumentMatchers.argThat(v -> v instanceof pt.vclubroom.chat.application.ChatMessageView));
        mvc.perform(get("/api/messages/{id}", message).with(user(cy, false)))                     // the refetch: mine stays mine
            .andExpect(status().isOk()).andExpect(jsonPath("$.reactionCounts['🎉']").value(2))
            .andExpect(jsonPath("$.myReactions[0]").value("🎉"));
        mvc.perform(get("/api/messages/{id}", Long.MAX_VALUE).with(user(ana, false)))
            .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("MESSAGE_NOT_FOUND"));

        send(put("/api/messages/{id}/reactions/{e}", message, "🎉"), stranger, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CHANNEL_WRITE_DENIED"));
        send(put("/api/messages/{id}/reactions/{e}", message, "not an emoji"), ana, "")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REACTION_INVALID"));
        send(put("/api/messages/{id}/reactions/{e}", message, ":no_such_emoji:"), ana, "")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REACTION_INVALID"));

        send(put("/api/me/blocks/{id}", cy), ana, "").andExpect(status().isNoContent());     // Cy's reaction hides for Ana
        mvc.perform(get("/api/channels/{id}/messages", lounge).with(user(ana, false)))
            .andExpect(jsonPath("$.items[?(@.id == " + message + ")].reactionCounts['🎉']").value(contains(1)))
            .andExpect(jsonPath("$.items[?(@.id == " + message + ")].myReactions[0]").value(contains("🎉")));
        mvc.perform(get("/api/messages/{id}", message).with(user(ana, false)))                    // #1688: as history, both ways
            .andExpect(jsonPath("$.reactionCounts['🎉']").value(1));
        mvc.perform(get("/api/messages/{id}", message).with(user(cy, false)))
            .andExpect(jsonPath("$.reactionCounts['🎉']").value(1));
        mvc.perform(get("/api/channels/{id}/messages", lounge).with(user(member, false)))
            .andExpect(jsonPath("$.items[?(@.id == " + message + ")].reactionCounts['🎉']").value(contains(2)))
            .andExpect(jsonPath("$.items[?(@.id == " + message + ")].myReactions").value(contains(org.hamcrest.Matchers.empty())));
        send(delete("/api/messages/{id}/reactions/{e}", message, "🎉"), ana, "").andExpect(status().isOk())
            .andExpect(jsonPath("$.myReactions").isEmpty());

        jdbc.update("update club.clubs set current_era = current_era + 1 where id = ?", clubId);   // as after a revival
        send(put("/api/messages/{id}/reactions/{e}", message, "🎉"), ana, "")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("HISTORY_READ_ONLY"));
        jdbc.update("update club.clubs set current_era = current_era - 1 where id = ?", clubId);
    }
}
