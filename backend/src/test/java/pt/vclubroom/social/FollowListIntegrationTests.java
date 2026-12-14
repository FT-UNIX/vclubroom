package pt.vclubroom.social;

import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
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

/** Followers and following lists (E42-S07) and who may see them (E42-S08). */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class FollowListIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    private User person(String name) {
        String login = "fl-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private ResultActions as(User who, MockHttpServletRequestBuilder request, String json) throws Exception {
        return mvc.perform(request.with(user(who.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Test
    void listsShowNewestFirstWithFollowsYouPagesSearchAndNoBlockedPeople() throws Exception {
        User ana = person("Ana");
        User viewer = person("Vera");
        List<User> fans = new ArrayList<>();
        for (int i = 0; i < 32; i++) {
            User fan = person(i == 31 ? "Zé Newest" : "Fan " + i);
            as(fan, put("/api/users/{id}/follow", ana.id()), "").andExpect(status().isOk());
            fans.add(fan);
        }
        as(fans.get(31), put("/api/users/{id}/follow", viewer.id()), "");                     // the newest fan follows Vera
        as(viewer, put("/api/users/{id}/follow", fans.get(30).id()), "");                     // Vera follows another

        String first = as(viewer, get("/api/users/{id}/followers", ana.id()), "")
            .andExpect(jsonPath("$.total").value(32)).andExpect(jsonPath("$.items.length()").value(30))
            .andExpect(jsonPath("$.items[0].person.displayName").value("Zé Newest"))
            .andExpect(jsonPath("$.items[0].followsMe").value(true))
            .andExpect(jsonPath("$.items[1].followedByMe").value(true))
            .andReturn().getResponse().getContentAsString();
        String next = JsonPath.read(first, "$.nextBefore");
        mvc.perform(get("/api/users/{id}/followers", ana.id()).param("before", next).with(user(viewer.id(), false)))
            .andExpect(jsonPath("$.items.length()").value(2)).andExpect(jsonPath("$.nextBefore").value(nullValue()));
        mvc.perform(get("/api/users/{id}/followers", ana.id()).param("q", "zé").with(user(viewer.id(), false)))
            .andExpect(jsonPath("$.total").value(1));
        as(fans.get(0), get("/api/users/{id}/following", fans.get(0).id()), "")
            .andExpect(jsonPath("$.items[0].person.id").value(ana.id().toString()));

        as(viewer, put("/api/me/blocks/{id}", fans.get(5).id()), "").andExpect(status().isNoContent());
        as(viewer, get("/api/users/{id}/followers", ana.id()), "").andExpect(jsonPath("$.total").value(31));
        // #1630 (PF-1) over #1351 (PV-2) on the blocked side: to someone Vera blocked, her profile isn't available,
        // her lists included, the same 404 as a missing account, so a block can't be probed route by route.
        as(fans.get(5), get("/api/users/{id}/followers", viewer.id()), "").andExpect(status().isNotFound())
            .andExpect(jsonPath("$.code").value("USER_NOT_FOUND"));
        // The blocker's side keeps PV-2: their list, minus the pair, never USER_NOT_FOUND.
        as(viewer, get("/api/users/{id}/following", fans.get(5).id()), "").andExpect(status().isOk())
            .andExpect(jsonPath("$.total").value(1)).andExpect(jsonPath("$.items[0].person.id").value(ana.id().toString()));
    }

    /** #1351 (PV-1): someone who keeps their own lists private (Only me) isn't listed or counted in anyone else's. */
    @Test
    void someoneWhoHidesTheirListsIsLeftOutOfOthersListsAndCounts() throws Exception {
        User rui = person("Rui");
        User ana = person("Ana Private");
        User bea = person("Bea Followed");
        User viewer = person("Vic");
        for (User fan : List.of(ana, bea)) {
            as(fan, put("/api/users/{id}/follow", rui.id()), "").andExpect(status().isOk());
        }
        as(ana, put("/api/me/follow-privacy"), "{\"visibility\":\"ONLY_ME\"}").andExpect(status().isOk());
        as(bea, put("/api/me/follow-privacy"), "{\"visibility\":\"FOLLOWED\"}").andExpect(status().isOk());

        as(viewer, get("/api/users/{id}/followers", rui.id()), "").andExpect(jsonPath("$.total").value(0));
        as(viewer, get("/api/users/{id}/follow", rui.id()), "").andExpect(jsonPath("$.followers").value(0));
        as(bea, put("/api/users/{id}/follow", viewer.id()), "");                         // Bea follows Vic: she shows to him
        as(viewer, get("/api/users/{id}/followers", rui.id()), "").andExpect(jsonPath("$.total").value(1))
            .andExpect(jsonPath("$.items[0].person.id").value(bea.id().toString()));
        as(ana, get("/api/users/{id}/followers", rui.id()), "").andExpect(jsonPath("$.total").value(1))
            .andExpect(jsonPath("$.items[0].person.id").value(ana.id().toString()));        // she sees herself
    }

    @Test
    void pagesHoldStillWhenSomeoneFollowsInBetweenAndSearchTakesTextLiterally() throws Exception {
        User ana = person("Ana");
        for (int i = 0; i < 31; i++) {
            as(person("Fan_" + i), put("/api/users/{id}/follow", ana.id()), "");
        }
        String first = as(ana, get("/api/users/{id}/followers", ana.id()), "")
            .andExpect(jsonPath("$.items.length()").value(30)).andReturn().getResponse().getContentAsString();
        String oldest = JsonPath.read(first, "$.items[29].person.id");
        as(person("Late"), put("/api/users/{id}/follow", ana.id()), "");             // lands on top, not on page 2
        String next = JsonPath.read(first, "$.nextBefore");
        mvc.perform(get("/api/users/{id}/followers", ana.id()).param("before", next).with(user(ana.id(), false)))
            .andExpect(jsonPath("$.total").value(32)).andExpect(jsonPath("$.items.length()").value(1))
            .andExpect(jsonPath("$.items[0].person.id").value(org.hamcrest.Matchers.not(oldest)));
        mvc.perform(get("/api/users/{id}/followers", ana.id()).param("before", "not a cursor").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items.length()").value(30));
        mvc.perform(get("/api/users/{id}/followers", ana.id()).param("q", "%").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.total").value(0));
        mvc.perform(get("/api/users/{id}/followers", ana.id()).param("q", "FAN_1").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.total").value(11));                                           // Fan_1, Fan_10..Fan_19
    }

    @Test
    void removingAFollowerNeedsNoBlockAndTheyMayFollowAgain() throws Exception {
        User ana = person("Ana");
        User rui = person("Rui");
        as(rui, put("/api/users/{id}/follow", ana.id()), "");
        as(ana, delete("/api/me/followers/{id}", rui.id()), "").andExpect(status().isNoContent());
        as(ana, get("/api/users/{id}/followers", ana.id()), "").andExpect(jsonPath("$.total").value(0));
        as(rui, put("/api/users/{id}/follow", ana.id()), "").andExpect(jsonPath("$.followers").value(1));
    }

    @Test
    void listsAndCountsShowAsTheirOwnerChose() throws Exception {
        User ana = person("Ana");
        User friend = person("Followed by Ana");
        User stranger = person("Stranger");
        as(ana, put("/api/users/{id}/follow", friend.id()), "");
        as(ana, get("/api/me/follow-privacy"), "").andExpect(jsonPath("$.visibility").value("EVERYONE"));

        as(ana, put("/api/me/follow-privacy"), "{\"visibility\":\"FOLLOWED\"}").andExpect(jsonPath("$.visibility").value("FOLLOWED"));
        as(friend, get("/api/users/{id}/following", ana.id()), "").andExpect(status().isOk());
        as(stranger, get("/api/users/{id}/following", ana.id()), "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("FOLLOW_LISTS_PRIVATE"));
        as(stranger, get("/api/users/{id}/follow", ana.id()), "")
            .andExpect(jsonPath("$.listsVisible").value(false)).andExpect(jsonPath("$.followers").value(nullValue()));

        as(ana, put("/api/me/follow-privacy"), "{\"visibility\":\"ONLY_ME\"}");
        as(friend, get("/api/users/{id}/following", ana.id()), "").andExpect(status().isForbidden());   // even though they're on it
        as(ana, get("/api/users/{id}/following", ana.id()), "").andExpect(jsonPath("$.total").value(1));
        as(ana, get("/api/users/{id}/follow", ana.id()), "").andExpect(jsonPath("$.following").value(1));
        as(ana, put("/api/me/follow-privacy"), "{\"visibility\":\"FRIENDS\"}").andExpect(jsonPath("$.code").value("FOLLOW_VISIBILITY_INVALID"));
    }
}
