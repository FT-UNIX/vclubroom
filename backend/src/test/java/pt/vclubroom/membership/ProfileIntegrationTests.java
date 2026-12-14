package pt.vclubroom.membership;

import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.empty;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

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
import org.springframework.transaction.support.TransactionTemplate;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.club.api.JoinPolicy;
import pt.vclubroom.club.application.ClubService;
import pt.vclubroom.club.application.CreateClubCommand;
import pt.vclubroom.club.persistence.ClubRepository;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.security.Actor;

/** Profile pages (E24-S01): the bio, and only the clubs the viewer shares with the person or the person owns. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ProfileIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    ClubService clubs;

    @Autowired
    ClubRepository clubRepository;

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    TransactionTemplate tx;

    private ResultActions send(MockHttpServletRequestBuilder request, User as, String json) throws Exception {
        return mvc.perform(request.with(user(as.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private User person(String name) {
        String login = "prof-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    /** An OPEN club founded (owned) by founder. */
    private UUID club(User founder, String name) {
        UUID id = clubs.requestCreation(new Actor(founder.id(), false),
            new CreateClubCommand(name + " " + TestRequests.suffix(), null, null, "Games", List.of())).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), id);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(id, founder.id()));
        tx.executeWithoutResult(s -> clubRepository.findById(id).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        return id;
    }

    @Test
    void aProfileShowsTheBioAndOnlySharedOrOwnedClubs() throws Exception {
        User ada = person("Ada Lopes");
        User bob = person("Bob Martins");
        User cy = person("Cy Rocha");
        UUID owned = club(ada, "Ada's");                    // ada owns it: everyone may see that
        UUID shared = club(cy, "Shared");                  // ada and bob are both members
        UUID hidden = club(cy, "Hidden");                  // only ada: bob mustn't learn of it
        for (UUID c : List.of(shared, hidden)) {
            send(post("/api/clubs/{id}/join", c), ada, "{}").andExpect(status().isCreated());
        }
        send(post("/api/clubs/{id}/join", shared), bob, "{}").andExpect(status().isCreated());

        send(put("/api/me/profile"), ada, "{\"bio\":\"  Chess and climbing.\\nAsk me about openings. \"}").andExpect(status().isNoContent());
        send(get("/api/users/by-login/{login}/profile", ada.login().toUpperCase()), bob, "")
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.person.bio").value("Chess and climbing.\nAsk me about openings."))
            .andExpect(jsonPath("$.person.active").value(true))
            .andExpect(jsonPath("$.clubs[*].id", containsInAnyOrder(owned.toString(), shared.toString())))
            .andExpect(jsonPath("$.clubs[?(@.id == '" + owned + "')].owner", contains(true)))
            .andExpect(jsonPath("$.clubs[?(@.id == '" + shared + "')].shared", contains(true)));
        send(get("/api/users/by-login/{login}/profile", ada.login()), ada, "")
            .andExpect(jsonPath("$.clubs[*].id", containsInAnyOrder(owned.toString(), shared.toString(), hidden.toString())));
    }

    @Test
    void bioLimitsAndUnknownOrDisabledPeople() throws Exception {
        User ada = person("Ada Lopes");
        User bob = person("Bob Martins");
        send(put("/api/me/profile"), ada, "{\"bio\":\"" + "x".repeat(501) + "\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("BIO_TOO_LONG"));
        send(put("/api/me/profile"), ada, "{\"bio\":\"   \"}").andExpect(status().isNoContent());
        send(get("/api/users/by-login/{login}/profile", ada.login()), bob, "").andExpect(jsonPath("$.person.bio").doesNotExist());
        send(get("/api/users/by-login/{login}/profile", "nobody-" + UUID.randomUUID()), bob, "")
            .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("USER_NOT_FOUND"));

        club(ada, "Ada's");
        send(put("/api/me/profile"), ada, "{\"bio\":\"Hello\"}").andExpect(status().isNoContent());
        tx.executeWithoutResult(s -> users.findById(ada.id()).orElseThrow().disable(Instant.now()));
        send(get("/api/users/by-login/{login}/profile", ada.login()), bob, "")
            .andExpect(jsonPath("$.person.active").value(false))
            .andExpect(jsonPath("$.person.bio").doesNotExist())
            .andExpect(jsonPath("$.clubs", empty()));
        mvc.perform(get("/api/users/by-login/{login}/profile", ada.login())).andExpect(status().isUnauthorized());
    }

    /**
     * #1630 (PF-1, NX-3): a profile that doesn't exist and one whose person blocked me answer the same, status, code and
     * words, so a block can't be probed; the one who blocked still sees the profile (to undo it).
     */
    @Test
    void missingAndBlockedByThemAnswerAlike() throws Exception {
        User ana = person("Ana");
        User rui = person("Rui");
        send(put("/api/me/blocks/{id}", rui.id()), ana, "").andExpect(status().isNoContent());   // Ana blocks Rui
        String blocked = send(get("/api/users/by-login/{login}/profile", ana.login()), rui, "")
            .andExpect(status().isNotFound()).andReturn().getResponse().getContentAsString();
        String missing = send(get("/api/users/by-login/{login}/profile", "prof-nobody-" + TestRequests.suffix()), rui, "")
            .andExpect(status().isNotFound()).andReturn().getResponse().getContentAsString();
        var json = new tools.jackson.databind.ObjectMapper();
        var a = (tools.jackson.databind.node.ObjectNode) json.readTree(blocked);
        var b = (tools.jackson.databind.node.ObjectNode) json.readTree(missing);
        a.remove("instance");                                               // the path asked for, the only difference
        b.remove("instance");
        org.assertj.core.api.Assertions.assertThat(a).isEqualTo(b);
        org.assertj.core.api.Assertions.assertThat(a.get("code").asString()).isEqualTo("USER_NOT_FOUND");
        org.assertj.core.api.Assertions.assertThat(a.get("detail").asString()).isEqualTo("This profile isn't available.");
        send(get("/api/users/by-login/{login}/profile", rui.login()), ana, "").andExpect(status().isOk());
    }
}
