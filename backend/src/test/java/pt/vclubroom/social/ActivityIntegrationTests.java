package pt.vclubroom.social;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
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
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.security.Actor;

/** The activity log (E30-S01): new clubs, joins, posts and events become activity once; the sharing setting. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ActivityIntegrationTests {

    @Autowired
    MockMvc mvc;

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

    private ResultActions send(MockHttpServletRequestBuilder request, UUID as, String json) throws Exception {
        return mvc.perform(request.with(user(as, false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private List<String> kinds(UUID clubId) {
        return jdbc.queryForList("select kind from social.activities where club_id = ? order by at", String.class, clubId);
    }

    @Test
    void newClubsJoinsPostsAndEventsBecomeActivityOnce() throws Exception {
        UUID founder = UUID.randomUUID();
        UUID member = UUID.randomUUID();
        UUID clubId = clubs.requestCreation(new Actor(founder, false),
            new CreateClubCommand("Activity " + TestRequests.suffix(), null, null, "Games", List.of())).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), clubId);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(clubId, founder));
        tx.executeWithoutResult(s -> clubRepository.findById(clubId).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        send(post("/api/clubs/{id}/join", clubId), member, "{}").andExpect(status().isCreated());
        String spaces = mvc.perform(get("/api/clubs/{id}/spaces", clubId).with(user(founder, false))).andReturn().getResponse().getContentAsString();
        String spaceId = JsonPath.read(spaces, "$[0].id");
        String forum = JsonPath.<List<String>>read(spaces, "$[0].channels[?(@.type == 'FORUM')].id").getFirst();
        send(post("/api/channels/{id}/posts", forum), member, "{\"title\":\"Hello all\",\"body\":\"First post\"}").andExpect(status().isCreated());
        Instant start = Instant.now().plus(Duration.ofDays(3));
        send(post("/api/clubs/{id}/events", clubId), founder, "{\"spaceId\":\"%s\",\"title\":\"Meetup\",\"location\":\"Lab\",\"startsAt\":\"%s\",\"endsAt\":\"%s\"}"
            .formatted(spaceId, start, start.plus(Duration.ofHours(2)))).andExpect(status().isCreated());

        await().atMost(Duration.ofSeconds(10)).untilAsserted(() ->
            assertThat(kinds(clubId)).containsExactlyInAnyOrder("NEW_CLUB", "JOINED_CLUB", "POSTED", "SCHEDULED_EVENT"));
        assertThat(jdbc.queryForObject("select actor_id from social.activities where club_id = ? and kind = 'JOINED_CLUB'", UUID.class, clubId))
            .isEqualTo(member);
        assertThat(jdbc.queryForObject("select title from social.activities where club_id = ? and kind = 'POSTED'", String.class, clubId))
            .isEqualTo("Hello all");
    }

    @Test
    void sharingWithFriendsIsOnUntilTurnedOff() throws Exception {
        UUID me = UUID.randomUUID();
        mvc.perform(get("/api/me/activity-sharing").with(user(me, false))).andExpect(jsonPath("$.shareWithFriends").value(true));
        send(put("/api/me/activity-sharing"), me, "{\"shareWithFriends\":false}").andExpect(jsonPath("$.shareWithFriends").value(false));
        mvc.perform(get("/api/me/activity-sharing").with(user(me, false))).andExpect(jsonPath("$.shareWithFriends").value(false));
    }

    @Test
    void activityOlderThanNinetyDaysIsPruned() {
        UUID club = UUID.randomUUID();
        for (int daysAgo : new int[] {91, 10}) {
            jdbc.update("""
                insert into social.activities (id, kind, actor_id, club_id, target_id, at)
                values (?, 'NEW_CLUB', ?, ?, ?, now() - make_interval(days => ?))""", UUID.randomUUID(), UUID.randomUUID(), club,
                UUID.randomUUID(), daysAgo);                                     // NEW_CLUB has no target check
        }
        // #1246 (R9V-4): a recent join whose membership is gone goes too (NEW_CLUB above has no such check)
        jdbc.update("""
            insert into social.activities (id, kind, actor_id, club_id, target_id, at)
            values (?, 'JOINED_CLUB', ?, ?, ?, now() - make_interval(days => 1))""", UUID.randomUUID(), UUID.randomUUID(), club, UUID.randomUUID());
        recorder.prune();
        assertThat(jdbc.queryForList("select kind from social.activities where club_id = ?", String.class, club))
            .containsExactly("NEW_CLUB");
    }

    @Autowired
    pt.vclubroom.social.application.ActivityRecorder recorder;
}
