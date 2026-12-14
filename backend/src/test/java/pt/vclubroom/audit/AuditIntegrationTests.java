package pt.vclubroom.audit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.time.Instant;
import java.util.List;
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
import pt.vclubroom.audit.application.AuditService;
import pt.vclubroom.club.application.ClubService;
import pt.vclubroom.club.application.CreateClubCommand;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.security.Actor;

/** The audit log (E35): admin actions recorded with who, what and to what; filters; admins only; atomic; pruned. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class AuditIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    ClubService clubs;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    AuditService audit;

    private final UUID admin = UUID.randomUUID();

    private User person(String name) {
        String login = "au-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private ResultActions asAdmin(MockHttpServletRequestBuilder request, String json) throws Exception {
        return mvc.perform(request.with(user(admin, true)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Test
    void adminActionsAreRecordedAndFiltered() throws Exception {
        User founder = person("Founder");
        User ana = person("Ana");
        String name = "Audited " + TestRequests.suffix();
        UUID clubId = clubs.requestCreation(new Actor(founder.id(), false), new CreateClubCommand(name, null, null, "Games", List.of())).id();

        asAdmin(post("/api/admin/clubs/{id}/approve", clubId), "").andExpect(status().isOk());
        asAdmin(post("/api/admin/clubs/{id}/approve", clubId), "").andExpect(status().is4xxClientError());   // fails: no second entry
        asAdmin(delete("/api/admin/users/{id}/tokens", ana.id()), "{\"reason\":\"Leaked token\"}")   // #496: the body
            .andExpect(status().isNoContent());
        String topic = com.jayway.jsonpath.JsonPath.read(asAdmin(post("/api/admin/community/topics"),
            "{\"name\":\"Audit " + TestRequests.suffix() + "\"}").andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        asAdmin(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/admin/community/topics/{id}", topic),
            "{\"archived\":true}").andExpect(status().isOk());                   // leave the shared topic list as it was
        asAdmin(put("/api/admin/community/moderators/{login}", ana.login()), "").andExpect(status().isOk());
        asAdmin(post("/api/admin/clubs/{id}/archive", clubId), "{\"reason\":\"Inactive\"}").andExpect(status().isOk());

        mvc.perform(get("/api/admin/audit").param("actor", admin.toString()).with(user(admin, true)))
            .andExpect(jsonPath("$.items[*].action", hasItem("CLUB_APPROVED")))
            .andExpect(jsonPath("$.items[*].action", hasItem("USER_TOKENS_REVOKED")))
            .andExpect(jsonPath("$.items[*].action", hasItem("COMMUNITY_TOPIC_CREATED")))
            .andExpect(jsonPath("$.items[*].action", hasItem("COMMUNITY_MODERATOR_APPOINTED")))
            .andExpect(jsonPath("$.items[0].action").value("CLUB_ARCHIVED"))                      // newest first
            .andExpect(jsonPath("$.items[0].targetLabel").value(name))
            .andExpect(jsonPath("$.items[0].details.reason").value("Inactive"))
            .andExpect(jsonPath("$.items[0].actorId").value(admin.toString()));
        mvc.perform(get("/api/admin/audit").param("actor", admin.toString()).param("action", "CLUB_APPROVED").with(user(admin, true)))
            .andExpect(jsonPath("$.items", hasSize(1)))
            .andExpect(jsonPath("$.items[0].targetId").value(clubId.toString()));
        mvc.perform(get("/api/admin/audit").param("actor", admin.toString()).param("action", "USER_TOKENS_REVOKED").with(user(admin, true)))
            .andExpect(jsonPath("$.items[0].targetLabel").value(ana.login()));
        mvc.perform(get("/api/admin/audit/actions").with(user(admin, true))).andExpect(jsonPath("$", hasItem("CLUB_ARCHIVED")));
        // U-21: a reason is required and kept; one person's entries; every admin in the filter.
        asAdmin(delete("/api/admin/users/{id}/tokens", ana.id()), "").andExpect(jsonPath("$.code").value("REASON_REQUIRED"));
        mvc.perform(get("/api/admin/audit").param("target", ana.id().toString()).with(user(admin, true)))
            .andExpect(jsonPath("$.items[*].targetId", org.hamcrest.Matchers.everyItem(org.hamcrest.Matchers.is(ana.id().toString()))))
            .andExpect(jsonPath("$.items[?(@.action == 'USER_TOKENS_REVOKED')].details.reason", hasItem("Leaked token")));
        mvc.perform(get("/api/admin/audit/actors").with(user(admin, true))).andExpect(jsonPath("$", hasItem(admin.toString())));
        mvc.perform(get("/api/admin/audit").with(user(ana.id(), false))).andExpect(status().isForbidden());
    }

    @Test
    void entriesOlderThanAYearArePruned() {
        UUID actor = UUID.randomUUID();
        jdbc.update("""
            insert into audit.entries (id, at, actor_id, action, target_type, target_id) values
            (gen_random_uuid(), now() - interval '400 days', ?, 'OLD', 'CLUB', 'x'),
            (gen_random_uuid(), now() - interval '10 days', ?, 'RECENT', 'CLUB', 'y')""", actor, actor);
        audit.prune();
        assertThat(jdbc.queryForList("select action from audit.entries where actor_id = ?", String.class, actor)).containsExactly("RECENT");
    }
}
