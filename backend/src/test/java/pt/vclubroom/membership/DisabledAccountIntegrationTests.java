package pt.vclubroom.membership;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.club.spi.ClubOwnerDirectory;
import pt.vclubroom.club.application.ClubService;
import pt.vclubroom.club.application.CreateClubCommand;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.shared.security.Actor;

/** #1215 (MO-4): disabling an account follows through to its club roles, its invite links and, when asked, its posts. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class DisabledAccountIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    ClubService clubs;

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    ClubOwnerDirectory owners;

    @Autowired
    UserRepository users;

    private final UUID admin = UUID.randomUUID();

    private User person(String name) {
        String login = "dis-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private void setStatus(UUID who, String json) throws Exception {
        mvc.perform(patch("/api/admin/users/{id}", who).with(user(admin, true)).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content(json)).andExpect(status().isOk());
    }

    @Test
    void aDisabledOwnerHoldsNothingUntilEnabledAndTheirLinksAndPostsGo() throws Exception {
        User founder = person("Fia Founder");
        UUID clubId = clubs.requestCreation(new Actor(founder.id(), false),
            new CreateClubCommand("Disabled " + TestRequests.suffix(), null, null, "Games", List.of())).id();
        clubs.approve(new Actor(admin, true), clubId);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(clubId, founder.id()));
        mvc.perform(post("/api/clubs/{id}/invite-links", clubId).with(user(founder.id(), false)).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content("{\"expiresInHours\":24,\"maxUses\":2}")).andExpect(status().isCreated());
        String topics = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/api/community/topics")
            .with(user(founder.id(), false))).andReturn().getResponse().getContentAsString();
        String general = JsonPath.<List<String>>read(topics, "$[?(@.slug == 'general')].id").getFirst();
        String postId = JsonPath.read(mvc.perform(post("/api/community/posts").with(user(founder.id(), false)).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content("{\"topicId\":\"" + general + "\",\"body\":\"Buy now\"}"))
            .andReturn().getResponse().getContentAsString(), "$.id");

        setStatus(founder.id(), "{\"status\":\"DISABLED\",\"reason\":\"Spam\",\"removePosts\":\"DAY\"}");
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> {
            assertThat(authorization.holdersOf(clubId, ClubPermission.CONTENT_MODERATE)).doesNotContain(founder.id());
            assertThat(owners.withOwner(List.of(clubId))).isEmpty();                     // AW-5: counts as ownerless
            assertThat(jdbc.queryForObject("select count(*) from membership.invite_links where club_id = ? and revoked_at is null",
                Integer.class, clubId)).isZero();
        });
        // #1773: the Community posts go in Rust (moderation::removals::account_disabled), from the bridge's row
        assertThat(jdbc.queryForObject("""
                select count(*) from outbox.messages where target = 'rust' and kind = 'identity.account_disabled'
                and (payload ->> 'userId')::uuid = ? and payload ->> 'removePostsSince' is not null""",
            Integer.class, founder.id())).isEqualTo(1);

        setStatus(founder.id(), "{\"status\":\"ACTIVE\",\"reason\":\"Cleared\"}");
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() ->
            assertThat(authorization.holdersOf(clubId, ClubPermission.CONTENT_MODERATE)).contains(founder.id()));
    }
}
