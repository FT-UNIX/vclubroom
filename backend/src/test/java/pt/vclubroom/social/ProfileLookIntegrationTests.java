package pt.vclubroom.social;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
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

/** The profile look (E32-S09): accent, links, banner checks, blocks, and the pinned community post. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ProfileLookIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    private User person(String name) {
        String login = "lk-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private ResultActions as(User who, MockHttpServletRequestBuilder request, String json) throws Exception {
        return mvc.perform(request.with(user(who.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Test
    void anAccentAndLinksShowToOthersAcrossABlockToo() throws Exception {          // R9V-12 (U-152 A)
        User ana = person("Ana");
        User rui = person("Rui");
        as(ana, put("/api/me/look"), "{\"accent\":\"teal\",\"links\":[{\"label\":\"GitHub\",\"url\":\"https://github.com/ana\"}]}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.accent").value("teal"));
        as(ana, put("/api/me/look"), "{\"accent\":\"coral\"}")                               // again, still without a banner
            .andExpect(status().isOk()).andExpect(jsonPath("$.accent").value("coral"));
        as(ana, put("/api/me/look"), "{\"accent\":\"teal\",\"links\":[{\"label\":\"GitHub\",\"url\":\"https://github.com/ana\"}]}")
            .andExpect(status().isOk());
        mvc.perform(get("/api/users/{id}/look", ana.id()).with(user(rui.id(), false)))
            .andExpect(jsonPath("$.accent").value("teal"))
            .andExpect(jsonPath("$.links[0].label").value("GitHub"))
            .andExpect(jsonPath("$.links[0].url").value("https://github.com/ana"));
        as(ana, put("/api/me/blocks/{id}", rui.id()), "").andExpect(status().isNoContent());
        mvc.perform(get("/api/users/{id}/look", ana.id()).with(user(rui.id(), false)))         // the profile stays whole
            .andExpect(jsonPath("$.accent").value("teal")).andExpect(jsonPath("$.links[0].label").value("GitHub"));
        mvc.perform(get("/api/users/{id}/look", rui.id()).with(user(ana.id(), false))).andExpect(status().isOk());
    }

    @Test
    void linksShowAsTheirOwnerChoseAndOtherSavesKeepTheChoice() throws Exception {             // E42-S03
        User ana = person("Ana");
        User rui = person("Rui");
        as(ana, put("/api/me/look"), "{\"links\":[{\"label\":\"GitHub\",\"url\":\"https://github.com/ana\"}]}")
            .andExpect(jsonPath("$.linkStyle").value("ICON_AND_LABEL"));                          // the default
        as(ana, put("/api/me/look"), "{\"linkStyle\":\"ICONS\",\"links\":[{\"label\":\"GitHub\",\"url\":\"https://github.com/ana\"}]}")
            .andExpect(jsonPath("$.linkStyle").value("ICONS"));
        as(ana, put("/api/me/look"), "{\"accent\":\"teal\",\"links\":[{\"label\":\"GitHub\",\"url\":\"https://github.com/ana\"}]}")
            .andExpect(jsonPath("$.linkStyle").value("ICONS"));                                    // not sent: kept
        mvc.perform(get("/api/users/{id}/look", ana.id()).with(user(rui.id(), false))).andExpect(jsonPath("$.linkStyle").value("ICONS"));
        as(ana, put("/api/me/look"), "{\"linkStyle\":\"BIG\"}").andExpect(jsonPath("$.code").value("PROFILE_LINK_STYLE_INVALID"));
    }

    @Test
    void onlyThePaletteHttpsLinksAndMyOwnUploads() throws Exception {
        User ana = person("Ana");
        as(ana, put("/api/me/look"), "{\"accent\":\"#ff0000\"}").andExpect(jsonPath("$.code").value("PROFILE_ACCENT_INVALID"));
        as(ana, put("/api/me/look"), "{\"links\":[{\"url\":\"javascript:alert(1)\"}]}").andExpect(jsonPath("$.code").value("PROFILE_LINK_INVALID"));
        as(ana, put("/api/me/look"), "{\"links\":[{\"url\":\"http://example.com\"}]}").andExpect(jsonPath("$.code").value("PROFILE_LINK_INVALID"));
        String six = "[" + String.join(",", java.util.Collections.nCopies(6, "{\"url\":\"https://example.com\"}")) + "]";
        as(ana, put("/api/me/look"), "{\"links\":" + six + "}").andExpect(jsonPath("$.code").value("PROFILE_TOO_MANY_LINKS"));
        as(ana, put("/api/me/look"), "{\"bannerMediaId\":\"" + UUID.randomUUID() + "\"}").andExpect(status().is4xxClientError());
    }

    @Test
    void aPinnedCommunityPostShowsOnTheProfile() throws Exception {
        User ana = person("Ana");
        User rui = person("Rui");
        String topics = mvc.perform(get("/api/community/topics").with(user(ana.id(), false))).andReturn().getResponse().getContentAsString();
        String general = JsonPath.<List<String>>read(topics, "$[?(@.slug == 'general')].id").getFirst();
        String mine = JsonPath.read(as(ana, post("/api/community/posts"), "{\"topicId\":\"" + general + "\",\"body\":\"Pin me\"}")
            .andReturn().getResponse().getContentAsString(), "$.id");
        String ruis = JsonPath.read(as(rui, post("/api/community/posts"), "{\"topicId\":\"" + general + "\",\"body\":\"Not yours\"}")
            .andReturn().getResponse().getContentAsString(), "$.id");

        mvc.perform(get("/api/users/{id}/pinned-community-post", ana.id()).with(user(rui.id(), false))).andExpect(status().isNoContent());
        as(ana, put("/api/me/pinned-community-post"), "{\"postId\":\"" + ruis + "\"}").andExpect(jsonPath("$.code").value("COMMUNITY_CANNOT_PIN"));
        as(ana, put("/api/me/pinned-community-post"), "{\"postId\":\"" + mine + "\"}").andExpect(status().isNoContent());
        mvc.perform(get("/api/users/{id}/pinned-community-post", ana.id()).with(user(rui.id(), false)))
            .andExpect(jsonPath("$.body").value("Pin me"));
        as(ana, put("/api/me/blocks/{id}", rui.id()), "").andExpect(status().isNoContent());     // R9V-12: across a block too
        mvc.perform(get("/api/users/{id}/pinned-community-post", ana.id()).with(user(rui.id(), false)))
            .andExpect(jsonPath("$.body").value("Pin me"));
        as(ana, put("/api/me/pinned-community-post"), "{\"postId\":null}").andExpect(status().isNoContent());
        mvc.perform(get("/api/users/{id}/pinned-community-post", ana.id()).with(user(rui.id(), false))).andExpect(status().isNoContent());
    }
}
