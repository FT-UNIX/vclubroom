package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.xsrf;

import jakarta.servlet.http.Cookie;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.web.servlet.MockMvc;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.application.RustSessions;
import pt.vclubroom.identity.application.SessionRevocationService;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * #1610 B (FP-2, #597 §1): Java reads, checks, keeps and revokes the Rust backend's session records exactly as
 * backend-rs/ARCHITECTURE.md §16 and its test vector say, so a rollback during the cut-over week keeps everyone in.
 * Records are written here as Rust will write them: no Rust session exists yet.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class RustSessionsIntegrationTests {

    private static final Path CONTRACTS = Path.of("..", "backend-rs", "contracts");

    @Autowired
    pt.vclubroom.shared.config.Cutover cutover;

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    RustSessions sessions;

    @Autowired
    SessionRevocationService revocation;

    @Autowired
    StringRedisTemplate redis;

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

    private final ObjectMapper json = new ObjectMapper();

    private User person(String name, PlatformRole role) {
        String login = "rs-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", role, Instant.now()));
    }

    private static String at(Instant instant) {
        return RustSessions.INSTANT.format(instant);
    }

    /** A record as Rust writes it (MULTI: HSET, PEXPIRE, SADD), for a new random cookie; the cookie. */
    private Cookie record(UUID user, Map<String, String> changes) {
        String cookie = UUID.randomUUID().toString().replace("-", "") + UUID.randomUUID().toString().replace("-", "");
        String hash = RustSessions.hash(cookie);
        Instant now = Instant.now();
        Map<String, String> fields = new HashMap<>(Map.of("v", "1", "userId", user.toString(), "factor", "done",
            "started", at(now.minus(Duration.ofHours(1))), "lastActive", at(now.minus(Duration.ofMinutes(5))),
            "authTime", at(now.minus(Duration.ofHours(1))), "amr", "pwd", "lastProof", at(now.minus(Duration.ofHours(1)))));
        fields.putAll(changes);
        fields.values().removeIf(v -> v == null || v.isEmpty());
        redis.opsForHash().putAll("vclubroom:rs:session:" + hash, fields);
        redis.expire("vclubroom:rs:session:" + hash, Duration.ofDays(14));
        redis.opsForSet().add("vclubroom:rs:user:" + user, hash);
        return new Cookie(RustSessions.COOKIE, cookie);
    }

    @Test
    void theSharedScriptAndVectorAreTheOnesRustReads() throws Exception {
        assertThat(Files.readString(Path.of("src", "main", "resources", "contracts", "rust-session-touch.lua")))
            .as("Java's copy of the update script").isEqualTo(Files.readString(CONTRACTS.resolve("rust-session-touch.lua")));
        JsonNode vector = json.readTree(Files.readString(CONTRACTS.resolve("rust-session-v1.json")));
        assertThat(RustSessions.hash(vector.get("cookie").asString())).isEqualTo(vector.get("sha256").asString());
        assertThat(vector.get("cookieName").asString()).isEqualTo(RustSessions.COOKIE);
        Map<String, String> base = new HashMap<>();
        vector.get("record").properties().forEach(e -> base.put(e.getKey(), e.getValue().asString()));
        for (JsonNode verdict : vector.get("verdicts")) {
            Map<String, String> fields = new HashMap<>(base);
            if (verdict.has("change")) {
                verdict.get("change").properties().forEach(e -> fields.put(e.getKey(), e.getValue().asString()));
            }
            org.springframework.test.util.ReflectionTestUtils.setField(cutover, "at",          // #634: a case may set a cut-over
                verdict.has("cutover") ? Instant.parse(verdict.get("cutover").asString()) : null);
            RustSessions.Verdict got = sessions.judge(new RustSessions.Record(vector.get("sha256").asString(), fields),
                Instant.parse(verdict.get("now").asString()));
            String why = verdict.path("why").asString();
            RustSessions.Verdict want = verdict.get("accepted").asBoolean() ? RustSessions.Verdict.ACCEPTED
                : "pending".equals(why) ? RustSessions.Verdict.PENDING
                : "ended-update".equals(why) ? RustSessions.Verdict.ENDED_BY_UPDATE : RustSessions.Verdict.REFUSED;
            assertThat(got).as(verdict.toString()).isEqualTo(want);
        }
        org.springframework.test.util.ReflectionTestUtils.setField(cutover, "at", null);
    }

    /**
     * #634 code review: a converted login from before the cut-over, past its 7 days, ends on the Java side too, with the
     * answer a Java login gets (401 SESSION_ENDED_BY_UPDATE on /api/me), and the touch script never times it past its carry.
     */
    @Test
    void aRustSessionFromBeforeTheCutOverEndsWithItsCarry() throws Exception {
        User ana = person("Ana", PlatformRole.USER);
        Instant now = Instant.now();
        try {
            org.springframework.test.util.ReflectionTestUtils.setField(cutover, "at", now.minus(Duration.ofDays(6)));
            Cookie carried = record(ana.id(), Map.of("started", at(now.minus(Duration.ofDays(8))),
                "clockFrom", at(now.minus(Duration.ofDays(6)).plus(Duration.ofMinutes(1)))));
            mvc.perform(get("/api/me").cookie(carried)).andExpect(status().isOk());
            Long left = redis.getExpire("vclubroom:rs:session:" + RustSessions.hash(carried.getValue()),
                java.util.concurrent.TimeUnit.SECONDS);
            assertThat(left).as("no longer than the cut-over + 7 d").isLessThanOrEqualTo(Duration.ofDays(1).toSeconds() + 5);
            org.springframework.test.util.ReflectionTestUtils.setField(cutover, "at", now.minus(Duration.ofDays(7)).minusSeconds(1));
            mvc.perform(get("/api/me").cookie(carried)).andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("SESSION_ENDED_BY_UPDATE"));
            assertThat(redis.hasKey("vclubroom:rs:session:" + RustSessions.hash(carried.getValue()))).as("the record went").isFalse();
        } finally {
            org.springframework.test.util.ReflectionTestUtils.setField(cutover, "at", null);
        }
    }

    @Test
    void aRustSessionSignsTheRequestInAndActivityKeepsIt() throws Exception {
        User ana = person("Ana", PlatformRole.USER);
        Cookie cookie = record(ana.id(), Map.of());
        String key = "vclubroom:rs:session:" + RustSessions.hash(cookie.getValue());
        String before = (String) redis.opsForHash().get(key, "lastActive");
        var me = mvc.perform(get("/api/me").cookie(cookie)).andExpect(status().isOk()).andExpect(jsonPath("$.id").value(ana.id().toString()))
            .andReturn().getResponse();
        assertThat(me.getCookie("SESSION")).as("a Rust-signed request starts no Java session").isNull();
        assertThat((String) redis.opsForHash().get(key, "lastActive")).as("lastActive moved on").isGreaterThan(before);
        mvc.perform(get("/internal/whoami").cookie(cookie)).andExpect(header().string("X-Vc-Auth", "session"))
            .andExpect(header().string("X-Vc-User-Id", ana.id().toString()))
            .andExpect(header().exists("X-Vc-Last-Proof"));
    }

    /**
     * A confirmation on a request a Rust session signs (a Rust login, or a Java one the sign-in check converted) goes
     * into that record, which both backends read the proof from; before, it went to the Java login only and the record's
     * proof stayed at the sign-in, so 10 minutes later "Confirm it's you" kept asking again.
     */
    @Test
    void confirmingItsYouOnARustSessionFreshensItsRecord() throws Exception {
        User ana = person("Ana", PlatformRole.USER);
        Cookie cookie = record(ana.id(), Map.of());                                     // proven an hour ago
        String key = "vclubroom:rs:session:" + RustSessions.hash(cookie.getValue());
        mvc.perform(post("/api/me/sessions/log-out-others").cookie(cookie).with(xsrf(mvc)))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("SIGN_IN_AGAIN"));
        Instant asked = Instant.now().minusMillis(1);
        var confirmed = mvc.perform(post("/api/me/confirm-identity").cookie(cookie).with(xsrf(mvc))
                .contentType(org.springframework.http.MediaType.APPLICATION_JSON).content("{\"password\":\"x\"}"))
            .andExpect(status().isNoContent()).andReturn().getResponse();
        assertThat(confirmed.getCookie("SESSION")).as("a Rust-signed request starts no Java session").isNull();
        assertThat(Instant.parse((String) redis.opsForHash().get(key, "lastProof"))).isAfter(asked);
        mvc.perform(get("/internal/whoami").cookie(cookie))
            .andExpect(header().string("X-Vc-Last-Proof", org.hamcrest.Matchers.not("")));
        mvc.perform(post("/api/me/sessions/log-out-others").cookie(cookie).with(xsrf(mvc))).andExpect(status().isOk());
    }

    @Test
    void whatTheRecordOrTheAccountRefuses() throws Exception {
        User ana = person("Ana", PlatformRole.USER);
        Instant now = Instant.now();
        mvc.perform(get("/api/me").cookie(record(ana.id(), Map.of("v", "2")))).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/me").cookie(record(ana.id(), Map.of("lastActive", at(now.minus(Duration.ofDays(15)))))))
            .andExpect(status().isUnauthorized());                                         // idle
        mvc.perform(get("/api/me").cookie(record(ana.id(), Map.of("started", at(now.minus(Duration.ofDays(15)))))))
            .andExpect(status().isUnauthorized());                                         // absolute
        // #618: a login carried over from 1.4.3 counts its 14 days from clockFrom, and the shared script times it so
        Cookie carried = record(ana.id(), Map.of("started", at(now.minus(Duration.ofDays(40))),
            "clockFrom", at(now.minus(Duration.ofHours(1)))));
        mvc.perform(get("/api/me").cookie(carried)).andExpect(status().isOk());
        Long left = redis.getExpire("vclubroom:rs:session:" + RustSessions.hash(carried.getValue()),
            java.util.concurrent.TimeUnit.SECONDS);
        assertThat(left).as("its TTL runs to clockFrom + 14 d").isGreaterThan(Duration.ofDays(13).toSeconds());
        Cookie waiting = record(ana.id(), Map.of("factor", "pending"));
        mvc.perform(get("/api/me").cookie(waiting)).andExpect(status().isUnauthorized());
        mvc.perform(get("/internal/whoami").cookie(waiting)).andExpect(header().string("X-Vc-Auth", "second-factor-pending"))
            .andExpect(header().string("X-Vc-User-Id", ana.id().toString()));
        User eve = person("Eve", PlatformRole.USER);
        Cookie disabled = record(eve.id(), Map.of());
        jdbc.update("update identity.users set status = 'DISABLED' where id = ?", eve.id());
        mvc.perform(get("/api/me").cookie(disabled)).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/me").cookie(new Cookie(RustSessions.COOKIE, "nothing-like-it"))).andExpect(status().isUnauthorized());
    }

    @Test
    void revokingEveryoneElseKeepsTheRustSessionAskingAndLogoutEndsIt() throws Exception {
        User ana = person("Ana", PlatformRole.USER);
        Cookie mine = record(ana.id(), Map.of());
        Cookie other = record(ana.id(), Map.of());
        int gone = revocation.revokeAllExcept(ana.id(), SessionRevocationService.RUST + RustSessions.hash(mine.getValue()));
        assertThat(gone).isEqualTo(1);
        assertThat(jdbc.queryForObject("""
            select count(*) from outbox.messages where kind = 'identity.signed_out' and payload->>'userId' = ?
               and payload->>'keptSessionHash' = ?""", Integer.class, ana.id().toString(), RustSessions.hash(mine.getValue())))
            .as("the kept Rust session by its record's hash, as its push devices are named").isEqualTo(1);
        mvc.perform(get("/api/me").cookie(other)).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/me").cookie(mine)).andExpect(status().isOk());
        mvc.perform(post("/api/auth/logout").cookie(mine).with(xsrf(mvc))).andExpect(status().isNoContent())
            .andExpect(header().stringValues("Set-Cookie", org.hamcrest.Matchers.hasItem(
                org.hamcrest.Matchers.startsWith(RustSessions.COOKIE + "=; Path=/; Max-Age=0"))));
        mvc.perform(get("/api/me").cookie(mine)).andExpect(status().isUnauthorized());
        assertThat(redis.opsForSet().members("vclubroom:rs:user:" + ana.id())).isEmpty();
        assertThat(jdbc.queryForObject("""
            select count(*) from outbox.messages where kind = 'identity.signed_out' and payload->>'userId' = ?
               and payload->>'sessionHash' = ?""", Integer.class, ana.id().toString(), RustSessions.hash(mine.getValue())))
            .as("the logout tells the push service, by the record's hash").isEqualTo(1);
    }

    /** A Java login: its SESSION cookie (the person's password is "x"). */
    private Cookie login(User user) throws Exception {
        return mvc.perform(post("/api/auth/login").with(xsrf(mvc)).contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                .content("{\"username\":\"%s\",\"password\":\"x\"}".formatted(user.login())))
            .andExpect(status().isOk()).andReturn().getResponse().getCookie("SESSION");
    }

    private static String javaId(Cookie session) {
        return new String(java.util.Base64.getDecoder().decode(session.getValue()), java.nio.charset.StandardCharsets.UTF_8);
    }

    private Integer signedOuts(UUID user) {
        return jdbc.queryForObject("select count(*) from outbox.messages where kind = 'identity.signed_out' and payload->>'userId' = ?",
            Integer.class, user.toString());
    }

    /**
     * #597 C1 (the code review's M1): once Rust has turned a Java login into a Rust session (the converted mark names
     * it), Java drops its own session the first time the browser shows both, without the signed-out cleanup (the
     * pushes moved to the Rust session), and the browser drops SESSION. A mark naming another good session changes
     * nothing.
     */
    @Test
    void aJavaLoginTurnedIntoARustSessionGoesQuietlyWhenBothAreShown() throws Exception {
        User ana = person("Ana", PlatformRole.USER);
        Cookie java = login(ana);
        Cookie rust = record(ana.id(), Map.of());
        Cookie other = record(ana.id(), Map.of());
        String id = javaId(java);
        redis.opsForValue().set("vclubroom:rs:converted:" + id, RustSessions.hash(other.getValue()), Duration.ofMinutes(5));
        mvc.perform(get("/api/me").cookie(java, rust)).andExpect(status().isOk());
        assertThat(redis.hasKey("vclubroom:session:sessions:expires:" + id)).as("not this browser's Rust session: kept").isTrue();
        Integer before = signedOuts(ana.id());
        redis.opsForValue().set("vclubroom:rs:converted:" + id, RustSessions.hash(rust.getValue()), Duration.ofMinutes(5));
        var answer = mvc.perform(get("/api/me").cookie(java, rust)).andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(ana.id().toString())).andReturn().getResponse();
        assertThat(answer.getCookie("SESSION")).isNotNull().extracting(Cookie::getMaxAge).isEqualTo(0);
        // Spring's indexed store keeps a deleted session's hash a few minutes; its "alive" key is what goes
        assertThat(redis.hasKey("vclubroom:session:sessions:expires:" + id)).as("the Java session went").isFalse();
        assertThat(signedOuts(ana.id())).as("no signed-out cleanup: its pushes live on").isEqualTo(before);
        mvc.perform(get("/api/me").cookie(java)).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/me").cookie(rust)).andExpect(status().isOk());
    }

    /**
     * #1793 B: a login is converted once. Once the Rust session it became has ended (here: its record is gone, as after a
     * logout or an end from Settings), the Java login ends too, alone or with a Rust cookie, and never signs anyone in
     * again.
     */
    @Test
    void aJavaLoginWhoseRustSessionEndedNeverComesBack() throws Exception {
        User ana = person("Ana", PlatformRole.USER);
        Cookie java = login(ana);
        Cookie rust = record(ana.id(), Map.of());
        String id = javaId(java);
        redis.opsForValue().set("vclubroom:rs:converted:" + id, RustSessions.hash(rust.getValue()), Duration.ofMinutes(5));
        redis.delete("vclubroom:rs:session:" + RustSessions.hash(rust.getValue()));
        Integer before = signedOuts(ana.id());
        mvc.perform(get("/api/me").cookie(java)).andExpect(status().isUnauthorized());
        assertThat(redis.hasKey("vclubroom:session:sessions:expires:" + id)).as("the Java session went").isFalse();
        assertThat(signedOuts(ana.id())).as("no signed-out cleanup: the Rust session's end did it").isEqualTo(before);
        mvc.perform(get("/api/me").cookie(java, rust)).andExpect(status().isUnauthorized());
    }

    /**
     * #1793 A: Settings › Security lists the person's Rust sessions next to the Java ones (the record's hash as the id,
     * the current one marked), and ends one: its record and index entry go, and its pushes stop. Someone else's, or an
     * id that isn't a hash, is not found.
     */
    @Test
    void settingsListsAndEndsRustSessions() throws Exception {
        User ana = person("Ana", PlatformRole.USER);
        Cookie java = login(ana);
        Cookie phone = record(ana.id(), Map.of("userAgent",
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1"));
        Cookie laptop = record(ana.id(), Map.of());
        Cookie ended = record(ana.id(), Map.of("lastActive", at(Instant.now().minus(Duration.ofDays(30)))));
        String phoneHash = RustSessions.hash(phone.getValue());
        String laptopHash = RustSessions.hash(laptop.getValue());

        mvc.perform(get("/api/me/sessions").cookie(laptop)).andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(3))
            .andExpect(jsonPath("$[0].id").value(laptopHash)).andExpect(jsonPath("$[0].current").value(true))
            .andExpect(jsonPath("$[?(@.id == '%s')].current", phoneHash).value(false))
            .andExpect(jsonPath("$[?(@.id == '%s')]", RustSessions.hash(ended.getValue())).isEmpty());
        mvc.perform(get("/api/me/sessions").cookie(java)).andExpect(status().isOk())
            .andExpect(jsonPath("$[0].current").value(true)).andExpect(jsonPath("$[0].id").value(org.hamcrest.Matchers.not(laptopHash)));

        User bea = person("Bea", PlatformRole.USER);
        Cookie beas = record(bea.id(), Map.of());
        mvc.perform(delete("/api/me/sessions/" + RustSessions.hash(beas.getValue())).cookie(laptop).with(xsrf(mvc)))
            .andExpect(status().isNotFound());
        mvc.perform(delete("/api/me/sessions/*").cookie(laptop).with(xsrf(mvc))).andExpect(status().isNotFound());

        Integer before = signedOuts(ana.id());
        mvc.perform(delete("/api/me/sessions/" + phoneHash).cookie(laptop).with(xsrf(mvc))).andExpect(status().isNoContent());
        assertThat(redis.hasKey("vclubroom:rs:session:" + phoneHash)).isFalse();
        assertThat(redis.opsForSet().isMember("vclubroom:rs:user:" + ana.id(), phoneHash)).isFalse();
        assertThat(signedOuts(ana.id())).as("its pushes stop").isEqualTo(before + 1);
        mvc.perform(get("/api/me").cookie(phone)).andExpect(status().isUnauthorized());
        mvc.perform(delete("/api/me/sessions/" + phoneHash).cookie(laptop).with(xsrf(mvc))).andExpect(status().isNotFound());
        assertThat(redis.hasKey("vclubroom:rs:session:" + RustSessions.hash(beas.getValue()))).as("Bea's stays").isTrue();
    }

    /**
     * #1839: ending everyone else's sessions but this Java login's (a password change, "Log out other devices") keeps
     * the Rust session Rust turned this login into: it's the same browser. Push keeps that record's hash, where the
     * conversion moved its devices; every other session still ends.
     */
    @Test
    void aKeptJavaLoginKeepsTheRustSessionItBecame() throws Exception {
        User ana = person("Ana", PlatformRole.USER);
        Cookie java = login(ana);
        Cookie became = record(ana.id(), Map.of());
        Cookie other = record(ana.id(), Map.of());
        String id = javaId(java);
        String becameHash = RustSessions.hash(became.getValue());
        redis.opsForValue().set("vclubroom:rs:converted:" + id, becameHash, Duration.ofMinutes(5));
        revocation.revokeAllExcept(ana.id(), id);
        assertThat(redis.hasKey("vclubroom:rs:session:" + becameHash)).as("the browser's own Rust session stays").isTrue();
        assertThat(redis.hasKey("vclubroom:rs:session:" + RustSessions.hash(other.getValue()))).isFalse();
        String kept = jdbc.queryForObject("""
            select payload->>'keptSessionHash' from outbox.messages where kind = 'identity.signed_out'
              and payload->>'userId' = ? order by created_at desc limit 1""", String.class, ana.id().toString());
        assertThat(kept).as("its push devices moved there").isEqualTo(becameHash);
    }

    /** #597 C1: a browser with both cookies, signed in by its Java one, logs out of both: no Rust session stays. */
    @Test
    void loggingOutEndsTheRustSessionTheBrowserAlsoHolds() throws Exception {
        User ana = person("Ana", PlatformRole.USER);
        Cookie java = login(ana);
        Cookie rust = record(ana.id(), Map.of());
        mvc.perform(post("/api/auth/logout").cookie(java, rust).with(xsrf(mvc))).andExpect(status().isNoContent())
            .andExpect(header().stringValues("Set-Cookie", org.hamcrest.Matchers.hasItem(
                org.hamcrest.Matchers.startsWith(RustSessions.COOKIE + "=; Path=/; Max-Age=0"))));
        assertThat(redis.hasKey("vclubroom:rs:session:" + RustSessions.hash(rust.getValue()))).isFalse();
        assertThat(redis.opsForSet().members("vclubroom:rs:user:" + ana.id())).isEmpty();
        mvc.perform(get("/api/me").cookie(rust)).andExpect(status().isUnauthorized());
    }

    /** The review's must-fix: an update never brings back a revoked record, and two updates never lose each other's. */
    @Test
    void updatesNeverResurrectAndNeverLoseEachOther() {
        User ana = person("Ana", PlatformRole.USER);
        Cookie cookie = record(ana.id(), Map.of());
        RustSessions.Record read = sessions.read(cookie.getValue()).orElseThrow();
        Instant now = Instant.now();
        // two writers: lastActive from one, lastProof from the other; both stay
        sessions.touch(read, now, Map.of("lastActive", at(now)));
        sessions.touch(read, now, Map.of("lastProof", at(now)));
        RustSessions.Record after = sessions.read(cookie.getValue()).orElseThrow();
        assertThat(after.fields()).containsEntry("lastActive", at(now)).containsEntry("lastProof", at(now));
        // lastActive never moves back
        sessions.touch(read, now, Map.of("lastActive", at(now.minus(Duration.ofMinutes(1)))));
        assertThat(sessions.read(cookie.getValue()).orElseThrow().fields()).containsEntry("lastActive", at(now));
        // read, revoked meanwhile, then written back: stays gone
        sessions.revoke(read.hash(), ana.id());
        assertThat(sessions.touch(read, now, Map.of("lastActive", at(now.plusSeconds(1))))).isFalse();
        assertThat(redis.hasKey("vclubroom:rs:session:" + read.hash())).isFalse();
    }
}
