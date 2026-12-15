package pt.vclubroom.membership;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.startsWith;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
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
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.club.application.ClubService;
import pt.vclubroom.club.application.CreateClubCommand;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.security.Actor;

/** Invite links (E07-S05): made by approvers, joined at once whatever the policy, until expired, used up or revoked. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class InviteLinkIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    ClubService clubs;

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    UserRepository users;

    @Autowired
    JdbcTemplate jdbc;

    private UUID founder;                     // a real account: the invite page names who invited (#1128)
    private UUID clubId;

    private ResultActions send(MockHttpServletRequestBuilder request, UUID as, String json) throws Exception {
        return mvc.perform(request.with(user(as, false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private UUID person() {
        String login = "inv-" + TestRequests.suffix();
        return users.save(User.createLocal(login, "Ivy " + login, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now())).id();
    }

    /** An APPROVAL club (the default): joining normally needs a request. */
    @BeforeEach
    void aClub() {
        founder = person();
        clubId = clubs.requestCreation(new Actor(founder, false),
            new CreateClubCommand("Go " + TestRequests.suffix(), null, null, "Games", List.of())).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), clubId);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(clubId, founder));
    }

    private String create(String json) throws Exception {
        String body = send(post("/api/clubs/{id}/invite-links", clubId), founder, json).andExpect(status().isCreated())
            .andExpect(jsonPath("$.path").value(startsWith("/invite/")))
            .andReturn().getResponse().getContentAsString();
        return JsonPath.<String>read(body, "$.path").substring("/invite/".length());
    }

    @Test
    void anyoneWithTheLinkJoinsAtOnceUntilItIsUsedUp() throws Exception {
        String token = create("{\"expiresInHours\":24,\"maxUses\":2}");
        UUID ada = person();
        UUID bob = person();
        UUID cy = person();

        send(get("/api/invite-links/{token}", token), ada, "").andExpect(jsonPath("$.state").value("ACTIVE"))
            .andExpect(jsonPath("$.clubId").value(clubId.toString())).andExpect(jsonPath("$.alreadyMember").value(false));
        send(post("/api/clubs/{id}/join", clubId), ada, "{}").andExpect(jsonPath("$.status").value("REQUESTED"));
        send(post("/api/invite-links/{token}/join", token), ada, "").andExpect(status().isOk());
        assertThat(authorization.isActiveMember(clubId, ada)).isTrue();
        assertThat(jdbc.queryForObject("select status from membership.join_requests where club_id = ? and user_id = ?",
            String.class, clubId, ada)).isEqualTo("CANCELLED");                          // the request is withdrawn

        send(post("/api/invite-links/{token}/join", token), ada, "").andExpect(status().isOk());   // already in: no use
        send(post("/api/invite-links/{token}/join", token), bob, "").andExpect(status().isOk());
        send(post("/api/invite-links/{token}/join", token), cy, "")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("INVITE_LINK_USED_UP"));
        send(get("/api/invite-links/{token}", token), cy, "").andExpect(jsonPath("$.state").value("USED_UP"));

        send(get("/api/clubs/{id}/invite-links", clubId), founder, "")
            .andExpect(jsonPath("$", hasSize(1))).andExpect(jsonPath("$[0].uses").value(2))
            .andExpect(jsonPath("$[0].state").value("USED_UP"));
        assertThat(jdbc.queryForObject("select count(*) from membership.invite_link_uses", Integer.class)).isGreaterThanOrEqualTo(2);
    }

    @Test
    void onlyApproversManageLinksWithinTheAllowedExpiries() throws Exception {
        UUID member = person();
        String token = create("{\"expiresInHours\":720,\"maxUses\":null}");
        send(post("/api/invite-links/{token}/join", token), member, "").andExpect(status().isOk());

        send(post("/api/clubs/{id}/invite-links", clubId), member, "{\"expiresInHours\":24}")
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("PERMISSION_DENIED"));
        send(get("/api/clubs/{id}/invite-links", clubId), member, "").andExpect(status().isForbidden());
        send(post("/api/clubs/{id}/invite-links", clubId), founder, "{\"expiresInHours\":48}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVITE_LINK_EXPIRY_INVALID"));
        send(post("/api/clubs/{id}/invite-links", clubId), founder, "{\"expiresInHours\":0}")
            .andExpect(status().isBadRequest());
        send(post("/api/clubs/{id}/invite-links", clubId), founder, "{\"expiresInHours\":24,\"maxUses\":0}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVITE_LINK_USES_INVALID"));
    }

    @Test
    void aRevokedOrExpiredLinkStopsWorking() throws Exception {
        String revoked = create("{\"expiresInHours\":1}");
        String expired = create("{\"expiresInHours\":1}");
        String id = JsonPath.read(send(get("/api/clubs/{id}/invite-links", clubId), founder, "")
            .andReturn().getResponse().getContentAsString(), "$[1].id");                     // the older one: "revoked"
        send(delete("/api/clubs/{id}/invite-links/{linkId}", clubId, id), founder, "").andExpect(status().isNoContent());
        jdbc.update("update membership.invite_links set expires_at = now() - interval '1 minute' "
            + "where club_id = ? and revoked_at is null", clubId);

        UUID ada = person();
        send(post("/api/invite-links/{token}/join", revoked), ada, "")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("INVITE_LINK_REVOKED"));
        send(post("/api/invite-links/{token}/join", expired), ada, "")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("INVITE_LINK_EXPIRED"));
        send(get("/api/invite-links/{token}", "not-a-real-token"), ada, "")
            .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("INVITE_LINK_NOT_FOUND"));
        assertThat(authorization.isActiveMember(clubId, ada)).isFalse();
        send(get("/api/clubs/{id}/invite-links", clubId), founder, "")                        // #376: revoked stays listed
            .andExpect(jsonPath("$[?(@.state == 'REVOKED')]", org.hamcrest.Matchers.hasSize(1)))
            .andExpect(jsonPath("$[?(@.state == 'REVOKED')].turnedOffByClubroomAt", org.hamcrest.Matchers.contains(
                org.hamcrest.Matchers.nullValue())));                                       // the club's own people did
        // #1486: one Clubroom turned off to be safe says when
        jdbc.update("update membership.invite_links set revoked_by_clubroom = true where id = ?", UUID.fromString(id));
        send(get("/api/clubs/{id}/invite-links", clubId), founder, "")
            .andExpect(jsonPath("$[?(@.state == 'REVOKED')].turnedOffByClubroomAt", org.hamcrest.Matchers.contains(
                org.hamcrest.Matchers.notNullValue())));
    }

    /**
     * #376, CF-2 (#1185): a link can't undo a moderation removal (one with a reason; they ask to join instead), but after
     * a plain removal it works like for anyone.
     */
    @Test
    void onlyAModerationRemovalKeepsSomeoneFromComingBackThroughALink() throws Exception {
        String token = create("{\"expiresInHours\":24}");
        UUID ada = person();
        send(post("/api/invite-links/{token}/join", token), ada, "").andExpect(status().isOk());
        send(delete("/api/clubs/{id}/members/{userId}", clubId, ada), founder,
                "{\"moderation\":true,\"reason\":\"Rule 1: Be respectful\"}")
            .andExpect(status().isNoContent());
        send(get("/api/invite-links/{token}", token), ada, "").andExpect(jsonPath("$.state").value("REMOVED"));
        send(post("/api/invite-links/{token}/join", token), ada, "")
            .andExpect(status().isUnprocessableEntity()).andExpect(jsonPath("$.code").value("INVITE_LINK_AFTER_REMOVAL"));
        assertThat(authorization.isActiveMember(clubId, ada)).isFalse();

        UUID bo = person();
        send(post("/api/invite-links/{token}/join", token), bo, "").andExpect(status().isOk());
        send(delete("/api/clubs/{id}/members/{userId}", clubId, bo), founder, "{\"moderation\":false}")   // CF-2: plain
            .andExpect(status().isNoContent());
        send(get("/api/invite-links/{token}", token), bo, "").andExpect(jsonPath("$.state").value("ACTIVE"));
        send(post("/api/invite-links/{token}/join", token), bo, "").andExpect(status().isOk());
    }

    @Test
    void someoneWhoLeftCanComeBackThroughTheSameLink() throws Exception {
        String token = create("{\"expiresInHours\":24}");
        UUID ada = person();
        send(post("/api/invite-links/{token}/join", token), ada, "").andExpect(status().isOk());
        send(delete("/api/clubs/{id}/members/me", clubId), ada, "").andExpect(status().isNoContent());
        assertThat(authorization.isActiveMember(clubId, ada)).isFalse();

        send(post("/api/invite-links/{token}/join", token), ada, "").andExpect(status().isOk());
        assertThat(authorization.isActiveMember(clubId, ada)).isTrue();
    }

    private String previewOf(String token) throws Exception {
        return mvc.perform(get("/api/public/invites/{token}/preview.html", token))
            .andExpect(status().isOk())
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.content()
                .contentTypeCompatibleWith(MediaType.TEXT_HTML))
            .andReturn().getResponse().getContentAsString();
    }

    /** #1128 (DV2-4, DV2-9): link previews for bots, by state, without logging in; nothing revealed when it shouldn't be. */
    @Test
    void linkPreviewsNameTheClubOnlyWhileTheLinkWorks() throws Exception {
        String token = create("{\"expiresInHours\":24,\"maxUses\":null}");
        String clubName = jdbc.queryForObject("select name from club.clubs where id = ?", String.class, clubId);
        String open = previewOf(token);
        org.assertj.core.api.Assertions.assertThat(open)
            .contains("<meta property=\"og:title\" content=\"" + clubName + " on Clubroom\">")
            .contains("og:description\" content=\"Join " + clubName + ", a club at 42 Lisboa.\"")   // no count under 10
            .contains("/share-card.png").contains("og:image:width\" content=\"1200\"")
            .contains("/invite/" + token)
            .contains("twitter:card");

        jdbc.update("update club.clubs set tagline = ? where id = ?", "Robots & <friends>", clubId);
        org.assertj.core.api.Assertions.assertThat(previewOf(token))
            .contains("content=\"Robots &amp; &lt;friends&gt;\"").doesNotContain("<friends>");

        jdbc.update("update club.clubs set status = 'PENDING_APPROVAL' where id = ?", clubId);
        org.assertj.core.api.Assertions.assertThat(previewOf(token)).contains(clubName + " on Clubroom")
            .contains(clubName + " is moving to Clubroom. Opens soon.");
        jdbc.update("update club.clubs set status = 'ARCHIVED' where id = ?", clubId);
        org.assertj.core.api.Assertions.assertThat(previewOf(token)).contains(clubName + " was archived, so it isn&#39;t taking members.");
        jdbc.update("update club.clubs set status = 'REJECTED' where id = ?", clubId);
        org.assertj.core.api.Assertions.assertThat(previewOf(token)).contains("<title>Clubroom</title>").contains("Clubs and events at 42 Lisboa.").doesNotContain(clubName);
        jdbc.update("update club.clubs set status = 'ACTIVE' where id = ?", clubId);

        jdbc.update("update membership.invite_links set expires_at = now() - interval '1 minute' where club_id = ?", clubId);
        org.assertj.core.api.Assertions.assertThat(previewOf(token)).contains("<title>Clubroom</title>").contains("Clubs and events at 42 Lisboa.").doesNotContain(clubName);
        jdbc.update("update membership.invite_links set expires_at = now() + interval '1 day', revoked_at = now() where club_id = ?", clubId);
        org.assertj.core.api.Assertions.assertThat(previewOf(token)).contains("<title>Clubroom</title>").contains("Clubs and events at 42 Lisboa.").doesNotContain(clubName);
        mvc.perform(get("/api/public/invites/{token}", token)).andExpect(status().isOk())
            .andExpect(jsonPath("$.state").value("UNAVAILABLE")).andExpect(jsonPath("$.club").doesNotExist());
        org.assertj.core.api.Assertions.assertThat(previewOf("no-such-token\"><script>")).contains("<title>Clubroom</title>").contains("Clubs and events at 42 Lisboa.").doesNotContain("<script>");
    }

    /** #1128: the logged-out page gets the club but never the inviter; logged in, the inviter while still a member. */
    @Test
    void theInvitePageKnowsTheClubAndWhoInvited() throws Exception {
        String token = create("{\"expiresInHours\":24,\"maxUses\":null}");
        String clubName = jdbc.queryForObject("select name from club.clubs where id = ?", String.class, clubId);
        mvc.perform(get("/api/public/invites/{token}", token)).andExpect(status().isOk())
            .andExpect(jsonPath("$.state").value("ACTIVE"))
            .andExpect(jsonPath("$.club.name").value(clubName))
            .andExpect(jsonPath("$.club.memberCount").doesNotExist())                // DV2-10: only from 10
            .andExpect(jsonPath("$.inviterName").doesNotExist());
        UUID ada = person();
        send(get("/api/invite-links/{token}", token), ada, "").andExpect(jsonPath("$.state").value("ACTIVE"))
            .andExpect(jsonPath("$.memberCount").value(1))
            .andExpect(jsonPath("$.inviterName").isNotEmpty());
        send(post("/api/invite-links/{token}/join", token), ada, "").andExpect(status().isOk())
            .andExpect(jsonPath("$.landingPath").value(org.hamcrest.Matchers.startsWith("/c/")));
        jdbc.update("update membership.invite_links set revoked_at = now() where club_id = ?", clubId);
        send(get("/api/invite-links/{token}", token), ada, "").andExpect(jsonPath("$.state").value("REVOKED"))
            .andExpect(jsonPath("$.clubName").doesNotExist());
    }
}
