package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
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
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * #1630 (PF-1, NX-3; the code review): every by-id profile route answers a missing person, one merged into another
 * account and one who blocked me exactly alike, so a block can't be probed by comparing routes; across a block, either
 * way, there's no friendship.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ProfileAccessIntegrationTests {

    private static final List<String> ROUTES =
        List.of("/api/users/{id}", "/api/users/{id}/follow", "/api/users/{id}/followers", "/api/users/{id}/following");
    // The look isn't here: it asks no ProfileAccess (U-152 A, #677), a missing person's look is empty, as before #1630.

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    JdbcTemplate jdbc;

    private final ObjectMapper json = new ObjectMapper();

    private User person(String name) {
        String login = "pa-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    /** The answer without `instance`, the path asked: the only part that may differ. */
    private ObjectNode answer(String route, UUID id, User as) throws Exception {
        String body = mvc.perform(get(route, id).with(user(as.id(), false))).andExpect(status().isNotFound())
            .andReturn().getResponse().getContentAsString();
        ObjectNode node = (ObjectNode) json.readTree(body);
        node.remove("instance");
        return node;
    }

    @Test
    void missingAndMergedAwayAnswerAlikeOnEveryRouteAndABlockDoesNot() throws Exception {
        User ana = person("Ana");
        User rui = person("Rui");
        User old = person("Old Ana");
        jdbc.update("update identity.users set merged_into = ? where id = ?", ana.id(), old.id());
        mvc.perform(put("/api/me/blocks/{id}", rui.id()).with(user(ana.id(), false)).with(xsrf(mvc))).andExpect(status().isNoContent());
        for (String route : ROUTES) {
            ObjectNode missing = answer(route, UUID.randomUUID(), rui);
            assertThat(missing.get("code").asString()).as(route).isEqualTo("USER_NOT_FOUND");
            assertThat(missing.get("detail").asString()).as(route).isEqualTo("This profile isn't available.");
            assertThat(answer(route, old.id(), rui)).as(route + ", merged away").isEqualTo(missing);
            // U-152 A: across a block, both still see the other's profile, either way
            mvc.perform(get(route, ana.id()).with(user(rui.id(), false)))
                .andExpect(r -> assertThat(r.getResponse().getStatus()).as(route + ", blocked by them").isNotEqualTo(404));
            mvc.perform(get(route, rui.id()).with(user(ana.id(), false)))
                .andExpect(r -> assertThat(r.getResponse().getStatus()).as(route + ", the blocker's own view").isNotEqualTo(404));
        }
    }

    @Test
    void aBlockEndsTheFriendshipAndSaysNothingMore() throws Exception {
        // U-152 A, E25-S01: the block ends any friendship (NONE both ways); nothing reads "blocked"
        User ana = person("Ana");
        User rui = person("Rui");
        mvc.perform(put("/api/me/blocks/{id}", rui.id()).with(user(ana.id(), false)).with(xsrf(mvc))).andExpect(status().isNoContent());
        mvc.perform(get("/api/users/{id}/friendship", ana.id()).with(user(rui.id(), false))).andExpect(jsonPath("$.status").value("NONE"));
        mvc.perform(get("/api/users/{id}/friendship", rui.id()).with(user(ana.id(), false))).andExpect(jsonPath("$.status").value("NONE"));
    }
}
