package pt.vclubroom.club;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.empty;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.notNullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.support.TransactionTemplate;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.club.api.JoinPolicy;
import pt.vclubroom.club.application.ClubService;
import pt.vclubroom.club.application.CreateClubCommand;
import pt.vclubroom.club.events.ClubArchived;
import pt.vclubroom.club.persistence.ClubRepository;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.space.api.SpaceAccessPolicy;

/**
 * Archiving a club (E14-S01) across the modules: every write is refused, everything stays readable, and what was
 * waiting (a join request, an ownership invitation) is closed.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
@RecordApplicationEvents
class ArchiveClubIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    ClubService clubs;

    @Autowired
    ClubRepository clubRepository;

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    SpaceAccessPolicy spaceAccess;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    ApplicationEvents events;

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

    private final UUID admin = UUID.randomUUID();
    private UUID founder;                                     // a real account: the admin's preview names the owners

    @Autowired
    pt.vclubroom.identity.persistence.UserRepository people;
    private final UUID member = UUID.randomUUID();
    private final UUID applicant = UUID.randomUUID();
    private String name;
    private String slug;
    private UUID clubId;
    private UUID channelId;
    private String postId;

    private void joinPolicy(JoinPolicy policy) {
        tx.executeWithoutResult(s -> clubRepository.findById(clubId).orElseThrow().changeJoinPolicy(policy, Instant.now()));
    }

    private ResultActions send(MockHttpServletRequestBuilder request, UUID as, String json) throws Exception {
        return mvc.perform(request.with(user(as, as.equals(admin))).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    /** A club with a post and a comment, a member, a pending join request and a pending ownership invitation. */
    @BeforeEach
    void aLivelyClub() throws Exception {
        String login = "arc-" + TestRequests.suffix();
        founder = people.save(pt.vclubroom.identity.domain.User.createLocal(login, "Fran Founder", login + "@example.test",
            "{noop}x", pt.vclubroom.identity.api.PlatformRole.USER, java.time.Instant.now())).id();
        name = "Origami " + TestRequests.suffix();
        var club = clubs.requestCreation(new Actor(founder, false), new CreateClubCommand(name, null, null, "Arts", List.of(), pt.vclubroom.club.api.JoinPolicy.OPEN));
        clubId = club.id();
        slug = club.slug();
        clubs.approve(new Actor(admin, true), clubId);
        await().atMost(Duration.ofSeconds(10)).until(() ->
            authorization.isOwner(clubId, founder) && !spaceAccess.readableForumChannels(clubId, new Actor(founder, false)).isEmpty());
        channelId = spaceAccess.readableForumChannels(clubId, new Actor(founder, false)).iterator().next();

        joinPolicy(JoinPolicy.OPEN);
        send(post("/api/clubs/{id}/join", clubId), member, "{}").andExpect(status().isCreated());
        joinPolicy(JoinPolicy.APPROVAL);
        send(post("/api/clubs/{id}/join", clubId), applicant, "{}").andExpect(status().isAccepted());
        send(post("/api/clubs/{id}/ownership-invitations", clubId), founder,
            "{\"inviteeId\":\"" + member + "\",\"transfer\":false}").andExpect(status().isCreated());
        String body = send(post("/api/channels/{id}/posts", channelId), founder, "{\"body\":\"Crane tutorial\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        postId = JsonPath.read(body, "$.id");
        send(post("/api/posts/{id}/comments", postId), member, "{\"body\":\"Thanks!\"}").andExpect(status().isCreated());
    }

    private void archive() throws Exception {
        send(post("/api/admin/clubs/{id}/archive", clubId), admin, "{\"reason\":\"Inactive for a year\"}")
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.status").value("ARCHIVED"))
            .andExpect(jsonPath("$.reviewNote").value("Inactive for a year"))
            .andExpect(jsonPath("$.eras[0].endedAt").value(notNullValue()));
    }

    @Test
    void anArchivedClubEndsItsEraAndClosesWhatWasWaiting() throws Exception {
        archive();

        assertThat(events.stream(ClubArchived.class).filter(e -> e.clubId().equals(clubId)))
            .singleElement().satisfies(e -> assertThat(e.endedEra()).isEqualTo(1));
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> {                 // R-10, after commit
            mvc.perform(get("/api/clubs/{id}/membership/me", clubId).with(user(applicant, false)))
                .andExpect(jsonPath("$.pendingRequest").doesNotExist());
            mvc.perform(get("/api/me/ownership-invitations").with(user(member, false)))
                .andExpect(jsonPath("$", empty()));
        });
    }

    @Test
    void everyWriteIsRefused() throws Exception {
        archive();

        send(post("/api/channels/{id}/posts", channelId), founder, "{\"body\":\"Still here?\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CHANNEL_WRITE_DENIED"));
        send(post("/api/posts/{id}/comments", postId), member, "{\"body\":\"Hello?\"}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CHANNEL_WRITE_DENIED"));
        send(post("/api/clubs/{id}/join", clubId), UUID.randomUUID(), "{}")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("CLUB_NOT_ACTIVE"));
        send(post("/api/clubs/{id}/ownership-invitations", clubId), founder, "{\"inviteeId\":\"" + member + "\",\"transfer\":true}")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("CLUB_NOT_ACTIVE"));
        send(post("/api/admin/clubs/{id}/archive", clubId), admin, "{\"reason\":\"Again\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CLUB_ALREADY_ARCHIVED"));
    }

    @Test
    void everythingStaysReadable() throws Exception {
        archive();
        UUID visitor = UUID.randomUUID();

        mvc.perform(get("/api/clubs/{slug}", slug).with(user(visitor, false)))
            .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("ARCHIVED"));
        mvc.perform(get("/api/channels/{id}/posts", channelId).with(user(visitor, false)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.items[*].body", contains("Crane tutorial")))
            .andExpect(jsonPath("$.items[0].readOnly").value(true));
        mvc.perform(get("/api/posts/{id}/comments", postId).with(user(visitor, false)))
            .andExpect(jsonPath("$.items[*].body", contains("Thanks!")));
        mvc.perform(get("/api/clubs/{id}/spaces", clubId).with(user(member, false)))
            .andExpect(jsonPath("$[0].channels[0].canWrite").value(false));
    }

    @Test
    void theDirectoryHidesItUnlessAskedForArchivedClubs() throws Exception {
        archive();

        await().atMost(Duration.ofSeconds(10)).untilAsserted(() ->
            mvc.perform(get("/api/public/clubs").param("q", name).param("status", "ALL"))
                .andExpect(jsonPath("$.items[*].status", contains("ARCHIVED"))));
        mvc.perform(get("/api/public/clubs").param("q", name))
            .andExpect(jsonPath("$.items", hasSize(0)));
    }

    @Test
    void theAdminConsoleArchivesForAdminsOnlyAndAsksWhy() throws Exception {
        send(post("/api/admin/clubs/{id}/archive", clubId), founder, "{\"reason\":\"Mine\"}")
            .andExpect(status().isForbidden());
        send(post("/api/admin/clubs/{id}/archive", clubId), admin, "{\"reason\":\"  \"}")
            .andExpect(status().isBadRequest());
    }

    private String inviteLink() throws Exception {
        String body = send(post("/api/clubs/{id}/invite-links", clubId), founder, "{\"expiresInHours\":720,\"maxUses\":null}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        return JsonPath.<String>read(body, "$.path").substring("/invite/".length());
    }

    /** #1393: what the owner's confirm shows, before anything changes; only owners and admins may ask. */
    @Test
    void theArchiveConfirmCountsWhatItReaches() throws Exception {
        inviteLink();
        mvc.perform(get("/api/clubs/{id}/archive-preview", clubId).with(user(founder, false)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.members").value(1))                        // the member; not the founder asking
            .andExpect(jsonPath("$.activeInviteLinks").value(1))
            .andExpect(jsonPath("$.pendingRequests").value(1))
            .andExpect(jsonPath("$.pendingInvitations").value(1))                // the member's, from the setup
            .andExpect(jsonPath("$.futureEvents").value(0))
            .andExpect(jsonPath("$.peopleGoing").value(0))
            .andExpect(jsonPath("$.runningGoals").value(0))
            .andExpect(jsonPath("$.coOwners", empty()));
        mvc.perform(get("/api/admin/clubs/{id}/archive-preview", clubId).with(user(admin, true)))
            .andExpect(jsonPath("$.members").value(2))
            .andExpect(jsonPath("$.coOwners[*].id", contains(founder.toString())));
        mvc.perform(get("/api/clubs/{id}/archive-preview", clubId).with(user(member, false)))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("NOT_CLUB_OWNER"));
    }

    /**
     * #1393 (U-291 A): the owners archive their own club with an optional reason the members see, and (#1206) restore
     * it within 30 days, in the same era; links the archive turned off stay off.
     */
    @Test
    void ownersArchiveTheirClubAndRestoreItWithinThirtyDays() throws Exception {
        String token = inviteLink();
        send(post("/api/clubs/{id}/archive", clubId), member, "{}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("NOT_CLUB_OWNER"));
        send(post("/api/clubs/{id}/archive", clubId), founder, "{\"reason\":\"" + "x".repeat(501) + "\"}")   // PT-31: 500
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_TOO_LONG"));
        send(post("/api/clubs/{id}/archive", clubId), founder, "{\"reason\":\"  We graduated.  \"}")
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.status").value("ARCHIVED"))
            .andExpect(jsonPath("$.archivedBy").value("OWNERS"))
            .andExpect(jsonPath("$.archiveReason").value("We graduated."))
            .andExpect(jsonPath("$.restoreUntil").value(notNullValue()))
            .andExpect(jsonPath("$.reviewNote").doesNotExist());
        assertThat(events.stream(ClubArchived.class).filter(e -> e.clubId().equals(clubId)))
            .singleElement().satisfies(e -> assertThat(e.byOwners()).isTrue());
        send(post("/api/clubs/{id}/archive", clubId), founder, "{}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CLUB_ALREADY_ARCHIVED"));

        // What was waiting is closed, its people are told, and the link says the club is archived (IL-1).
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> {
            assertThat(events.stream(pt.vclubroom.membership.events.PendingClosedByArchive.class)
                .filter(e -> e.clubId().equals(clubId))).singleElement().satisfies(e -> {
                    assertThat(e.requesters()).containsExactly(applicant);
                    assertThat(e.invitees()).containsExactly(member);
                });
            assertThat(jdbc.queryForObject("select count(*) from membership.invite_links where club_id = ? and revoked_at is null",
                Long.class, clubId)).isZero();
            assertThat(jdbc.queryForList("select title from notification.notifications where recipient_id = ? and type = 'CLUB_ARCHIVED_CLOSED'",
                String.class, applicant)).containsExactly(name + " was archived, so your request to join was closed");
            assertThat(jdbc.queryForList("select title from notification.notifications where recipient_id = ? and type = 'CLUB_ARCHIVED'",
                String.class, member)).containsExactly(name + " was archived by its owners.");
        });
        mvc.perform(get("/api/public/invites/{token}", token)).andExpect(jsonPath("$.state").value("ARCHIVED"));

        // OA-2: everyone who sees the club knows it can still come back; only who may restore it gets the date.
        mvc.perform(get("/api/clubs/{id}", clubId).with(user(member, false)))
            .andExpect(jsonPath("$.restorable").value(true)).andExpect(jsonPath("$.restoreUntil").value(org.hamcrest.Matchers.nullValue()));
        send(post("/api/clubs/{id}/restore", clubId), member, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("NOT_CLUB_OWNER"));
        send(post("/api/clubs/{id}/restore", clubId), founder, "{\"reason\":\"" + "x".repeat(501) + "\"}")   // A1206-2
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_TOO_LONG"));
        send(post("/api/clubs/{id}/restore", clubId), founder, "{\"reason\":\"We changed our minds\"}")   // optional
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.status").value("ACTIVE"))
            .andExpect(jsonPath("$.currentEra").value(1))
            .andExpect(jsonPath("$.eras", hasSize(1)))
            .andExpect(jsonPath("$.eras[0].endedAt").doesNotExist())
            .andExpect(jsonPath("$.restoreUntil").doesNotExist())
            .andExpect(jsonPath("$.restorable").value(false))
            .andExpect(jsonPath("$.archivedBy").doesNotExist());
        await().atMost(Duration.ofSeconds(10)).untilAsserted(() ->
            assertThat(jdbc.queryForList("select body from notification.notifications where recipient_id = ? and type = 'CLUB_RESTORED'",
                String.class, member)).containsExactly("Everything is back as it was. Events cancelled by the archive stay cancelled."));
        assertThat(authorization.isOwner(clubId, founder)).isTrue();
        mvc.perform(get("/api/public/invites/{token}", token)).andExpect(jsonPath("$.state").value("UNAVAILABLE"));
        send(post("/api/clubs/{id}/restore", clubId), founder, "")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("CLUB_NOT_ARCHIVED"));
    }

    @Autowired
    org.springframework.context.ApplicationEventPublisher publisher;

    /** #1206: the archival delivered again after a restore closes nothing: not what waits now, nor what came since. */
    @Test
    void aLateArchivalAfterARestoreClosesNothing() throws Exception {
        send(post("/api/clubs/{id}/archive", clubId), founder, "{}").andExpect(status().isOk());
        ClubArchived archived = events.stream(ClubArchived.class).filter(e -> e.clubId().equals(clubId)).findFirst().orElseThrow();
        await().atMost(Duration.ofSeconds(10)).until(() -> completedArchivals() == 1);
        send(post("/api/clubs/{id}/restore", clubId), founder, "").andExpect(status().isOk());
        UUID later = UUID.randomUUID();
        send(post("/api/clubs/{id}/join", clubId), later, "{}").andExpect(status().isAccepted());
        String token = inviteLink();

        tx.executeWithoutResult(s -> publisher.publishEvent(archived));                  // delivered again, late
        await().atMost(Duration.ofSeconds(20)).until(() -> completedArchivals() == 2);
        mvc.perform(get("/api/clubs/{id}/membership/me", clubId).with(user(later, false)))
            .andExpect(jsonPath("$.pendingRequest").exists());
        mvc.perform(get("/api/public/invites/{token}", token)).andExpect(jsonPath("$.state").value("ACTIVE"));   // not revoked
    }

    /** How many times membership finished handling this club's archival. */
    private int completedArchivals() {
        return jdbc.queryForObject("""
            select count(*) from public.event_publication
            where listener_id like '%ClubLifecycleListener%' and event_type like '%ClubArchived' and serialized_event like ?
              and completion_date is not null""", Integer.class, "%" + clubId + "%");
    }

    /** #1206: after 30 days only a revival brings it back; an admin's archival is the admins' to restore. */
    @Test
    void restoringEndsAfterThirtyDaysAndAdminsArchivalsAreTheirs() throws Exception {
        archive();
        send(post("/api/clubs/{id}/restore", clubId), founder, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CLUB_ARCHIVED_BY_ADMIN"));
        mvc.perform(get("/api/clubs/{id}", clubId).with(user(founder, false)))
            .andExpect(jsonPath("$.archivedBy").value("ADMIN")).andExpect(jsonPath("$.archiveReason").value("Inactive for a year"));
        // AD-1: the date is there only for whoever may restore: not the owner here, the admin yes (also in the console's list).
        mvc.perform(get("/api/clubs/{id}", clubId).with(user(founder, false)))
            .andExpect(jsonPath("$.restoreUntil").value(org.hamcrest.Matchers.nullValue()))
            .andExpect(jsonPath("$.restorable").value(true));                    // OA-2: whoever archived it
        mvc.perform(get("/api/clubs/{id}", clubId).with(user(admin, true)))
            .andExpect(jsonPath("$.restoreUntil").value(notNullValue()));
        mvc.perform(get("/api/admin/clubs").param("status", "ARCHIVED").with(user(admin, true)))
            .andExpect(jsonPath("$.items[?(@.id == '" + clubId + "')].restoreUntil").value(org.hamcrest.Matchers.everyItem(notNullValue())));

        jdbc.update("update club.club_eras set ended_at = now() - interval '31 days' where club_id = ?", clubId);
        mvc.perform(get("/api/clubs/{id}", clubId).with(user(founder, false)))
            .andExpect(jsonPath("$.restoreUntil").doesNotExist()).andExpect(jsonPath("$.restorable").value(false));
        send(post("/api/admin/clubs/{id}/restore", clubId), admin, "{\"reason\":\"Asked by the owner\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CLUB_RESTORE_EXPIRED"));

        jdbc.update("update club.club_eras set ended_at = now() - interval '29 days' where club_id = ?", clubId);
        send(post("/api/admin/clubs/{id}/restore", clubId), admin, "{\"reason\":\"  \"}")       // the console's two codes
            .andExpect(jsonPath("$.code").value("REASON_REQUIRED"));
        send(post("/api/admin/clubs/{id}/restore", clubId), admin, "{\"reason\":\"" + "x".repeat(501) + "\"}")
            .andExpect(jsonPath("$.code").value("REASON_TOO_LONG"));
        // L-M: the owners' route is the owners' only, admin or not; the console is the admins' way.
        send(post("/api/clubs/{id}/restore", clubId), admin, "")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("NOT_CLUB_OWNER"));
        send(post("/api/clubs/{id}/revival-requests", clubId), member, "{\"motivation\":\"We'd like to run it\"}")
            .andExpect(status().is2xxSuccessful());
        send(post("/api/admin/clubs/{id}/restore", clubId), admin, "{\"reason\":\"Asked by the owner\"}")
            .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("ACTIVE"));
        // Back as it was: a revival waiting is closed, as an approved revival closes the others (BR-20).
        assertThat(jdbc.queryForList("select status || ':' || review_note from club.revival_requests where club_id = ?", String.class, clubId))
            .containsExactly("REJECTED:" + name + " was restored, so it doesn't need reviving.");
        // The timeline keeps the archival, then the restore, by the admins: who, never the console's reason (TL-4).
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForList(
            "select data::text from history.timeline_entries where club_id = ? and type = 'RESTORED'", String.class, clubId)
            .equals(List.of("{\"by\": \"ADMIN\"}")));
        assertThat(jdbc.queryForObject("select count(*) from history.timeline_entries where club_id = ? and type = 'ARCHIVED'",
            Long.class, clubId)).isOne();
        assertThat(events.stream(pt.vclubroom.club.events.ClubRestored.class).filter(e -> e.clubId().equals(clubId)))
            .singleElement().satisfies(e -> assertThat(e.byOwners()).isFalse());
    }
}
