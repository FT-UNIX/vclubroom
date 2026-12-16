package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.xsrf;

import jakarta.servlet.http.Cookie;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.Base64;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.http.MediaType;
import org.springframework.session.Session;
import org.springframework.session.SessionRepository;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.shared.config.Cutover;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.infrastructure.security.SessionClockFilter;
import pt.vclubroom.identity.persistence.UserRepository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * #1610, the switch day's server side, on Java first (#597 step 1, the bridge release): /api/me's sessionEndsAt only
 * for a login carried over from before the cut-over; such a login past its 7 days answered 401
 * SESSION_ENDED_BY_UPDATE, and a stale cookie told so for 14 days after; the update card for older accounts, once; and
 * vc:handoff as the Rust backend will read it from Redis. Nothing happens while no cut-over is set.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class SwitchDayIntegrationTests {

    private static final String ENDED = "SESSION_ENDED_BY_UPDATE";

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    Cutover cutover;

    @Autowired
    SessionRepository<? extends Session> sessions;

    @Autowired
    RedisConnectionFactory redis;

    @Autowired
    ObjectMapper json;

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

    @Autowired
    pt.vclubroom.identity.application.ReleaseStarts releases;

    /** U-321: "v1.5.2" is the 1.5 line; other versions record nothing. */
    @Test
    void releaseLinesAreMajorDotMinor() {
        assertThat(pt.vclubroom.identity.application.ReleaseStarts.line("v1.5.2")).isEqualTo("1.5");
        assertThat(pt.vclubroom.identity.application.ReleaseStarts.line("local")).isNull();
        assertThat(pt.vclubroom.identity.application.ReleaseStarts.line("main@abc123")).isNull();
    }

    private User ada;

    @BeforeEach
    void person() {
        String login = "sw-" + UUID.randomUUID().toString().substring(0, 8);
        ada = users.save(User.createLocal(login, "Ada", login + "@example.test", "{noop}secret", PlatformRole.USER,
            Instant.now().minus(Duration.ofDays(60))));
    }

    @AfterEach
    void noCutover() {
        cut(null);
    }

    private void cut(Instant at) {
        ReflectionTestUtils.setField(cutover, "at", at);
    }

    private Cookie signIn() throws Exception {
        Cookie cookie = mvc.perform(post("/api/auth/login").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"%s\",\"password\":\"secret\"}".formatted(ada.login())))
            .andExpect(status().isOk()).andReturn().getResponse().getCookie("SESSION");
        me(cookie).andExpect(status().isOk());                               // the first request: started, the handoff
        return cookie;
    }

    private static String id(Cookie cookie) {
        return new String(Base64.getDecoder().decode(cookie.getValue()), StandardCharsets.UTF_8);
    }

    /** As if this login had started then (before a cut-over in the past). */
    @SuppressWarnings({"unchecked", "rawtypes"})
    private void startedAt(Cookie cookie, Instant at) {
        Session session = sessions.findById(id(cookie));
        session.setAttribute("vclubroom.started", at);
        ((SessionRepository) sessions).save(session);
    }

    private ResultActions me(Cookie cookie) throws Exception {
        return mvc.perform(get("/api/me").cookie(cookie));
    }

    @Test
    void sessionEndsAtIsOnlyACarriedOverLoginsEnd() throws Exception {
        Cookie cookie = signIn();
        me(cookie).andExpect(jsonPath("$.sessionEndsAt").doesNotExist());     // no cut-over: nothing
        // FP-1: a cut-over set ahead of time changes nothing until it comes
        cut(Instant.now().plus(Duration.ofHours(1)));
        me(cookie).andExpect(jsonPath("$.sessionEndsAt").doesNotExist());
        // once it has passed: this login started before it, and the account is older too
        startedAt(cookie, Instant.now().minus(Duration.ofHours(1)));
        Instant passed = Instant.now().minus(Duration.ofSeconds(1)).truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
        cut(passed);
        me(cookie).andExpect(jsonPath("$.sessionEndsAt").value(passed.plus(Duration.ofDays(7)).toString()))
            .andExpect(jsonPath("$.updateCardDue").value(false));             // U-321: the card follows the release
        cut(Instant.now().minus(Duration.ofMinutes(1)));                      // logins after the cut-over: none
        Cookie after = signIn();
        me(after).andExpect(status().isOk()).andExpect(jsonPath("$.sessionEndsAt").doesNotExist());
        // the card: from when 1.5 first started, once, whatever the session
        jdbc.update("delete from identity.release_starts where release = '1.5'");
        jdbc.update("insert into identity.release_starts (release, first_started_at) values ('1.5', ?)",
            java.sql.Timestamp.from(Instant.now().minus(Duration.ofMinutes(5))));
        ((java.util.Map<?, ?>) ReflectionTestUtils.getField(releases, "known")).clear();
        me(after).andExpect(jsonPath("$.updateCardDue").value(true));
        mvc.perform(post("/api/me/update-card/dismiss").cookie(after).with(xsrf(mvc))).andExpect(status().isNoContent());
        me(after).andExpect(jsonPath("$.updateCardDue").value(false));
        jdbc.update("delete from identity.release_starts where release = '1.5'");
    }

    /**
     * #618 code review: a 1.4.3 login never wrote vclubroom.started; its first 1.5 request takes the session's creation
     * as its start, never "now", so a request after the cut-over can't lift it out of the 7 days.
     */
    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void aLoginFromBeforeTheUpdateKeepsItsStartAndStillEnds() throws Exception {
        Cookie cookie = signIn();
        Session session = sessions.findById(id(cookie));                     // as 1.4.3 left it: no start of its own
        session.removeAttribute("vclubroom.started");
        ((SessionRepository) sessions).save(session);
        Instant created = Instant.now().minus(Duration.ofDays(9)).truncatedTo(java.time.temporal.ChronoUnit.MILLIS);
        try (var connection = redis.getConnection()) {
            connection.hashCommands().hSet(("vclubroom:session:sessions:" + id(cookie)).getBytes(StandardCharsets.UTF_8),
                "creationTime".getBytes(StandardCharsets.UTF_8),
                new org.springframework.data.redis.serializer.JdkSerializationRedisSerializer().serialize(created.toEpochMilli()));
        }
        Instant at = Instant.now().minus(Duration.ofHours(1)).truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
        cut(at);
        me(cookie).andExpect(status().isOk()).andExpect(jsonPath("$.sessionEndsAt").value(at.plus(Duration.ofDays(7)).toString()));
        assertThat(sessions.findById(id(cookie)).<Instant>getAttribute("vclubroom.started")).isEqualTo(created);
        me(cookie).andExpect(jsonPath("$.sessionEndsAt").value(at.plus(Duration.ofDays(7)).toString()));   // still carried over
        cut(Instant.now().minus(Duration.ofDays(8)));                         // and once its 7 days are over, it ends
        me(cookie).andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value("SESSION_ENDED_BY_UPDATE"));
    }

    /**
     * #618 code review: a 1.4.3 login older than the 14-day absolute limit (1.4.3 had none) isn't signed out at the update:
     * its 14 days count from its first 1.5 request, and the cut-over's 7 days still apply.
     */
    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void aLongLivedLoginFromBeforeTheUpdateGetsItsSevenDays() throws Exception {
        Cookie cookie = signIn();
        Session session = sessions.findById(id(cookie));
        session.removeAttribute("vclubroom.started");
        ((SessionRepository) sessions).save(session);
        Instant created = Instant.now().minus(Duration.ofDays(40)).truncatedTo(java.time.temporal.ChronoUnit.MILLIS);
        try (var connection = redis.getConnection()) {
            connection.hashCommands().hSet(("vclubroom:session:sessions:" + id(cookie)).getBytes(StandardCharsets.UTF_8),
                "creationTime".getBytes(StandardCharsets.UTF_8),
                new org.springframework.data.redis.serializer.JdkSerializationRedisSerializer().serialize(created.toEpochMilli()));
        }
        Instant at = Instant.now().minus(Duration.ofHours(1)).truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
        cut(at);
        for (int request = 0; request < 3; request++) {                       // the first stamps it; the next two keep it
            me(cookie).andExpect(status().isOk()).andExpect(jsonPath("$.sessionEndsAt").value(at.plus(Duration.ofDays(7)).toString()));
        }
        assertThat(sessions.findById(id(cookie)).<Instant>getAttribute("vclubroom.started")).isEqualTo(created);
        // the handoff tells Rust both clocks: started (the cut-over's) and clockFrom (the 14 days')
        byte[] raw;
        try (var connection = redis.getConnection()) {
            raw = connection.hashCommands().hGet(("vclubroom:session:sessions:" + id(cookie)).getBytes(StandardCharsets.UTF_8),
                "sessionAttr:vc:handoff".getBytes(StandardCharsets.UTF_8));
        }
        int length = ((raw[5] & 0xFF) << 8) | (raw[6] & 0xFF);
        JsonNode handoff = json.readTree(new String(raw, 7, length, StandardCharsets.US_ASCII));
        assertThat(Instant.parse(handoff.get("started").asString())).isEqualTo(created);
        assertThat(Instant.parse(handoff.get("clockFrom").asString())).isAfter(at);
    }

    @Test
    void aCarriedOverLoginPastItsEndIsToldWhyForFourteenDays() throws Exception {
        Instant now = Instant.now();
        Cookie cookie = signIn();
        cut(now.minus(Duration.ofDays(8)));                                   // its 7 days ended yesterday
        startedAt(cookie, now.minus(Duration.ofDays(9)));
        me(cookie).andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value(ENDED))
            .andExpect(header().string("Set-Cookie", org.hamcrest.Matchers.startsWith("SESSION=; Path=/; Max-Age=0")));
        assertThat(sessions.findById(id(cookie))).as("the session is gone").isNull();
        // a fresh visit with the old cookie: still told why, but only on /api/me; public routes don't mind it
        me(cookie).andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value(ENDED));
        mvc.perform(get("/api/notifications").cookie(cookie)).andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.code").value(org.hamcrest.Matchers.not(ENDED)));
        mvc.perform(get("/api/auth/csrf").cookie(cookie)).andExpect(status().is2xxSuccessful());   // not refused
        // the window's edges: 14 days after the end, and not before the end
        cut(now.minus(Duration.ofDays(7 + 14)).minusSeconds(5));
        me(cookie).andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value(org.hamcrest.Matchers.not(ENDED)));
        cut(now.minus(Duration.ofDays(7)).plusSeconds(60));
        me(cookie).andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value(org.hamcrest.Matchers.not(ENDED)));
    }

    @Test
    void whoamiTellsNginxTheLoginEndedWithTheUpdate() throws Exception {
        Instant now = Instant.now();
        Cookie cookie = signIn();
        cut(now.minus(Duration.ofDays(8)));
        startedAt(cookie, now.minus(Duration.ofDays(9)));
        mvc.perform(get("/internal/whoami").cookie(cookie)).andExpect(status().isOk())
            .andExpect(header().string("X-Vc-Auth", "ended-update"));
    }

    @Test
    void aLoginAfterTheCutoverIsNeverEndedByIt() throws Exception {
        cut(Instant.now().minus(Duration.ofDays(30)));
        Cookie cookie = signIn();
        me(cookie).andExpect(status().isOk()).andExpect(jsonPath("$.sessionEndsAt").doesNotExist());
    }

    /**
     * #1611 SWW-4: public pages read when carried-over logins end from the changelog, signed in or not; FP-1: only once
     * the cut-over has passed, never a date set ahead of time.
     */
    @Test
    void theChangelogSaysWhenCarriedOverLoginsEnd() throws Exception {
        mvc.perform(get("/api/public/changelog")).andExpect(status().isOk()).andExpect(jsonPath("$.sessionsEndAt").doesNotExist());
        cut(Instant.now().plus(Duration.ofHours(1)));
        mvc.perform(get("/api/public/changelog")).andExpect(jsonPath("$.sessionsEndAt").doesNotExist());
        Instant at = Instant.parse("2026-12-01T10:00:00Z");
        cut(at);
        mvc.perform(get("/api/public/changelog")).andExpect(jsonPath("$.sessionsEndAt").value("2026-12-08T10:00:00Z"));
    }

    /**
     * #597 C1: the login's own answer already carries the handoff, so the app's first Rust route after signing in (it
     * may race GET /api/me) finds the person signed in.
     */
    @Test
    void theLoginItselfWritesTheHandoff() throws Exception {
        Cookie cookie = mvc.perform(post("/api/auth/login").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"%s\",\"password\":\"secret\"}".formatted(ada.login())))
            .andExpect(status().isOk()).andReturn().getResponse().getCookie("SESSION");
        byte[] raw;
        try (var connection = redis.getConnection()) {
            raw = connection.hashCommands().hGet(("vclubroom:session:sessions:" + id(cookie)).getBytes(StandardCharsets.UTF_8),
                "sessionAttr:vc:handoff".getBytes(StandardCharsets.UTF_8));
        }
        assertThat(raw).as("handed off by the login request, before any other").isNotNull();
        int length = ((raw[5] & 0xFF) << 8) | (raw[6] & 0xFF);
        JsonNode handoff = json.readTree(new String(raw, 7, length, StandardCharsets.US_ASCII));
        assertThat(handoff.get("userId").asString()).isEqualTo(ada.id().toString());
        assertThat(handoff.get("authTime").isNull()).isFalse();
        assertThat(handoff.get("started").isNull()).as("started falls back to the sign-in").isFalse();
    }

    /** #597 UD-2: what Rust reads, byte for byte: a JDK-serialized java.lang.String holding the JSON. */
    @Test
    void theHandoffIsAJsonStringInRedis() throws Exception {
        Cookie cookie = signIn();
        byte[] raw;
        try (var connection = redis.getConnection()) {
            raw = connection.hashCommands().hGet(("vclubroom:session:sessions:" + id(cookie)).getBytes(StandardCharsets.UTF_8),
                "sessionAttr:vc:handoff".getBytes(StandardCharsets.UTF_8));
        }
        assertThat(raw).isNotNull();
        assertThat(Arrays.copyOf(raw, 5)).containsExactly(0xAC, 0xED, 0x00, 0x05, 0x74);
        int length = ((raw[5] & 0xFF) << 8) | (raw[6] & 0xFF);
        assertThat(raw.length).isEqualTo(7 + length);
        JsonNode handoff = json.readTree(new String(raw, 7, length, StandardCharsets.US_ASCII));
        assertThat(handoff.get("v").asInt()).isEqualTo(1);
        assertThat(handoff.get("factor").asString()).isEqualTo("done");
        assertThat(handoff.get("userId").asString()).isEqualTo(ada.id().toString());
        assertThat(handoff.get("amr").asString()).isEqualTo("pwd");
        for (String at : new String[] {"started", "lastActive", "authTime", "lastProof"}) {
            assertThat(handoff.get(at).asString()).as(at).matches("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z");
        }
        assertThat(handoff.get("lastProof").asString()).as("the last proof: the sign-in").isEqualTo(handoff.get("authTime").asString());
        assertThat(handoff.has("mustChange") || handoff.has("heldBack") || handoff.has("status")).isFalse();
        assertThat(handoff.has("clockFrom")).as("only a login carried over from 1.4.3 has one").isFalse();
        assertThat(SessionClockFilter.HANDOFF).isEqualTo("vc:handoff");
    }
}
