package pt.vclubroom.social;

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

/** Followers (E32-S07): following anyone, counts, blocks, and the Community tab's Following filter. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class FollowIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    private User person(String name) {
        String login = "fo-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private ResultActions as(User who, MockHttpServletRequestBuilder request, String json) throws Exception {
        return mvc.perform(request.with(user(who.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Test
    void anyoneFollowsAnyoneOnceAndCountsShowIt() throws Exception {
        User ana = person("Ana");
        User rui = person("Rui");
        as(ana, put("/api/users/{id}/follow", rui.id()), "").andExpect(jsonPath("$.followers").value(1))
            .andExpect(jsonPath("$.followedByMe").value(true));
        as(ana, put("/api/users/{id}/follow", rui.id()), "").andExpect(jsonPath("$.followers").value(1));       // again: still one
        mvc.perform(get("/api/users/{id}/follow", ana.id()).with(user(rui.id(), false)))
            .andExpect(jsonPath("$.following").value(1)).andExpect(jsonPath("$.followedByMe").value(false));
        as(ana, put("/api/users/{id}/follow", ana.id()), "").andExpect(jsonPath("$.code").value("CANNOT_FOLLOW_YOURSELF"));
        as(ana, delete("/api/users/{id}/follow", rui.id()), "").andExpect(jsonPath("$.followers").value(0));
    }

    @Test
    void blocksEndFollowsBothWaysAndPreventNewOnes() throws Exception {
        User ana = person("Ana");
        User rui = person("Rui");
        as(ana, put("/api/users/{id}/follow", rui.id()), "").andExpect(status().isOk());
        as(rui, put("/api/users/{id}/follow", ana.id()), "").andExpect(status().isOk());
        as(rui, put("/api/me/blocks/{id}", ana.id()), "").andExpect(status().isNoContent());
        org.awaitility.Awaitility.await().atMost(Duration.ofSeconds(10)).untilAsserted(() ->
            mvc.perform(get("/api/users/{id}/follow", ana.id()).with(user(rui.id(), false)))
                .andExpect(jsonPath("$.followers").value(0)).andExpect(jsonPath("$.following").value(0)));
        // #1630 (PF-1): to Ana, whom Rui blocked, his profile isn't available, its counts included
        as(ana, get("/api/users/{id}/follow", rui.id()), "").andExpect(status().isNotFound());
        as(ana, put("/api/users/{id}/follow", rui.id()), "").andExpect(status().isNotFound());
    }

    @Test
    void theCommunityFollowingFilterShowsOnlyPeopleIFollow() throws Exception {
        User me = person("Me");
        User followed = person("Followed");
        User other = person("Other");
        String topics = mvc.perform(get("/api/community/topics").with(user(me.id(), false))).andReturn().getResponse().getContentAsString();
        String general = JsonPath.<List<String>>read(topics, "$[?(@.slug == 'general')].id").getFirst();
        String fromFollowed = "followed " + TestRequests.suffix();
        String fromOther = "other " + TestRequests.suffix();
        as(followed, post("/api/community/posts"), "{\"topicId\":\"" + general + "\",\"body\":\"" + fromFollowed + "\"}").andExpect(status().isCreated());
        as(other, post("/api/community/posts"), "{\"topicId\":\"" + general + "\",\"body\":\"" + fromOther + "\"}").andExpect(status().isCreated());
        as(me, put("/api/users/{id}/follow", followed.id()), "").andExpect(status().isOk());
        mvc.perform(get("/api/community/posts").param("following", "true").with(user(me.id(), false)))
            .andExpect(jsonPath("$.items[*].body", hasItem(fromFollowed)))
            .andExpect(jsonPath("$.items[*].body", not(hasItem(fromOther))));
    }
}
