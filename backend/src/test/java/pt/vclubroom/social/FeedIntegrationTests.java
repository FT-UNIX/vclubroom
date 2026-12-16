package pt.vclubroom.social;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.not;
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
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.security.Actor;

/**
 * My feed (E30-S02): my clubs' posts, new clubs, friends' shared activity in public spaces; never my own, nothing across
 * a block, each item once; pages of 30.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class FeedIntegrationTests {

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

    @Autowired
    pt.vclubroom.social.application.ActivityRecorder recorder;

    private User person(String name) {
        String login = "feed-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private ResultActions as(User who, MockHttpServletRequestBuilder request, String json) throws Exception {
        return mvc.perform(request.with(user(who.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private void befriend(User a, User b) throws Exception {
        as(a, post("/api/me/friend-requests"), "{\"userId\":\"" + b.id() + "\"}").andExpect(status().isOk());
        as(b, post("/api/me/friend-requests"), "{\"userId\":\"" + a.id() + "\"}").andExpect(jsonPath("$.status").value("FRIENDS"));
    }

    /** An OPEN club founded by founder, with its first forum channel (in its public General space). */
    private String[] club(User founder, String name) throws Exception {
        UUID id = clubs.requestCreation(new Actor(founder.id(), false),
            new CreateClubCommand(name + " " + TestRequests.suffix(), null, null, "Games", List.of(), pt.vclubroom.club.api.JoinPolicy.OPEN)).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), id);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(id, founder.id()));
        tx.executeWithoutResult(s -> clubRepository.findById(id).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        String spaces = mvc.perform(get("/api/clubs/{id}/spaces", id).with(user(founder.id(), false))).andReturn().getResponse().getContentAsString();
        return new String[] {id.toString(), JsonPath.<List<String>>read(spaces, "$[0].channels[?(@.type == 'FORUM')].id").getFirst()};
    }

    private void join(User who, String clubId) throws Exception {
        as(who, post("/api/clubs/{id}/join", clubId), "{}").andExpect(status().isCreated());
    }

    private void publish(User who, String forum, String title) throws Exception {
        as(who, post("/api/channels/{id}/posts", forum), "{\"title\":\"" + title + "\",\"body\":\"…\"}").andExpect(status().isCreated());
    }

    private ResultActions feed(User who) throws Exception {
        return mvc.perform(get("/api/me/feed").with(user(who.id(), false)));
    }

    @Test
    void myClubsNewClubsAndFriendsSharedActivityButNotMyOwn() throws Exception {
        User me = person("Me");
        User friend = person("Fran Friend");
        User stranger = person("Stan Stranger");
        befriend(me, friend);
        String[] mine = club(me, "My club");
        String[] theirs = club(stranger, "Their club");
        join(stranger, mine[0]);
        publish(stranger, mine[1], "In my club");                         // my club: shown
        publish(me, mine[1], "My own");                                   // never
        join(friend, theirs[0]);                                          // a friend joined a club: shown
        publish(friend, theirs[1], "Friend in public");                   // a friend, public space: shown
        publish(stranger, theirs[1], "Stranger elsewhere");               // not my club, not a friend: not shown

        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> feed(me)
            .andExpect(jsonPath("$.items[*].title", hasItem("In my club")))
            .andExpect(jsonPath("$.items[*].title", hasItem("Friend in public")))
            .andExpect(jsonPath("$.items[?(@.kind == 'JOINED_CLUB' && @.actor.id == '" + friend.id() + "')]", hasSize(1)))
            .andExpect(jsonPath("$.items[?(@.kind == 'NEW_CLUB' && @.clubId == '" + theirs[0] + "')]", hasSize(1))));
        feed(me)
            .andExpect(jsonPath("$.items[*].title", not(hasItem("My own"))))
            .andExpect(jsonPath("$.items[*].title", not(hasItem("Stranger elsewhere"))))
            .andExpect(jsonPath("$.items[?(@.title == 'Friend in public')].friend").value(org.hamcrest.Matchers.contains(true)))
            .andExpect(jsonPath("$.items[?(@.title == 'In my club')].link", hasItem(org.hamcrest.Matchers.startsWith("/posts/"))));

        as(friend, put("/api/me/activity-sharing"), "{\"shareWithFriends\":false}").andExpect(status().isOk());
        feed(me).andExpect(jsonPath("$.items[*].title", not(hasItem("Friend in public"))))
            .andExpect(jsonPath("$.items[?(@.kind == 'JOINED_CLUB' && @.actor.id == '" + friend.id() + "')]", hasSize(0)));
    }

    /** #1088: a post in an archived channel leaves the feed of members who can't open it; the owner still sees it. */
    @Test
    void anArchivedChannelsPostsLeaveTheFeedOfThoseWhoCannotOpenIt() throws Exception {
        User owner = person("Olga Owner");
        User writer = person("Walt Writer");
        User reader = person("Rita Reader");
        String[] club = club(owner, "Archive club");
        join(writer, club[0]);
        join(reader, club[0]);
        String spaces = mvc.perform(get("/api/clubs/{id}/spaces", club[0]).with(user(owner.id(), false)))
            .andReturn().getResponse().getContentAsString();
        String space = JsonPath.<String>read(spaces, "$[0].id");
        String old = JsonPath.read(as(owner, post("/api/spaces/{id}/channels", space), "{\"type\":\"FORUM\",\"name\":\"Old news\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        publish(writer, old, "Soon archived");
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> feed(reader)
            .andExpect(jsonPath("$.items[*].title", hasItem("Soon archived"))));

        as(owner, post("/api/channels/{id}/archive", old), "").andExpect(status().isNoContent());
        feed(reader).andExpect(jsonPath("$.items[*].title", not(hasItem("Soon archived"))));
        feed(owner).andExpect(jsonPath("$.items[*].title", hasItem("Soon archived")));
    }

    /** #1482: the feed reads a post as it is now: an edit shows at once, and a deleted post leaves it. */
    @Test
    void aDeletedPostLeavesTheFeed() throws Exception {
        User owner = person("Dora Owner");
        User reader = person("Rui Reader");
        String[] club = club(owner, "Delete club");
        join(reader, club[0]);
        String id = JsonPath.read(as(owner, post("/api/channels/{id}/posts", club[1]), "{\"title\":\"Soon gone\",\"body\":\"…\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString(), "$.id");
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> feed(reader)
            .andExpect(jsonPath("$.items[*].title", hasItem("Soon gone"))));
        as(owner, org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch("/api/posts/{id}", id),
            "{\"title\":\"Soon gone, edited\",\"body\":\"Now it says this\"}").andExpect(status().isOk());
        feed(reader).andExpect(jsonPath("$.items[?(@.title == 'Soon gone, edited')].excerpt", contains("Now it says this")))
            .andExpect(jsonPath("$.items[*].title", not(hasItem("Soon gone"))));               // as it is now

        as(owner, org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete("/api/posts/{id}", id), "")
            .andExpect(status().isNoContent());
        feed(reader).andExpect(jsonPath("$.items[*].title", not(hasItem("Soon gone"))));
    }

    /** #1119 (CE-4): events show under their current title, and cancelled ones drop out. */
    @Test
    void eventsShowTheirCurrentTitleAndCancelledOnesGo() throws Exception {
        User me = person("Me");
        User founder = person("Founder");
        String[] club = club(founder, "Events club");
        join(me, club[0]);
        String spaces = mvc.perform(get("/api/clubs/{id}/spaces", club[0]).with(user(founder.id(), false))).andReturn().getResponse()
            .getContentAsString();
        UUID space = UUID.fromString(JsonPath.<String>read(spaces, "$[0].id"));
        String tag = TestRequests.suffix();
        UUID renamed = event(founder, club[0], space, "Jam " + tag, "SCHEDULED");
        UUID cancelled = event(founder, club[0], space, "Picnic " + tag, "SCHEDULED");
        jdbc.update("update calendar.events set title = ? where id = ?", "Online jam " + tag, renamed);
        jdbc.update("update calendar.events set status = 'CANCELLED' where id = ?", cancelled);

        feed(me).andExpect(jsonPath("$.items[*].title", hasItem("Online jam " + tag)))
            .andExpect(jsonPath("$.items[*].title", not(hasItem("Jam " + tag))))
            .andExpect(jsonPath("$.items[*].title", not(hasItem("Picnic " + tag))));
    }

    /**
     * #1246 (R9V-4): a post shows as it is now, and goes once deleted or removed; a friend's join goes once they leave.
     * The daily prune drops those rows, so their old words aren't kept either.
     */
    @Test
    void deletedEditedAndLeftThingsFollowInTheFeed() throws Exception {
        User me = person("Me");
        User friend = person("Fran Friend");
        User writer = person("Walt Writer");
        befriend(me, friend);
        String[] mine = club(me, "Follow club");
        String[] theirs = club(writer, "Their club");
        join(writer, mine[0]);
        join(friend, theirs[0]);
        String tag = TestRequests.suffix();
        publish(writer, mine[1], "Call me " + tag);
        publish(writer, mine[1], "Gone " + tag);
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> feed(me)
            .andExpect(jsonPath("$.items[*].title", hasItem("Gone " + tag)))
            .andExpect(jsonPath("$.items[?(@.kind == 'JOINED_CLUB' && @.actor.id == '" + friend.id() + "')]", hasSize(1))));

        jdbc.update("update forum.posts set title = ?, body = ?, edited_at = now() where title = ?", "Edited " + tag,
            "x".repeat(150), "Call me " + tag);
        jdbc.update("update forum.posts set status = 'DELETED', deleted_at = now() where title = ?", "Gone " + tag);
        jdbc.update("update membership.memberships set status = 'LEFT' where user_id = ? and club_id = ?::uuid", friend.id(),
            theirs[0]);
        feed(me).andExpect(jsonPath("$.items[*].title", hasItem("Edited " + tag)))
            .andExpect(jsonPath("$.items[?(@.title == 'Edited " + tag + "')].excerpt").value(
                org.hamcrest.Matchers.contains("x".repeat(139) + "…")))
            .andExpect(jsonPath("$.items[*].title", not(hasItem("Call me " + tag))))
            .andExpect(jsonPath("$.items[*].title", not(hasItem("Gone " + tag))))
            .andExpect(jsonPath("$.items[?(@.kind == 'JOINED_CLUB' && @.actor.id == '" + friend.id() + "')]", hasSize(0)));

        recorder.prune();
        assertThat(jdbc.queryForObject("""
            select count(*) from social.activities a where a.kind = 'POSTED' and a.title = ?""", Integer.class, "Gone " + tag))
            .isZero();
        assertThat(jdbc.queryForObject("select count(*) from social.activities where kind = 'JOINED_CLUB' and actor_id = ?",
            Integer.class, friend.id())).isZero();
        assertThat(jdbc.queryForObject("select count(*) from social.activities where kind = 'POSTED' and title = ?",
            Integer.class, "Call me " + tag)).as("an edited post stays").isOne();
    }

    /** An event and its "scheduled" activity, as the calendar and ActivityRecorder write them. */
    private UUID event(User host, String clubId, UUID space, String title, String status) {
        UUID id = UUID.randomUUID();
        Instant now = Instant.now();
        jdbc.update("""
            insert into calendar.events (id, club_id, space_id, era, created_by, title, starts_at, ends_at, status, created_at, updated_at)
            values (?, ?::uuid, ?, 0, ?, ?, ?, ?, ?, ?, ?)""", id, clubId, space, host.id(), title,
            java.sql.Timestamp.from(now.plus(Duration.ofDays(2))), java.sql.Timestamp.from(now.plus(Duration.ofDays(2)).plusSeconds(3600)),
            status, java.sql.Timestamp.from(now), java.sql.Timestamp.from(now));
        jdbc.update("""
            insert into social.activities (id, kind, actor_id, club_id, space_id, target_id, title, at)
            values (?, 'SCHEDULED_EVENT', ?, ?::uuid, ?, ?, ?, ?)""", UUID.randomUUID(), host.id(), clubId, space, id, title,
            java.sql.Timestamp.from(now));
        return id;
    }

    /** U-20: joining a club that needs approval stays out of friends' feeds, unless they share those joins from then on. */
    @Test
    void joinsToClubsThatNeedApprovalAreSharedOnlyByChoice() throws Exception {
        User me = person("Me");
        User friend = person("Fran Friend");
        User founder = person("Founder");
        befriend(me, friend);
        String quiet = club(founder, "Quiet club")[0];
        String shared = club(founder, "Shared club")[0];
        for (String id : List.of(quiet, shared)) {
            tx.executeWithoutResult(s -> clubRepository.findById(UUID.fromString(id)).orElseThrow().changeJoinPolicy(JoinPolicy.APPROVAL, Instant.now()));
        }
        askAndAccept(friend, founder, quiet);
        mvc.perform(get("/api/me/activity-sharing").with(user(friend.id(), false))).andExpect(jsonPath("$.shareClosedClubJoins").value(false));
        as(friend, put("/api/me/activity-sharing"), "{\"shareWithFriends\":true,\"shareClosedClubJoins\":true}")
            .andExpect(jsonPath("$.shareClosedClubJoins").value(true));
        askAndAccept(friend, founder, shared);

        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> feed(me)
            .andExpect(jsonPath("$.items[?(@.kind == 'JOINED_CLUB' && @.clubId == '" + shared + "')]", hasSize(1))));
        feed(me).andExpect(jsonPath("$.items[?(@.kind == 'JOINED_CLUB' && @.clubId == '" + quiet + "')]", hasSize(0)));
        as(friend, put("/api/me/activity-sharing"), "{\"shareWithFriends\":true}")     // an older client: the choice stays
            .andExpect(jsonPath("$.shareClosedClubJoins").value(true));
        // #1351 (PV-3): turning it off hides that join again; turning it back on shows it, never the earlier one.
        as(friend, put("/api/me/activity-sharing"), "{\"shareWithFriends\":true,\"shareClosedClubJoins\":false}")
            .andExpect(jsonPath("$.shareClosedClubJoins").value(false));
        feed(me).andExpect(jsonPath("$.items[?(@.kind == 'JOINED_CLUB' && @.clubId == '" + shared + "')]", hasSize(0)));
        as(friend, put("/api/me/activity-sharing"), "{\"shareWithFriends\":true,\"shareClosedClubJoins\":true}");
        feed(me).andExpect(jsonPath("$.items[?(@.kind == 'JOINED_CLUB' && @.clubId == '" + shared + "')]", hasSize(1)));
        feed(me).andExpect(jsonPath("$.items[?(@.kind == 'JOINED_CLUB' && @.clubId == '" + quiet + "')]", hasSize(0)));
    }

    private void askAndAccept(User who, User owner, String clubId) throws Exception {
        String request = as(who, post("/api/clubs/{id}/join", clubId), "{}").andReturn().getResponse().getContentAsString();
        String requestId = JsonPath.read(request, "$.requestId");
        as(owner, post("/api/clubs/{clubId}/join-requests/{id}/approve", clubId, requestId), "{}").andExpect(status().is2xxSuccessful());
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isActiveMember(UUID.fromString(clubId), who.id()));
    }

    @Test
    void nothingAcrossABlockEitherWay() throws Exception {
        User me = person("Me");
        User pest = person("Pest");
        User other = person("Other");
        String[] mine = club(me, "Blocks club");
        join(pest, mine[0]);
        join(other, mine[0]);
        publish(pest, mine[1], "From the pest");
        publish(other, mine[1], "From the other");
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> feed(me).andExpect(jsonPath("$.items[*].title", hasItem("From the pest"))));

        as(me, put("/api/me/blocks/{id}", pest.id()), "").andExpect(status().isNoContent());
        as(other, put("/api/me/blocks/{id}", me.id()), "").andExpect(status().isNoContent());
        feed(me).andExpect(jsonPath("$.items[*].title", not(hasItem("From the pest"))))           // I blocked them
            .andExpect(jsonPath("$.items[*].title", not(hasItem("From the other"))));             // they blocked me
    }

    /**
     * The #1320 review and the design lead's feed pass: a deleted post leaves the feed (FF-1), nothing by an account
     * that isn't active shows (FF-3), and a new club shows only while it's active (FF-4).
     */
    @Test
    void deletedPostsInactivePeopleAndArchivedClubsLeaveTheFeed() throws Exception {
        User me = person("Me");
        User other = person("Olga Other");
        String[] mine = club(me, "Quiet club");
        String[] theirs = club(other, "Gone club");
        join(other, mine[0]);
        publish(other, mine[1], "Soon deleted");
        publish(other, mine[1], "Soon disabled");
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> feed(me)
            .andExpect(jsonPath("$.items[*].title", hasItem("Soon deleted")))
            .andExpect(jsonPath("$.items[?(@.kind == 'NEW_CLUB' && @.clubId == '" + theirs[0] + "')]", hasSize(1))));

        jdbc.update("update forum.posts set status = 'DELETED', deleted_at = now(), deleted_by = author_id where title = ?",
            "Soon deleted");
        feed(me).andExpect(jsonPath("$.items[*].title", not(hasItem("Soon deleted"))))
            .andExpect(jsonPath("$.items[*].title", hasItem("Soon disabled")));
        jdbc.update("update club.clubs set status = 'ARCHIVED' where id = ?::uuid", theirs[0]);
        feed(me).andExpect(jsonPath("$.items[?(@.kind == 'NEW_CLUB' && @.clubId == '" + theirs[0] + "')]", hasSize(0)));
        jdbc.update("update identity.users set status = 'DISABLED' where id = ?", other.id());
        feed(me).andExpect(jsonPath("$.items[?(@.actor.id == '" + other.id() + "')]", hasSize(0)));
    }

    /** Its items sit a day ahead, newer than anything other tests create, and it pages from there. */
    @Test
    void itPagesBackThirtyAtATime() throws Exception {
        User me = person("Me");
        User founder = person("Founder");
        String[] club = club(founder, "Paging club");
        Instant base = Instant.now().plus(Duration.ofDays(1));
        for (int i = 0; i < 35; i++) {                                   // 35 "new club" items, one second apart, Paged 0 newest
            jdbc.update("""
                insert into social.activities (id, kind, actor_id, club_id, target_id, title, at)
                values (?, 'NEW_CLUB', ?, ?::uuid, ?, ?, ?)""",
                UUID.randomUUID(), founder.id(), club[0], UUID.randomUUID(), "Paged " + i,   // FF-3: a real, active account
                java.sql.Timestamp.from(base.minusSeconds(i)));
        }
        try {
            pageThrough(me, base);
        } finally {                                                      // future items would top every later feed
            jdbc.update("delete from social.activities where club_id = ?::uuid and title like 'Paged %'", club[0]);
        }
    }

    private void pageThrough(User me, Instant base) throws Exception {
        String first = mvc.perform(get("/api/me/feed").param("before", base.plusSeconds(1).toString()).with(user(me.id(), false)))
            .andExpect(jsonPath("$.items", hasSize(30)))
            .andExpect(jsonPath("$.items[0].title").value("Paged 0"))
            .andExpect(jsonPath("$.items[29].title").value("Paged 29"))
            .andReturn().getResponse().getContentAsString();
        String next = JsonPath.read(first, "$.nextBefore");
        mvc.perform(get("/api/me/feed").param("before", next).with(user(me.id(), false)))
            .andExpect(jsonPath("$.items[0].title").value("Paged 30"))
            .andExpect(jsonPath("$.items[4].title").value("Paged 34"))
            .andExpect(jsonPath("$.items[*].title", not(hasItem("Paged 29"))));
    }
}
