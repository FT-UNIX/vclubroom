package pt.vclubroom.goals;

import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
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

/** Club goals (E36-S01): managing, joining, personal and shared progress, faces of finishers only, featuring, ending. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class GoalIntegrationTests {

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

    private User person(String name) {
        String login = "go-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private ResultActions as(User who, MockHttpServletRequestBuilder request, String json) throws Exception {
        return mvc.perform(request.with(user(who.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    /** An open club founded (and so owned and managed) by founder, joined by the members. */
    private UUID club(User founder, User... members) throws Exception {
        UUID id = clubs.requestCreation(new Actor(founder.id(), false),
            new CreateClubCommand("Goals " + TestRequests.suffix(), null, null, "Culture", List.of())).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), id);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(id, founder.id()));
        tx.executeWithoutResult(s -> clubRepository.findById(id).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        for (User m : members) {
            as(m, post("/api/clubs/{id}/join", id), "{}").andExpect(status().isCreated());
        }
        return id;
    }

    private String goal(User manager, UUID clubId, String progress, String... dueDates) throws Exception {
        StringBuilder items = new StringBuilder();
        for (int i = 0; i < dueDates.length; i++) {
            items.append(i == 0 ? "" : ",").append("{\"title\":\"Part ").append(i + 1).append("\"")
                .append(dueDates[i] == null ? "" : ",\"dueOn\":\"" + dueDates[i] + "\"").append("}");
        }
        return as(manager, post("/api/clubs/{id}/goals", clubId), "{\"title\":\"Read Dune\",\"kind\":\"MILESTONES\",\"progress\":\""
            + progress + "\",\"items\":[" + items + "]}").andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
    }

    /** #1768 review: Manage goals' refusal names the club only when it's active; a pending one is "this club". */
    @Test
    void aClubThatIsntActiveIsNeverNamedInARefusal() throws Exception {
        User founder = person("Fay Founder");
        User stranger = person("Sid Stranger");
        UUID pending = clubs.requestCreation(new Actor(founder.id(), false),
            new CreateClubCommand("Hidden " + TestRequests.suffix(), null, null, "Culture", List.of())).id();
        as(stranger, post("/api/clubs/{id}/goals", pending), "{\"title\":\"x\",\"kind\":\"MILESTONES\",\"items\":[{}]}")
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.code").value("PERMISSION_DENIED"))
            .andExpect(jsonPath("$.detail").value("You need the “Manage goals” permission in this club for this."));
    }

    @Test
    void personalGoalsCountJoinersAndShowOnlyFinishers() throws Exception {
        User owner = person("Olga");
        User ana = person("Ana");
        User rui = person("Rui");
        User outsider = person("Out");
        UUID clubId = club(owner, ana, rui);
        as(ana, post("/api/clubs/{id}/goals", clubId), "{\"title\":\"Nope\",\"items\":[{\"title\":\"x\"}]}").andExpect(status().isForbidden());
        String created = goal(owner, clubId, "PERSONAL", LocalDate.now().plusDays(5).toString(), LocalDate.now().plusDays(10).toString());
        String goalId = JsonPath.read(created, "$.id");
        String first = JsonPath.read(created, "$.items[0].id");
        mvc.perform(get("/api/clubs/{id}/goals", clubId).with(user(outsider.id(), false))).andExpect(status().isForbidden());

        as(ana, put("/api/goal-items/{id}/done", first), "").andExpect(jsonPath("$.joined").value(true))       // ticking joins
            .andExpect(jsonPath("$.myDone").value(1));
        as(rui, put("/api/goals/{id}/join", goalId), "").andExpect(jsonPath("$.joiners").value(2));
        mvc.perform(get("/api/goals/{id}", goalId).with(user(rui.id(), false)))
            .andExpect(jsonPath("$.items[0].doneCount").value(1))
            .andExpect(jsonPath("$.items[0].finishers", hasSize(1)))
            .andExpect(jsonPath("$.items[0].finishers[0].id").value(ana.id().toString()))       // finishers only
            .andExpect(jsonPath("$.items[0].doneByMe").value(false))
            .andExpect(jsonPath("$.canManage").value(false));
        as(ana, delete("/api/goals/{id}/join", goalId), "").andExpect(jsonPath("$.joined").value(false))
            .andExpect(jsonPath("$.joiners").value(1)).andExpect(jsonPath("$.items[0].doneCount").value(0));   // my ticks go with me
    }

    @Test
    void sharedGoalsAreTickedByJoinersOrManagersWithWhoAndWhen() throws Exception {
        User owner = person("Olga");
        User ana = person("Ana");
        UUID clubId = club(owner, ana);
        String created = goal(owner, clubId, "SHARED", null, null);
        String goalId = JsonPath.read(created, "$.id");
        String first = JsonPath.read(created, "$.items[0].id");
        String second = JsonPath.read(created, "$.items[1].id");
        as(ana, put("/api/goal-items/{id}/done", first), "").andExpect(jsonPath("$.code").value("GOAL_JOIN_FIRST"));
        as(ana, put("/api/goals/{id}/join", goalId), "").andExpect(status().isOk());
        as(ana, put("/api/goal-items/{id}/done", first), "")
            .andExpect(jsonPath("$.items[0].doneByMe").value(true))
            .andExpect(jsonPath("$.items[0].tickedBy.id").value(ana.id().toString()))
            .andExpect(jsonPath("$.items[0].tickedAt").exists());
        as(owner, put("/api/goal-items/{id}/done", second), "").andExpect(jsonPath("$.myDone").value(2));     // a manager, not joined
    }

    @Test
    void oneFeaturedGoalPerClubAndEndedGoalsAreReadOnly() throws Exception {
        User owner = person("Olga");
        User ana = person("Ana");
        UUID clubId = club(owner, ana);
        String a = JsonPath.read(goal(owner, clubId, "PERSONAL", (String) null), "$.id");
        String b = JsonPath.read(goal(owner, clubId, "PERSONAL", (String) null), "$.id");
        as(owner, patch("/api/goals/{id}", a), "{\"featured\":true}").andExpect(jsonPath("$.featured").value(true));
        as(owner, patch("/api/goals/{id}", b), "{\"featured\":true}").andExpect(status().isOk());
        mvc.perform(get("/api/clubs/{id}/goals", clubId).with(user(ana.id(), false)))
            .andExpect(jsonPath("$[0].id").value(b)).andExpect(jsonPath("$[?(@.featured == true)]", hasSize(1)));

        String past = goal(owner, clubId, "PERSONAL", LocalDate.now().minusDays(3).toString());
        as(ana, put("/api/goal-items/{id}/done", (String) JsonPath.read(past, "$.items[0].id")), "")
            .andExpect(jsonPath("$.code").value("GOAL_ENDED"));
        mvc.perform(get("/api/goals/{id}", (String) JsonPath.read(past, "$.id")).with(user(ana.id(), false)))
            .andExpect(jsonPath("$.ended").value(true));
        as(owner, patch("/api/goals/{id}", a), "{\"archived\":true}").andExpect(jsonPath("$.ended").value(true))
            .andExpect(jsonPath("$.featured").value(false));
        as(ana, delete("/api/goals/{id}", b), "").andExpect(status().isForbidden());
        as(owner, delete("/api/goals/{id}", b), "").andExpect(status().isNoContent());
        mvc.perform(get("/api/goals/{id}", b).with(user(ana.id(), false))).andExpect(status().isNotFound());
    }

    @Autowired
    pt.vclubroom.goals.application.GoalCalendar goalCalendar;

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

    /** E36-S02: daily challenges: check in, undo, streaks, how many joiners checked in. */
    @Test
    void challengesHaveCheckInsAndStreaks() throws Exception {
        User owner = person("Olga");
        User ana = person("Ana");
        UUID clubId = club(owner, ana);
        String created = as(owner, post("/api/clubs/{id}/goals", clubId), "{\"title\":\"Code 30 min\",\"kind\":\"CHALLENGE\",\"cadence\":\"DAILY\"}")
            .andExpect(status().isCreated()).andExpect(jsonPath("$.cadence").value("DAILY"))
            .andExpect(jsonPath("$.challenge.recent", hasSize(14))).andReturn().getResponse().getContentAsString();
        String goalId = JsonPath.read(created, "$.id");
        as(ana, put("/api/goals/{id}/checkin", goalId), "")
            .andExpect(jsonPath("$.joined").value(true))
            .andExpect(jsonPath("$.challenge.checkedIn").value(true))
            .andExpect(jsonPath("$.challenge.currentStreak").value(1))
            .andExpect(jsonPath("$.challenge.checkedInCount").value(1))
            .andExpect(jsonPath("$.challenge.recent[13].mark").value("DONE"));
        as(ana, delete("/api/goals/{id}/checkin", goalId), "")
            .andExpect(jsonPath("$.challenge.checkedIn").value(false)).andExpect(jsonPath("$.challenge.currentStreak").value(0));
        String goal = JsonPath.read(goal(owner, clubId, "PERSONAL", (String) null), "$.id");
        as(ana, put("/api/goals/{id}/checkin", goal), "").andExpect(jsonPath("$.code").value("GOAL_NOT_A_CHALLENGE"));
    }

    /** E36-S02: my Today strip, the calendars' deadlines, and the reminder the evening before. */
    @Test
    void todayDeadlinesAndRemindersFollowWhatIJoined() throws Exception {
        User owner = person("Olga");
        User ana = person("Ana");
        User rui = person("Rui");
        UUID clubId = club(owner, ana, rui);
        LocalDate tomorrow = pt.vclubroom.goals.application.ClubDay.today(java.time.Clock.systemUTC()).plusDays(1);
        String created = goal(owner, clubId, "PERSONAL", tomorrow.toString());
        String goalId = JsonPath.read(created, "$.id");
        String itemId = JsonPath.read(created, "$.items[0].id");
        as(ana, put("/api/goals/{id}/join", goalId), "").andExpect(status().isOk());
        String challenge = JsonPath.read(as(owner, post("/api/clubs/{id}/goals", clubId),
            "{\"title\":\"Daily kata\",\"kind\":\"CHALLENGE\"}").andReturn().getResponse().getContentAsString(), "$.id");
        as(ana, put("/api/goals/{id}/join", challenge), "").andExpect(status().isOk());

        mvc.perform(get("/api/me/goals/today").with(user(ana.id(), false)))
            .andExpect(jsonPath("$[0].goalId").value(challenge))                          // challenges first
            .andExpect(jsonPath("$[0].checkedIn").value(false))
            .andExpect(jsonPath("$[1].itemId").value(itemId));
        mvc.perform(get("/api/me/goal-deadlines").param("from", tomorrow.toString()).param("to", tomorrow.toString()).with(user(ana.id(), false)))
            .andExpect(jsonPath("$", hasSize(1))).andExpect(jsonPath("$[0].itemId").value(itemId));
        mvc.perform(get("/api/me/goal-deadlines").param("from", tomorrow.toString()).param("to", tomorrow.toString()).with(user(rui.id(), false)))
            .andExpect(jsonPath("$", hasSize(0)));                                          // Rui didn't join
        mvc.perform(get("/api/clubs/{id}/goal-deadlines", clubId).param("from", tomorrow.toString()).param("to", tomorrow.toString())
                .with(user(rui.id(), false)))
            .andExpect(jsonPath("$", hasSize(1)));                                          // but sees the club's

        goalCalendar.remind(tomorrow);
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> mvc.perform(get("/api/notifications").with(user(ana.id(), false)))
            .andExpect(jsonPath("$.items[?(@.type == 'GOAL_DUE_SOON')]", hasSize(1)))
            .andExpect(jsonPath("$.items[?(@.type == 'GOAL_DUE_SOON')].title",                // NT-T6, as Rust's
                org.hamcrest.Matchers.contains(org.hamcrest.Matchers.endsWith(": check in today")))));
        goalCalendar.remind(tomorrow);                                                       // again: still once
        Thread.sleep(1500);
        mvc.perform(get("/api/notifications").with(user(ana.id(), false))).andExpect(jsonPath("$.items[?(@.type == 'GOAL_DUE_SOON')]", hasSize(1)));
        mvc.perform(get("/api/notifications").with(user(rui.id(), false))).andExpect(jsonPath("$.items[?(@.type == 'GOAL_DUE_SOON')]", hasSize(0)));
    }

    /** E36-S03: the opt-in leaderboard: off by default, challenges only, top by streak, and anyone can hide. */
    @Test
    void leaderboardsAreOptInAndHideable() throws Exception {
        User owner = person("Olga");
        User ana = person("Ana");
        User rui = person("Rui");
        UUID clubId = club(owner, ana, rui);
        String goalId = JsonPath.read(as(owner, post("/api/clubs/{id}/goals", clubId), "{\"title\":\"Kata\",\"kind\":\"CHALLENGE\"}")
            .andReturn().getResponse().getContentAsString(), "$.id");
        as(ana, put("/api/goals/{id}/checkin", goalId), "").andExpect(status().isOk());
        as(rui, put("/api/goals/{id}/join", goalId), "").andExpect(status().isOk());
        mvc.perform(get("/api/goals/{id}/leaderboard", goalId).with(user(ana.id(), false))).andExpect(jsonPath("$.code").value("GOAL_LEADERBOARD_OFF"));
        as(ana, patch("/api/goals/{id}", goalId), "{\"leaderboard\":true}").andExpect(status().isForbidden());
        as(owner, patch("/api/goals/{id}", goalId), "{\"leaderboard\":true}").andExpect(jsonPath("$.leaderboard").value(true));

        mvc.perform(get("/api/goals/{id}/leaderboard", goalId).with(user(rui.id(), false)))
            .andExpect(jsonPath("$.top[0].person.id").value(ana.id().toString()))          // a streak of 1 beats 0
            .andExpect(jsonPath("$.top[0].rank").value(1))
            .andExpect(jsonPath("$.top[1].me").value(true))
            .andExpect(jsonPath("$.me").doesNotExist());
        as(ana, put("/api/goals/{id}/leaderboard/hidden", goalId), "")
            .andExpect(jsonPath("$.hidden").value(true)).andExpect(jsonPath("$.me.rank").doesNotExist());
        mvc.perform(get("/api/goals/{id}/leaderboard", goalId).with(user(rui.id(), false)))
            .andExpect(jsonPath("$.top", hasSize(1)))
            .andExpect(jsonPath("$.top[0].rank").value(1))                                  // Ana left out before ranking
            .andExpect(jsonPath("$.top[0].me").value(true));

        String shared = JsonPath.read(goal(owner, clubId, "SHARED", (String) null), "$.id");
        as(owner, patch("/api/goals/{id}", shared), "{\"leaderboard\":true}").andExpect(jsonPath("$.code").value("GOAL_LEADERBOARD_CHALLENGES_ONLY"));
    }

    @Test
    void someoneRemovedFromTheClubNoLongerSeesItsGoals() throws Exception {
        User owner = person("Olga");
        User ana = person("Ana");
        UUID clubId = club(owner, ana);
        String due = LocalDate.now().plusDays(3).toString();
        String goalId = JsonPath.read(goal(owner, clubId, "PERSONAL", due), "$.id");
        as(ana, put("/api/goals/{id}/join", goalId), "").andExpect(status().isOk());
        String from = LocalDate.now().toString();
        String to = LocalDate.now().plusDays(30).toString();
        mvc.perform(get("/api/me/goal-deadlines").param("from", from).param("to", to).with(user(ana.id(), false)))
            .andExpect(jsonPath("$", hasSize(1)));
        as(owner, delete("/api/clubs/{c}/members/{u}", clubId, ana.id()), "").andExpect(status().is2xxSuccessful());
        mvc.perform(get("/api/goals/{id}", goalId).with(user(ana.id(), false))).andExpect(status().isForbidden());
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> mvc.perform(get("/api/goals/{id}", goalId).with(user(owner.id(), false)))
            .andExpect(jsonPath("$.joiners").value(0)));
        mvc.perform(get("/api/me/goal-deadlines").param("from", from).param("to", to).with(user(ana.id(), false)))
            .andExpect(jsonPath("$", hasSize(0)));
        mvc.perform(get("/api/me/goals/today").with(user(ana.id(), false))).andExpect(jsonPath("$", hasSize(0)));
        mvc.perform(get("/api/goals/{id}", goalId).with(user(owner.id(), false))).andExpect(jsonPath("$.joiners").value(0));
    }

    private String forumPost(User author, UUID clubId) throws Exception {
        String spaces = mvc.perform(get("/api/clubs/{id}/spaces", clubId).with(user(author.id(), false))).andReturn().getResponse().getContentAsString();
        String forum = JsonPath.<List<String>>read(spaces, "$[0].channels[?(@.type == 'FORUM')].id").getFirst();
        return JsonPath.read(as(author, post("/api/channels/{id}/posts", forum), "{\"title\":\"Dune\",\"body\":\"Let's talk\"}")
            .andReturn().getResponse().getContentAsString(), "$.id");
    }

    /**
     * #1518: a goal's thread is one of its own club's posts; a link made before this check to another club's post gets
     * no milestone markers there.
     */
    @Test
    void aGoalsThreadIsOneOfItsClubsPosts() throws Exception {
        User owner = person("Olga");
        User ana = person("Ana");
        User rui = person("Rui");
        UUID clubId = club(owner, ana);
        UUID otherClub = club(rui);
        String elsewhere = forumPost(rui, otherClub);
        String far = LocalDate.now().plusDays(10).toString();
        String created = goal(owner, clubId, "PERSONAL", far);
        String goalId = JsonPath.read(created, "$.id");
        String name = clubRepository.findById(clubId).orElseThrow().name();

        as(owner, patch("/api/goals/{id}", goalId), "{\"threadPostId\":\"" + elsewhere + "\"}").andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("THREAD_INVALID"))
            .andExpect(jsonPath("$.detail").value("That post isn't in " + name + ". Pick one of " + name + "'s posts."));
        as(owner, patch("/api/goals/{id}", goalId), "{\"threadPostId\":\"" + UUID.randomUUID() + "\"}")
            .andExpect(jsonPath("$.code").value("THREAD_INVALID"));
        String own = forumPost(owner, clubId);
        as(owner, patch("/api/goals/{id}", goalId), "{\"threadPostId\":\"" + own + "\"}").andExpect(status().isOk())
            .andExpect(jsonPath("$.threadPostId").value(own));

        jdbc.update("update goals.goals set thread_post_id = ? where id = ?", UUID.fromString(elsewhere), UUID.fromString(goalId));
        as(ana, put("/api/goal-items/{id}/done", JsonPath.<String>read(created, "$.items[0].id")), "").andExpect(status().isOk());
        await().during(Duration.ofSeconds(2)).atMost(Duration.ofSeconds(5)).untilAsserted(() ->
            mvc.perform(get("/api/posts/{id}/comments", elsewhere).with(user(rui.id(), false)))
                .andExpect(jsonPath("$.items[?(@.systemKind == 'GOAL_MILESTONE')]", hasSize(0))));

        // A space only SPACE_ACCESS_ALL reads (GROUPS, no groups): a goal manager without it can't link its post;
        // the owner, who reads every space, can
        String hidden = forumPost(owner, clubId);
        jdbc.update("update space.spaces set read_level = 'GROUPS', read_group_ids = '{}', write_level = 'GROUPS', write_group_ids = '{}' "
            + "where id = (select space_id from forum.posts where id = ?)", UUID.fromString(hidden));
        UUID role = UUID.randomUUID();
        jdbc.update("insert into membership.club_roles (id, club_id, name, permissions, position, created_at) "
            + "values (?, ?, 'Goal keeper', '{GOALS_MANAGE}', 5, now())", role, clubId);
        jdbc.update("insert into membership.membership_roles (membership_id, role_id) "
            + "select id, ? from membership.memberships where club_id = ? and user_id = ? and status = 'ACTIVE'", role, clubId, ana.id());
        as(ana, patch("/api/goals/{id}", goalId), "{\"threadPostId\":\"" + hidden + "\"}").andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("THREAD_INVALID"));
        as(owner, patch("/api/goals/{id}", goalId), "{\"threadPostId\":\"" + hidden + "\"}").andExpect(status().isOk())
            .andExpect(jsonPath("$.threadPostId").value(hidden));
    }

    /**
     * E36-S03: finishing marks each milestone in the goal's thread and announces the finished goal in the club's chat,
     * once even after an undo and redo, and earns badges, which their owner can hide.
     */
    @Test
    void finishingMarksTheThreadAnnouncesInChatAndEarnsBadges() throws Exception {
        User owner = person("Olga");
        User ana = person("Ana");
        User rui = person("Rui");
        UUID clubId = club(owner, ana, rui);
        String spaces = mvc.perform(get("/api/clubs/{id}/spaces", clubId).with(user(owner.id(), false))).andReturn().getResponse().getContentAsString();
        String forum = JsonPath.<List<String>>read(spaces, "$[0].channels[?(@.type == 'FORUM')].id").getFirst();
        String lounge = JsonPath.<List<String>>read(spaces, "$[0].channels[?(@.type == 'CHAT')].id").getFirst();
        String thread = JsonPath.read(as(owner, post("/api/channels/{id}/posts", forum), "{\"title\":\"Dune\",\"body\":\"Let's talk\"}")
            .andReturn().getResponse().getContentAsString(), "$.id");
        String far = LocalDate.now().plusDays(10).toString();
        String created = goal(owner, clubId, "PERSONAL", far, far);
        String goalId = JsonPath.read(created, "$.id");
        as(owner, patch("/api/goals/{id}", goalId), "{\"threadPostId\":\"" + thread + "\"}").andExpect(status().isOk());
        String first = JsonPath.read(created, "$.items[0].id");
        String second = JsonPath.read(created, "$.items[1].id");

        as(ana, put("/api/goal-items/{id}/done", first), "").andExpect(status().isOk());
        as(ana, put("/api/goal-items/{id}/done", second), "").andExpect(status().isOk());
        as(ana, delete("/api/goal-items/{id}/done", second), "").andExpect(status().isOk());
        as(ana, put("/api/goal-items/{id}/done", second), "").andExpect(status().isOk());       // undo and redo: nothing twice

        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> {
            mvc.perform(get("/api/posts/{id}/comments", thread).with(user(rui.id(), false)))
                .andExpect(jsonPath("$.items[?(@.systemKind == 'GOAL_MILESTONE')]", hasSize(2)))
                .andExpect(jsonPath("$.items[?(@.systemKind == 'GOAL_MILESTONE')].body", org.hamcrest.Matchers.hasItem("finished Part 1")));
            mvc.perform(get("/api/channels/{id}/messages", lounge).with(user(rui.id(), false)))
                .andExpect(jsonPath("$.items[?(@.systemKind == 'GOAL_FINISHED')]", hasSize(1)))
                .andExpect(jsonPath("$.items[?(@.systemKind == 'GOAL_FINISHED')].author.id", org.hamcrest.Matchers.hasItem(ana.id().toString())));
        });
        String row = JsonPath.<List<String>>read(mvc.perform(get("/api/posts/{id}/comments", thread).with(user(ana.id(), false)))
            .andReturn().getResponse().getContentAsString(), "$.items[?(@.systemKind == 'GOAL_MILESTONE')].id").getFirst();
        as(ana, patch("/api/comments/{id}", row), "{\"body\":\"edited\"}").andExpect(status().is4xxClientError());

        mvc.perform(get("/api/users/{id}/badges", ana.id()).with(user(rui.id(), false)))
            .andExpect(jsonPath("$.badges[*].kind", org.hamcrest.Matchers.containsInAnyOrder("FIRST_FINISH", "EARLY_BIRD")))
            .andExpect(jsonPath("$.badges[0].clubId").value(clubId.toString()))
            .andExpect(jsonPath("$.badges[?(@.kind == 'EARLY_BIRD')].goalTitle", org.hamcrest.Matchers.hasItem("Read Dune")))
            .andExpect(jsonPath("$.shown").doesNotExist());
        as(ana, put("/api/me/badges/settings"), "{\"shown\":false}").andExpect(jsonPath("$.shown").value(false))
            .andExpect(jsonPath("$.badges", hasSize(2)));                                       // I still see mine
        mvc.perform(get("/api/users/{id}/badges", ana.id()).with(user(rui.id(), false))).andExpect(jsonPath("$.badges", hasSize(0)));
    }
}
