package pt.vclubroom.community;

import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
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
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/** Community moderation (E32-S03): appointing moderators, removing content, the author told, community reports. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ModerationIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    private final UUID admin = UUID.randomUUID();

    private User person(String name) {
        String login = "md-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private ResultActions as(UUID who, boolean isAdmin, MockHttpServletRequestBuilder request, String json) throws Exception {
        return mvc.perform(request.with(user(who, isAdmin)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private String topic(String slug) throws Exception {
        String topics = mvc.perform(get("/api/community/topics").with(user(admin, true))).andReturn().getResponse().getContentAsString();
        return JsonPath.<List<String>>read(topics, "$[?(@.slug == '" + slug + "')].id").getFirst();
    }

    @Test
    void adminsAppointModeratorsWhoRemovePostsAndTheAuthorIsTold() throws Exception {
        User mod = person("Mia Moderator");
        User ana = person("Ana");
        User rui = person("Rui");
        as(rui.id(), false, put("/api/admin/community/moderators/{login}", mod.login()), "").andExpect(status().isForbidden());
        as(admin, true, put("/api/admin/community/moderators/{login}", mod.login()), "")
            .andExpect(status().isOk()).andExpect(jsonPath("$.person.id").value(mod.id().toString()));
        mvc.perform(get("/api/admin/community/moderators").with(user(admin, true))).andExpect(jsonPath("$[*].person.login", hasItem(mod.login())));
        mvc.perform(get("/api/community/moderation").with(user(mod.id(), false))).andExpect(jsonPath("$.moderator").value(true));
        mvc.perform(get("/api/community/moderation").with(user(rui.id(), false))).andExpect(jsonPath("$.moderator").value(false));

        String text = "Buy cheap things " + TestRequests.suffix();
        String postId = JsonPath.read(as(ana.id(), false, post("/api/community/posts"), "{\"topicId\":\"" + topic("general") + "\",\"body\":\"" + text + "\"}")
            .andReturn().getResponse().getContentAsString(), "$.id");
        as(rui.id(), false, post("/api/community/posts/{id}/remove", postId), "").andExpect(status().isForbidden());
        as(mod.id(), false, post("/api/community/posts/{id}/remove", postId), "").andExpect(status().isNoContent());

        mvc.perform(get("/api/community/posts").with(user(rui.id(), false))).andExpect(jsonPath("$.items[*].id", not(hasItem(postId))));
        mvc.perform(get("/api/community/posts/{id}", postId).with(user(rui.id(), false))).andExpect(status().isNotFound());
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> mvc.perform(get("/api/notifications").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items[?(@.type == 'COMMUNITY_CONTENT_REMOVED')].title", hasItem("A moderator removed your post in General"))));

        // #1215 (MO-9): an admin's post goes to the admins, not a moderator's Remove.
        String adminLogin = "md-" + TestRequests.suffix();
        User boss = users.save(User.createLocal(adminLogin, "Bea Admin", adminLogin + "@example.test", "{noop}x", PlatformRole.ADMIN, Instant.now()));
        String bossPost = JsonPath.read(as(boss.id(), true, post("/api/community/posts"), "{\"topicId\":\"" + topic("general") + "\",\"body\":\"Hello\"}")
            .andReturn().getResponse().getContentAsString(), "$.id");
        as(mod.id(), false, post("/api/community/posts/{id}/remove", bossPost), "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CANNOT_REMOVE_ADMIN_CONTENT"));
        as(admin, true, post("/api/community/posts/{id}/remove", bossPost), "").andExpect(status().isNoContent());

        as(admin, true, delete("/api/admin/community/moderators/{id}", mod.id()), "").andExpect(status().isNoContent());
        mvc.perform(get("/api/community/moderation").with(user(mod.id(), false))).andExpect(jsonPath("$.moderator").value(false));
    }

    @Test
    void communityReportsGoToModeratorsNotTheAdminPeopleQueue() throws Exception {
        User ana = person("Ana");
        User rui = person("Rui");
        String postId = JsonPath.read(as(ana.id(), false, post("/api/community/posts"),
            "{\"topicId\":\"" + topic("help") + "\",\"body\":\"Rude post " + TestRequests.suffix() + "\"}").andReturn().getResponse().getContentAsString(), "$.id");
        String message = as(ana.id(), false, post("/api/community/topics/{slug}/messages", "help"), "{\"body\":\"rude message\"}")
            .andReturn().getResponse().getContentAsString();
        Number messageId = JsonPath.read(message, "$.id");

        as(rui.id(), false, post("/api/reports"), "{\"targetType\":\"COMMUNITY_POST\",\"targetId\":\"" + postId + "\",\"reason\":\"HARASSMENT\"}")
            .andExpect(status().isCreated());
        as(rui.id(), false, post("/api/reports"), "{\"targetType\":\"ROOM_MESSAGE\",\"targetId\":\"" + messageId + "\",\"reason\":\"SPAM\"}")
            .andExpect(status().isCreated());

        mvc.perform(get("/api/community/reports").with(user(rui.id(), false))).andExpect(status().isForbidden());
        String queue = mvc.perform(get("/api/community/reports").with(user(admin, true)))
            .andExpect(jsonPath("$[?(@.targetId == '" + postId + "')].link", hasItem("/community/posts/" + postId)))
            .andExpect(jsonPath("$[?(@.targetId == '" + messageId + "')].excerpt", hasItem("rude message")))
            .andReturn().getResponse().getContentAsString();
        mvc.perform(get("/api/admin/reports").with(user(admin, true))).andExpect(jsonPath("$[*].targetId", not(hasItem(postId))));

        as(admin, true, post("/api/community/messages/{id}/remove", messageId), "").andExpect(status().isNoContent());
        mvc.perform(get("/api/community/topics/{slug}/messages", "help").with(user(rui.id(), false)))
            .andExpect(jsonPath("$.items[?(@.id == " + messageId + ")].hidden").value(hasItem(true)))
            .andExpect(jsonPath("$.items[*].body", not(hasItem("rude message"))));
        String reportId = JsonPath.<List<String>>read(queue, "$[?(@.targetId == '" + messageId + "')].id").getFirst();
        as(admin, true, post("/api/reports/{id}/handled", reportId), "").andExpect(status().is2xxSuccessful());
    }

    /** #1531: removing a message its author deleted already removes and tells nothing; its open reports are decided. */
    @Test
    void removingWhatItsAuthorDeletedSaysSoAndClosesItsReports() throws Exception {
        User ana = person("Ana Deleted");
        User rui = person("Rui");
        Number messageId = JsonPath.read(as(ana.id(), false, post("/api/community/topics/{slug}/messages", "help"),
            "{\"body\":\"gone soon\"}").andReturn().getResponse().getContentAsString(), "$.id");
        String report = as(rui.id(), false, post("/api/reports"),
            "{\"targetType\":\"ROOM_MESSAGE\",\"targetId\":\"" + messageId + "\",\"reason\":\"SPAM\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        as(ana.id(), false, delete("/api/community/messages/{id}", messageId), "").andExpect(status().is2xxSuccessful());

        as(admin, true, post("/api/community/messages/{id}/remove", messageId), "").andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("ALREADY_DELETED"))
            .andExpect(jsonPath("$.detail").value("Ana Deleted already deleted this, so there's nothing to remove."));
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() ->
            mvc.perform(get("/api/community/reports").with(user(admin, true)))
                .andExpect(jsonPath("$[*].targetId", not(hasItem(messageId.toString())))));
        mvc.perform(get("/api/notifications").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items[*].type", not(hasItem("COMMUNITY_CONTENT_REMOVED"))));
    }
}
