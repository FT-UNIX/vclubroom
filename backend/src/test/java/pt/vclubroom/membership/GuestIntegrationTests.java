package pt.vclubroom.membership;

import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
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
import pt.vclubroom.identity.domain.FortyTwoProfile;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.security.Actor;

/**
 * #1194 (U-191 A, FD-13, FD-13b), #1767, #1808: a 42 account from another campus is a guest, by its stored campus alone:
 * they join open clubs like anyone, but can't start, revive or own a club, nor ask to join an approval club.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class GuestIntegrationTests {

    private static final long PORTO = 58L;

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

    @Autowired
    JdbcTemplate jdbc;

    /** Someone whose 42 primary campus, as last seen, is {@code campus} (null: never logged in with 42). */
    private UUID person(String name, Long campus) {
        String login = name.toLowerCase().replace(' ', '.') + "-" + TestRequests.suffix();
        UUID id = users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now())).id();
        jdbc.update("update identity.users set ft_campus_id = ? where id = ?", campus, id);
        return id;
    }

    private UUID club(UUID founder, JoinPolicy policy) {
        UUID id = clubs.requestCreation(new Actor(founder, false),
            new CreateClubCommand("Guests " + TestRequests.suffix(), null, null, "Sports", List.of())).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), id);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(id, founder));
        tx.executeWithoutResult(s -> clubRepository.findById(id).orElseThrow().changeJoinPolicy(policy, Instant.now()));
        return id;
    }

    private ResultActions send(MockHttpServletRequestBuilder request, UUID who, boolean admin, String body) throws Exception {
        return mvc.perform(request.with(user(who, admin)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(body));
    }

    private ResultActions startClub(UUID who) throws Exception {
        return send(post("/api/clubs"), who, false, "{\"name\":\"Porto Chess " + TestRequests.suffix() + "\",\"category\":\"Games\"}");
    }

    @Test
    void guestsJoinOpenClubsButNeverStartReviveOwnOrAsk() throws Exception {
        UUID gus = person("Gus Guest", PORTO);
        UUID lia = person("Lia Lisboa", FortyTwoProfile.LISBOA_CAMPUS_ID);
        UUID local = person("Lou Local", null);                                          // no campus: not a guest

        startClub(gus).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("GUEST_CANNOT_START_CLUB"))
            .andExpect(jsonPath("$.detail").value("Starting a club is for 42 Lisboa students and staff."));
        startClub(local).andExpect(status().isCreated());

        UUID open = club(lia, JoinPolicy.OPEN);
        send(post("/api/clubs/{id}/join", open), gus, false, "{}").andExpect(status().isCreated());   // like everyone else
        send(post("/api/clubs/{id}/ownership-invitations", open), lia, false, "{\"inviteeId\":\"" + gus + "\",\"transfer\":false}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("OWNERSHIP_INVITE_NOT_ALLOWED"))
            .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.matchesPattern("Gus Guest can't be invited to own Guests .+\\.")));
        send(post("/api/admin/clubs/{id}/owners", open), UUID.randomUUID(), true,
                "{\"userId\":\"" + gus + "\",\"reason\":\"The club needs an owner\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("GUEST_CANNOT_OWN_CLUB"))
            .andExpect(jsonPath("$.detail").value("Guests can't own a club."));

        // #1808: invited while at home, a guest by the time they accept
        UUID ana = person("Ana Moved", FortyTwoProfile.LISBOA_CAMPUS_ID);
        send(post("/api/clubs/{id}/join", open), ana, false, "{}").andExpect(status().isCreated());
        send(post("/api/clubs/{id}/ownership-invitations", open), lia, false, "{\"inviteeId\":\"" + ana + "\",\"transfer\":false}")
            .andExpect(status().isCreated());
        UUID invitation = jdbc.queryForObject("select id from membership.ownership_invitations where club_id = ? and invitee_id = ?",
            UUID.class, open, ana);
        jdbc.update("update identity.users set ft_campus_id = ? where id = ?", PORTO, ana);
        send(post("/api/ownership-invitations/{id}/accept", invitation), ana, false, "{}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("GUEST_CANNOT_OWN_CLUB"));

        UUID approval = club(lia, JoinPolicy.APPROVAL);
        send(post("/api/clubs/{id}/join", approval), gus, false, "{}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("GUEST_CANNOT_ASK_TO_JOIN"))
            .andExpect(jsonPath("$.detail").value("Guests can join open clubs, or a club that sends them an invite link."));

        jdbc.update("update club.clubs set status = 'ARCHIVED' where id = ?", approval);    // a revival names them owner
        send(post("/api/clubs/{id}/revival-requests", approval), gus, false, "{\"motivation\":\"We'd like to run it\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("GUEST_CANNOT_START_CLUB"));

        // The code review: a password set and 42 unlinked don't end it (the stored campus decides)
        jdbc.update("update identity.users set ft_id = null, ft_login = null where id = ?", gus);
        startClub(gus).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("GUEST_CANNOT_START_CLUB"));
    }
}
