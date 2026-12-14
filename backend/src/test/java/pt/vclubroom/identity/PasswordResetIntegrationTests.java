package pt.vclubroom.identity;

import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.xsrf;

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
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/** E37-S03: "Forgot password?" sends a one-time link by email; the answer is the same whatever the account. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class PasswordResetIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    PasswordEncoder passwords;

    @Autowired
    JdbcTemplate jdbc;

    private ResultActions ask(String loginOrEmail) throws Exception {
        return mvc.perform(post("/api/public/password-reset").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
            .content("{\"loginOrEmail\":\"" + loginOrEmail + "\"}"));
    }

    private ResultActions reset(String token, String password) throws Exception {
        return mvc.perform(post("/api/public/password-reset/confirm").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
            .content("{\"token\":\"" + token + "\",\"newPassword\":\"" + password + "\"}"));
    }

    private ResultActions login(String login, String password) throws Exception {
        String token = UUID.randomUUID().toString();
        return mvc.perform(post("/api/auth/login").cookie(new jakarta.servlet.http.Cookie("XSRF-TOKEN", token)).header("X-XSRF-TOKEN", token)
            .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"" + login + "\",\"password\":\"" + password + "\"}"));
    }

    private List<String> links(UUID user) {
        return jdbc.queryForList("select link from notification.notifications where recipient_id = ? and type = 'PASSWORD_RESET_LINK'",
            String.class, user);
    }

    @Test
    void aLinkByEmailResetsThePasswordOnce() throws Exception {
        String login = "rst-" + TestRequests.suffix();
        UUID me = users.save(User.createLocal(login, "Rita", login + "@example.test", passwords.encode("old-password-1"),
            PlatformRole.USER, Instant.now())).id();
        ask(login).andExpect(status().isNoContent());
        ask("nobody-" + TestRequests.suffix()).andExpect(status().isNoContent());               // the same answer
        await().atMost(Duration.ofSeconds(10)).until(() -> links(me).size() == 1);
        ask(login + "@example.test").andExpect(status().isNoContent());                          // by email, but within 2 minutes
        Thread.sleep(500);
        org.assertj.core.api.Assertions.assertThat(links(me)).hasSize(1);
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select in_app or not email_requested from notification.notifications where recipient_id = ? and type = 'PASSWORD_RESET_LINK'",
            Boolean.class, me)).isFalse();                                                        // by email only

        String token = links(me).getFirst().substring("/reset-password?token=".length());
        // #1543: the token is in no stored event publication (the listener ran in the request's transaction)
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select count(*) from public.event_publication where serialized_event like ?", Integer.class, "%" + token + "%"))
            .isZero();
        reset(token, "short").andExpect(jsonPath("$.code").value("WEAK_PASSWORD"));
        reset("not-a-token", "brand-new-pass-1").andExpect(jsonPath("$.code").value("RESET_LINK_INVALID"));
        reset(token, "brand-new-pass-1").andExpect(status().isNoContent());
        reset(token, "another-pass-12").andExpect(jsonPath("$.code").value("RESET_LINK_INVALID"));  // once
        login(login, "brand-new-pass-1").andExpect(status().is2xxSuccessful());
        login(login, "old-password-1").andExpect(status().isUnauthorized());
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and type = 'SIGN_IN_METHOD_CHANGED'", Integer.class, me) == 1);
    }

    /** #1238 (PF-12): 3 links an hour and 6 a day per account, with the same answer as always. */
    @Test
    void anAccountGetsThreeLinksAnHourAndSixADay() throws Exception {
        String login = "rl" + pt.vclubroom.TestRequests.suffix();
        UUID me = users.save(User.createLocal(login, "Ria Limit", login + "@example.test", passwords.encode("an-old-password-1"),
            PlatformRole.USER, java.time.Instant.now())).id();
        String earlier = "insert into identity.password_resets (token_hash, user_id, created_at, expires_at, requested_from) "
            + "values (?, ?, now() - ?::interval, now() - ?::interval + interval '30 minutes', ?)";
        String here = addresses.hash("127.0.0.1");                                                        // MockMvc's address
        for (int i = 0; i < 3; i++) {
            jdbc.update(earlier, "h1" + i + login, me, (10 + i) + " minutes", (10 + i) + " minutes", here);
        }
        ask(login).andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(3);                               // the hour is full

        jdbc.update("update identity.password_resets set created_at = created_at - interval '2 hours' where user_id = ?", me);
        ask(login).andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(4);                               // a new hour

        for (int i = 0; i < 2; i++) {
            jdbc.update(earlier, "h2" + i + login, me, (3 + i) + " hours", (3 + i) + " hours", here);
        }
        jdbc.update("update identity.password_resets set created_at = created_at - interval '1 hour' where user_id = ? "
            + "and created_at > now() - interval '1 hour'", me);
        ask(login).andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(6);                               // six today: no more until tomorrow
    }

    @Autowired
    pt.vclubroom.shared.web.AddressHasher addresses;

    private ResultActions askFrom(String loginOrEmail, String address) throws Exception {
        return mvc.perform(post("/api/public/password-reset").with(r -> { r.setRemoteAddr(address); return r; }).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content("{\"loginOrEmail\":\"" + loginOrEmail + "\"}"));
    }

    private UUID account(String name) {
        String login = "rx" + pt.vclubroom.TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", passwords.encode("an-old-password-1"),
            PlatformRole.USER, java.time.Instant.now())).id();
    }

    private String loginOf(UUID id) {
        return jdbc.queryForObject("select login from identity.users where id = ?", String.class, id);
    }

    private void earlier(UUID user, String minutesAgo, String from) {
        jdbc.update("insert into identity.password_resets (token_hash, user_id, created_at, expires_at, requested_from) "
            + "values (?, ?, now() - ?::interval, now() + interval '20 minutes', ?)", UUID.randomUUID().toString(), user, minutesAgo, from);
    }

    /** #1546: six requests from someone else's address use up only theirs: mine, from my address, still sends a link. */
    @Test
    void someoneElseCantLockMeOut() throws Exception {
        UUID me = account("Rui Target");
        for (int i = 0; i < 6; i++) {
            earlier(me, (5 + i) + " minutes", addresses.hash("203.0.113.9"));
        }
        askFrom(loginOf(me), "203.0.113.9").andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(6);                              // theirs: full
        askFrom(loginOf(me), "198.51.100.7").andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(7);                              // mine: sent
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForList(
                "select requested_from from identity.password_resets where user_id = ? and requested_from is not null", String.class, me))
            .allSatisfy(stored -> org.assertj.core.api.Assertions.assertThat(stored).hasSize(43).doesNotContain("."));   // never raw
    }

    /** #1546: two minutes apart per address; another address right after still gets one. */
    @Test
    void twoMinutesApartPerAddress() throws Exception {
        UUID me = account("Ana Spacing");
        askFrom(loginOf(me), "203.0.113.20").andExpect(status().isNoContent());
        askFrom(loginOf(me), "203.0.113.20").andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(1);
        askFrom(loginOf(me), "203.0.113.21").andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(2);
    }

    /** #1546: 20 a day from everywhere stops mail bombing; old rows (no address) count toward it; the answer is the same. */
    @Test
    void aDailyCeilingStopsMailBombing() throws Exception {
        UUID me = account("Mia Ceiling");
        for (int i = 0; i < 5; i++) {
            earlier(me, (30 + i) + " minutes", null);                                                    // from before #1546
        }
        for (int i = 0; i < 15; i++) {
            earlier(me, (40 + i) + " minutes", addresses.hash("198.51.100." + i));
        }
        askFrom(loginOf(me), "192.0.2.77").andExpect(status().isNoContent()).andExpect(content().string(""));
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(20);                              // nothing new
    }

    /** #1546: an IPv6 /64 is one address; the next /64 is another. */
    @Test
    void anIpv6Slash64IsOneAddress() throws Exception {
        UUID me = account("Ivo Six");
        askFrom(loginOf(me), "2001:db8:1:2::1").andExpect(status().isNoContent());
        askFrom(loginOf(me), "2001:db8:1:2::ffff").andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(1);                              // same /64, within 2 min
        askFrom(loginOf(me), "2001:db8:1:3::1").andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(2);
    }

    /** #1546: whatever happened, the answer is the same 204 with nothing in it. */
    @Test
    void theAnswerNeverChanges() throws Exception {
        UUID me = account("Eva Same");
        askFrom("nobody-" + pt.vclubroom.TestRequests.suffix(), "203.0.113.40").andExpect(status().isNoContent())
            .andExpect(content().string(""));
        askFrom(loginOf(me), "203.0.113.40").andExpect(status().isNoContent()).andExpect(content().string(""));
        askFrom(loginOf(me), "203.0.113.40").andExpect(status().isNoContent()).andExpect(content().string(""));   // capped
        jdbc.update("update identity.users set status = 'DISABLED' where id = ?", me);
        askFrom(loginOf(me), "203.0.113.41").andExpect(status().isNoContent()).andExpect(content().string(""));
        UUID fortyTwoOnly = account("Leo FortyTwo");
        jdbc.update("update identity.users set auth_provider = 'FORTY_TWO', ft_id = ?, password_hash = null where id = ?",
            java.util.concurrent.ThreadLocalRandom.current().nextLong(1_000_000_000L, Long.MAX_VALUE), fortyTwoOnly);   // 42 only
        askFrom(loginOf(fortyTwoOnly), "203.0.113.42").andExpect(status().isNoContent()).andExpect(content().string(""));
        org.assertj.core.api.Assertions.assertThat(count(fortyTwoOnly)).isZero();
    }

    private int count(UUID user) {
        return jdbc.queryForObject("select count(*) from identity.password_resets where user_id = ?", Integer.class, user);
    }
}
