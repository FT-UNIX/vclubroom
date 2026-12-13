package pt.vclubroom.identity;

import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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
        reset(token, "short").andExpect(jsonPath("$.code").value("WEAK_PASSWORD"));
        reset("not-a-token", "brand-new-pass-1").andExpect(jsonPath("$.code").value("RESET_LINK_INVALID"));
        jdbc.update("""
            insert into identity.personal_access_tokens (id, user_id, name, scopes, token_hash, last_four, created_at)
            select ?, ?, 'ci', 'forum:read', ?, 'abcd', now()""", UUID.randomUUID(), me, "h" + UUID.randomUUID());
        jdbc.update("""
            insert into identity.personal_access_tokens (id, user_id, name, scopes, token_hash, last_four, created_at, expires_at)
            select ?, ?, 'old', 'forum:read', ?, 'abcd', now(), now() - interval '1 day'""", UUID.randomUUID(), me, "h" + UUID.randomUUID());
        reset(token, "brand-new-pass-1").andExpect(status().isOk())                             // #1332 (SF-3): what's left
            .andExpect(jsonPath("$.tokens").value(1)).andExpect(jsonPath("$.apps").value(0));
        reset(token, "another-pass-12").andExpect(jsonPath("$.code").value("RESET_LINK_INVALID"));  // once
        login(login, "brand-new-pass-1").andExpect(status().is2xxSuccessful());
        login(login, "old-password-1").andExpect(status().isUnauthorized());
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and type = 'SIGN_IN_METHOD_CHANGED'", Integer.class, me) == 1);
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(
            "select body from notification.notifications where recipient_id = ? and type = 'SIGN_IN_METHOD_CHANGED'", String.class, me))
            .endsWith(" 1 token can still use your account. Check them in Settings › Developer.");
    }

    /** #1238 (PF-12): 3 links an hour and 6 a day per account, with the same answer as always. */
    @Test
    void anAccountGetsThreeLinksAnHourAndSixADay() throws Exception {
        String login = "rl" + pt.vclubroom.TestRequests.suffix();
        UUID me = users.save(User.createLocal(login, "Ria Limit", login + "@example.test", passwords.encode("an-old-password-1"),
            PlatformRole.USER, java.time.Instant.now())).id();
        String earlier = "insert into identity.password_resets (token_hash, user_id, created_at, expires_at) "
            + "values (?, ?, now() - ?::interval, now() - ?::interval + interval '30 minutes')";
        for (int i = 0; i < 3; i++) {
            jdbc.update(earlier, "h1" + i + login, me, (10 + i) + " minutes", (10 + i) + " minutes");
        }
        ask(login).andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(3);                               // the hour is full

        jdbc.update("update identity.password_resets set created_at = created_at - interval '2 hours' where user_id = ?", me);
        ask(login).andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(4);                               // a new hour

        for (int i = 0; i < 2; i++) {
            jdbc.update(earlier, "h2" + i + login, me, (3 + i) + " hours", (3 + i) + " hours");
        }
        jdbc.update("update identity.password_resets set created_at = created_at - interval '1 hour' where user_id = ? "
            + "and created_at > now() - interval '1 hour'", me);
        ask(login).andExpect(status().isNoContent());
        org.assertj.core.api.Assertions.assertThat(count(me)).isEqualTo(6);                               // six today: no more until tomorrow
    }

    private int count(UUID user) {
        return jdbc.queryForObject("select count(*) from identity.password_resets where user_id = ?", Integer.class, user);
    }
}
