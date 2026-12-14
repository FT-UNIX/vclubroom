package pt.vclubroom.identity.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import jakarta.servlet.http.Cookie;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextImpl;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.session.Session;
import org.springframework.session.SessionRepository;
import org.springframework.test.web.servlet.MockMvc;
import pt.vclubroom.TestcontainersConfiguration;

/** #1188 (R5C-2): what a person does keeps them signed in; an open tab's heartbeat doesn't, and nothing lasts past the limit. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class SessionClockIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    @SuppressWarnings("rawtypes")
    SessionRepository sessions;

    @Autowired
    JdbcTemplate jdbc;

    @SuppressWarnings("unchecked")
    private Session signedIn(UUID user, Instant started, Instant lastActive) {
        Session session = sessions.createSession();
        var principal = new ClubroomOAuth2User(user, "clock-" + user.toString().substring(0, 8), false);
        session.setAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY, new SecurityContextImpl(
            new OAuth2AuthenticationToken(principal, List.of(new SimpleGrantedAuthority("ROLE_USER")), "fortytwo")));
        session.setAttribute(SessionClockFilter.STARTED, started);
        session.setAttribute(SessionClockFilter.LAST_ACTIVE, lastActive);
        sessions.save(session);
        return session;
    }

    private static Cookie cookie(Session session) {
        return new Cookie("SESSION", Base64.getEncoder().encodeToString(session.getId().getBytes(StandardCharsets.UTF_8)));
    }

    private Instant lastActive(Session session) {
        return ((Session) sessions.findById(session.getId())).getAttribute(SessionClockFilter.LAST_ACTIVE);
    }

    @Autowired
    SecondFactorSessions signIns;

    /** Code review NIT: signing in again on the same session starts its clocks and device afresh. */
    @Test
    void aNewSignInStartsTheClocksAgain() {
        Instant old = Instant.now().minus(Duration.ofDays(20));
        var session = new org.springframework.mock.web.MockHttpSession();
        session.setAttribute(SessionClockFilter.STARTED, old);
        session.setAttribute(SessionClockFilter.LAST_ACTIVE, old);
        session.setAttribute(pt.vclubroom.identity.application.SessionRevocationService.USER_AGENT, "First browser");
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setSession(session);
        request.addHeader("User-Agent", "Second browser");
        UUID user = UUID.randomUUID();
        var principal = new ClubroomOAuth2User(user, "again-" + user.toString().substring(0, 8), false);
        boolean needsCode = signIns.signIn(new OAuth2AuthenticationToken(principal, List.of(new SimpleGrantedAuthority("ROLE_USER")),
            "fortytwo"), request, new org.springframework.mock.web.MockHttpServletResponse());
        assertThat(needsCode).isFalse();
        assertThat((Instant) session.getAttribute(SessionClockFilter.STARTED)).isAfter(old.plus(Duration.ofDays(19)));
        assertThat((Instant) session.getAttribute(SessionClockFilter.LAST_ACTIVE))
            .isEqualTo(session.getAttribute(SessionClockFilter.STARTED));
        assertThat(session.getAttribute(pt.vclubroom.identity.application.SessionRevocationService.USER_AGENT)).isEqualTo("Second browser");
    }

    @Test
    void theHeartbeatDoesntKeepASessionAliveButThePersonDoes() throws Exception {
        Instant hourAgo = Instant.now().minus(Duration.ofHours(1));
        Session session = signedIn(UUID.randomUUID(), hourAgo, hourAgo);
        mvc.perform(get(WhoAmIController.PATH).cookie(cookie(session))
                .header("X-Vc-Original-Method", "PUT").header("X-Vc-Original-Uri", "/api/me/presence"))
            .andExpect(header().string("X-Vc-Auth", "session"));
        assertThat(lastActive(session)).isEqualTo(hourAgo);
        mvc.perform(get(WhoAmIController.PATH).cookie(cookie(session)).header("X-Vc-Background", "1")
                .header("X-Vc-Original-Method", "GET").header("X-Vc-Original-Uri", "/api/notifications?unread"))
            .andExpect(header().string("X-Vc-Auth", "session"));
        assertThat(lastActive(session)).isEqualTo(hourAgo);
        mvc.perform(get(WhoAmIController.PATH).cookie(cookie(session))
                .header("X-Vc-Original-Method", "GET").header("X-Vc-Original-Uri", "/api/clubs?sort=active"))
            .andExpect(header().string("X-Vc-Auth", "session"));
        assertThat(lastActive(session)).isAfter(hourAgo);
    }

    @Test
    void anIdleOrTooOldSessionEndsAndItsPushesWithIt() throws Exception {
        Instant now = Instant.now();
        UUID idleUser = UUID.randomUUID();
        Session idle = signedIn(idleUser, now.minus(Duration.ofDays(15)), now.minus(Duration.ofDays(15)));
        Session old = signedIn(UUID.randomUUID(), now.minus(Duration.ofDays(15)), now.minus(Duration.ofMinutes(1)));
        for (Session s : List.of(idle, old)) {
            mvc.perform(get(WhoAmIController.PATH).cookie(cookie(s))
                    .header("X-Vc-Original-Method", "GET").header("X-Vc-Original-Uri", "/api/clubs"))
                .andExpect(header().string("X-Vc-Auth", "anonymous"));
            assertThat(sessions.findById(s.getId())).isNull();
        }
        mvc.perform(get("/api/me/sign-in-methods").cookie(cookie(idle))).andExpect(status().isUnauthorized());
        assertThat(jdbc.queryForObject("""
            select count(*) from outbox.messages where kind = 'identity.signed_out' and payload->>'userId' = ?""",
            Integer.class, idleUser.toString())).isEqualTo(1);
    }

    @Test
    void onlyNginxsWordCountsForTheRustRoutes() {
        MockHttpServletRequest bare = new MockHttpServletRequest("GET", WhoAmIController.PATH);
        assertThat(SessionClockFilter.byPerson(bare)).isFalse();
        MockHttpServletRequest socket = new MockHttpServletRequest("GET", "/ws/123/abc/websocket");
        assertThat(SessionClockFilter.byPerson(socket)).isFalse();
        assertThat(SessionClockFilter.byPerson(new MockHttpServletRequest("POST", "/api/channels/x/posts"))).isTrue();
        // #1188 (the code review): the heartbeat behind nginx, however its path is spelled, isn't someone's activity
        for (String spelled : java.util.List.of("/api/me/presence", "/api//me/presence", "/api/me/%70resence",
                                                "/api/me/presence;x=1", "/api/me/presence?at=1")) {
            MockHttpServletRequest heartbeat = new MockHttpServletRequest("GET", WhoAmIController.PATH);
            heartbeat.addHeader("X-Vc-Original-Method", "PUT");
            heartbeat.addHeader("X-Vc-Original-Uri", spelled);
            assertThat(SessionClockFilter.byPerson(heartbeat)).as(spelled).isFalse();
        }
    }

    /**
     * The code review on #1188: nginx sets the original-request headers on the whoami subrequest only, so on any other
     * request they're the client's own. A request can't call itself a heartbeat with them: they're read on whoami alone.
     */
    @Test
    void aClientsOwnOriginalRequestHeadersAreIgnored() {
        MockHttpServletRequest posted = new MockHttpServletRequest("POST", "/api/channels/x/posts");
        posted.addHeader("X-Vc-Original-Method", "PUT");
        posted.addHeader("X-Vc-Original-Uri", "/api/me/presence");
        assertThat(SessionClockFilter.byPerson(posted)).isTrue();
        MockHttpServletRequest heartbeat = new MockHttpServletRequest("PUT", "/api/me/presence");
        heartbeat.addHeader("X-Vc-Original-Method", "POST");
        heartbeat.addHeader("X-Vc-Original-Uri", "/api/channels/x/posts");
        assertThat(SessionClockFilter.byPerson(heartbeat)).isFalse();
        MockHttpServletRequest whoami = new MockHttpServletRequest("GET", WhoAmIController.PATH);
        whoami.addHeader("X-Vc-Original-Method", "PUT");
        whoami.addHeader("X-Vc-Original-Uri", "/api/me/presence?x=1");
        assertThat(SessionClockFilter.byPerson(whoami)).isFalse();                // nginx's word, there
    }
}
