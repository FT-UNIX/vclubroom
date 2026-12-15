package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;

import static pt.vclubroom.TestRequests.xsrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.empty;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.support.TransactionTemplate;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/** GET /api/users (E02-S04-T2). Each test uses its own random prefix: the database is shared with other tests. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class UserSearchIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

    private final UUID me = UUID.randomUUID();
    private String prefix;
    private User ada;

    private User saved(String login, String displayName) {
        return users.save(User.createLocal(login, displayName, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    @BeforeEach
    void threePeople() {
        prefix = "u" + TestRequests.suffix();
        ada = saved(prefix + "ada", "Ada Lovelace");
        saved(prefix + "bob", "Bob Builder");
        User gone = saved(prefix + "eve", "Eve Gone");
        tx.executeWithoutResult(status -> users.findById(gone.id()).orElseThrow().disable(Instant.now()));
    }

    @Test
    void findsActiveUsersByLoginPrefixOrNameWithoutEmails() throws Exception {
        mvc.perform(get("/api/users").param("query", prefix).with(user(me, false)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[*].login", contains(prefix + "ada", prefix + "bob")))       // never the disabled one
            .andExpect(jsonPath("$[0].displayName").value("Ada Lovelace"))
            .andExpect(jsonPath("$[0].email").doesNotExist());
        mvc.perform(get("/api/users").param("query", "Lovelace").with(user(me, false)))
            .andExpect(jsonPath("$[*].login", contains(prefix + "ada")));
        mvc.perform(get("/api/users").param("query", prefix).param("limit", "1").with(user(me, false)))
            .andExpect(jsonPath("$", hasSize(1)));
    }

    /** #1334: a block either way hides the person from search, so it can't be found out (or got around) there. */
    @Test
    void searchNeverShowsSomeoneBlockedEitherWay() throws Exception {
        User cy = saved(prefix + "cy", "Cy Searcher");
        mvc.perform(put("/api/me/blocks/{id}", ada.id()).with(user(cy.id(), false)).with(xsrf(mvc))).andExpect(status().isNoContent());
        User bob = users.findByLoginIgnoreCase(prefix + "bob").orElseThrow();
        mvc.perform(put("/api/me/blocks/{id}", cy.id()).with(user(bob.id(), false)).with(xsrf(mvc))).andExpect(status().isNoContent());
        mvc.perform(get("/api/users").param("query", prefix).with(user(cy.id(), false)))
            .andExpect(jsonPath("$[*].login", org.hamcrest.Matchers.not(org.hamcrest.Matchers.hasItems(prefix + "ada"))))
            .andExpect(jsonPath("$[*].login", org.hamcrest.Matchers.not(org.hamcrest.Matchers.hasItems(prefix + "bob"))));
        mvc.perform(get("/api/users").param("query", prefix).with(user(me, false)))
            .andExpect(jsonPath("$[*].login", org.hamcrest.Matchers.hasItems(prefix + "ada", prefix + "bob")));
    }

    /**
     * #1629 (SE-1): the exact person first, then a display name with a word that starts with it, even among 25 others that
     * only contain it; someone who blocked me never takes a place before the limit; "@name" finds name.
     */
    @Test
    void theExactPersonComesFirstAndABlockTakesNoPlace() throws Exception {
        String token = "q" + TestRequests.suffix();
        User viewer = saved(prefix + "view", "Viewer");
        for (int i = 0; i < 25; i++) {
            saved("z" + TestRequests.suffix() + i, "Ab" + token + "cd " + i);              // contains it: last
        }
        User costa = saved("c" + TestRequests.suffix(), Character.toUpperCase(token.charAt(0)) + token.substring(1) + " Costa");
        User exact = saved(token, "Someone Else");
        User blocker = saved(token + "blk", "Blocks Me");                                 // a name prefix: would rank 2nd
        mvc.perform(put("/api/me/blocks/{id}", viewer.id()).with(user(blocker.id(), false)).with(xsrf(mvc)))
            .andExpect(status().isNoContent());
        mvc.perform(get("/api/users").param("query", "@" + token).param("limit", "20").with(user(viewer.id(), false)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$", hasSize(20)))
            .andExpect(jsonPath("$[0].id").value(exact.id().toString()))
            .andExpect(jsonPath("$[1].id").value(costa.id().toString()))
            .andExpect(jsonPath("$[*].id", org.hamcrest.Matchers.not(org.hamcrest.Matchers.hasItem(blocker.id().toString()))));
    }

    @Test
    void oneLetterFindsNobody() throws Exception {
        mvc.perform(get("/api/users").param("query", "a").with(user(me, false)))
            .andExpect(jsonPath("$", empty()));
    }

    @Test
    void oneUserByIdAndVisitorsMustLogIn() throws Exception {
        mvc.perform(get("/api/users/{id}", ada.id()).with(user(me, false)))
            .andExpect(jsonPath("$.login").value(prefix + "ada"));
        String missing = mvc.perform(get("/api/users/{id}", UUID.randomUUID()).with(user(me, false)))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.code").value("USER_NOT_FOUND"))
            .andExpect(jsonPath("$.detail").value("This profile isn't available.")).andReturn().getResponse().getContentAsString();
        // #1630 (PF-1): an account merged away, by its id, answers exactly as a missing one
        User merged = saved(prefix + "old", "Old Account");
        jdbc.update("update identity.users set merged_into = ? where id = ?", ada.id(), merged.id());
        String away = mvc.perform(get("/api/users/{id}", merged.id()).with(user(me, false)))
            .andExpect(status().isNotFound()).andReturn().getResponse().getContentAsString();
        assertThat(away.replaceAll("\"instance\":\"[^\"]*\"", "")).isEqualTo(missing.replaceAll("\"instance\":\"[^\"]*\"", ""));
        mvc.perform(get("/api/users").param("query", prefix))
            .andExpect(status().isUnauthorized());
    }
}
