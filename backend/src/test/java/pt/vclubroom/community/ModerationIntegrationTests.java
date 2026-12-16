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

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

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

    /**
     * #1531: removing a message its author deleted already removes and tells nothing; its open reports are decided by
     * Rust (#1773: moderation::removals::content_removed, HANDLED), which this hands them to.
     */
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
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject("""
                select payload ->> 'what' from outbox.messages where target = 'rust' and kind = 'moderation.content_removed'
                and payload ->> 'targetType' = 'ROOM_MESSAGE' and payload ->> 'targetId' = ? and (payload ->> 'by')::uuid = ?""",
            String.class, messageId.toString(), admin)).isEqualTo("HANDLED");
        mvc.perform(get("/api/notifications").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items[*].type", not(hasItem("COMMUNITY_CONTENT_REMOVED"))));
    }

    /** #1080 (MO-3a, MO-14): why is kept and told; the remover's Undo takes it back; after it, only admins, with a reason. */
    @Test
    void theRemoverUndoesAndAdminsRestoreRoomMessagesWithAReason() throws Exception {
        User mod = person("Mia Undo");
        User leo = person("Leo Mod");
        User ana = person("Ana Restored");
        for (User m : List.of(mod, leo)) {
            as(admin, true, put("/api/admin/community/moderators/{login}", m.login()), "").andExpect(status().isOk());
        }
        Number id = JsonPath.read(as(ana.id(), false, post("/api/community/topics/{slug}/messages", "help"), "{\"body\":\"oops\"}")
            .andReturn().getResponse().getContentAsString(), "$.id");
        as(mod.id(), false, post("/api/community/messages/{id}/remove", id), "{\"reason\":\"" + "r".repeat(121) + "\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REMOVAL_REASON_TOO_LONG"));
        as(mod.id(), false, post("/api/community/messages/{id}/remove", id), "{\"reason\":\"Spam\",\"note\":\"Links again\"}")
            .andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select hidden_reason || '|' || hidden_note from community.room_messages where id = ?", String.class, id.longValue()))
            .isEqualTo("Spam|Links again");
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> mvc.perform(get("/api/notifications").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items[?(@.type == 'COMMUNITY_CONTENT_REMOVED')].body", hasItem(
                "Reason: Spam.\nTheir note: “Links again”\nWhat you posted: oops\nThink this was a mistake? Tell us in Help & feedback."))));

        // the remover's Undo: no reason; the unread removal notice goes, nothing new is said
        as(mod.id(), false, post("/api/community/messages/{id}/restore", id), "").andExpect(status().isNoContent());
        // #1773: and Rust reopens the reports the removal closed, named by the removal's stored time
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject("""
                select count(*) from outbox.messages m join community.room_messages r on r.id = ?
                where m.target = 'rust' and m.kind = 'moderation.content_restored' and m.payload ->> 'targetId' = r.id::text
                and (m.payload ->> 'by')::uuid = ?""", Integer.class, id.longValue(), mod.id())).isEqualTo(1);
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> mvc.perform(get("/api/notifications").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items[*].type", not(hasItem("COMMUNITY_CONTENT_REMOVED")))));
        mvc.perform(get("/api/notifications").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items[*].type", not(hasItem("COMMUNITY_CONTENT_RESTORED"))));
        mvc.perform(get("/api/community/topics/{slug}/messages", "help").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items[?(@.id == " + id + ")].body", hasItem("oops")));
        as(admin, true, post("/api/community/messages/{id}/restore", id), "{\"reason\":\"x\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("NOT_REMOVED"));

        // removed again, past the Undo: moderators can't, an admin can with a reason
        as(mod.id(), false, post("/api/community/messages/{id}/remove", id), "").andExpect(status().isNoContent());
        jdbc.update("update community.room_messages set hidden_at = hidden_at - interval '1 minute' where id = ?", id.longValue());
        as(mod.id(), false, post("/api/community/messages/{id}/restore", id), "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("NOT_AN_ADMIN"));
        as(leo.id(), false, post("/api/community/messages/{id}/restore", id), "{\"reason\":\"x\"}").andExpect(status().isForbidden());
        as(admin, true, post("/api/community/messages/{id}/restore", id), "")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_REQUIRED"));
        as(admin, true, post("/api/community/messages/{id}/restore", id), "{\"reason\":\"Removed by mistake\"}")
            .andExpect(status().isNoContent());
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> mvc.perform(get("/api/notifications").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items[?(@.type == 'COMMUNITY_CONTENT_RESTORED')].body", hasItem("A moderator restored it."))));
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForList(
            "select details ->> 'reason' from audit.entries where action = 'ROOM_MESSAGE_RESTORED' and target_id = ? order by at",
            String.class, id.toString())).containsExactly(null, "Removed by mistake");
    }
}
