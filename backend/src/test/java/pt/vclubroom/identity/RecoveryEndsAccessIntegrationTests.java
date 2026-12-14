package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.bearer;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.ClientAuthenticationMethod;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClient;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClientRepository;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.application.AccessTokenService;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * #1399 (DE-1, DE-1b): a password reset and an admin's Restore access end every personal access token and app access,
 * as well as sessions, and say what stopped. Changing your own password does it when you choose to.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class RecoveryEndsAccessIntegrationTests {

    private static final UUID ADMIN = UUID.randomUUID();
    private static final String REMOVED = "select body from notification.notifications where recipient_id = ? and type = 'ACCESS_REMOVED'"
        + " order by created_at";

    @Autowired
    @SuppressWarnings("rawtypes")
    org.springframework.session.SessionRepository springSessions;   // #1188: proofs live in real sessions

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    PasswordEncoder passwords;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    AccessTokenService tokens;

    @Autowired
    RegisteredClientRepository clients;

    @Autowired
    pt.vclubroom.identity.application.OAuthAppService oauthApps;

    @Autowired
    pt.vclubroom.calendar.application.FeedTokenService feeds;

    @Autowired
    pt.vclubroom.identity.application.SessionRevocationService sessions;

    /** A token (returned) and Robot Planner's access to this account. */
    private String tokenAndApp(UUID userId) {
        String id = UUID.randomUUID().toString();
        clients.save(RegisteredClient.withId(id).clientId("robot-" + TestRequests.suffix()).clientName("Robot Planner")
            .clientAuthenticationMethod(ClientAuthenticationMethod.NONE).authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE)
            .redirectUri("https://robot.example.test/back").scope("profile:read").build());
        jdbc.update("insert into public.oauth2_authorization_consent (registered_client_id, principal_name, authorities) values (?, ?, ?)",
            id, userId.toString(), "SCOPE_profile:read");
        return tokens.create(userId, "robot-bot", Set.of("profile:read"), null).token();
    }

    private void assertNoAccessLeft(UUID userId, String token) throws Exception {
        mvc.perform(get("/api/me").with(bearer(token))).andExpect(status().isUnauthorized());
        assertThat(jdbc.queryForObject("select count(*) from public.oauth2_authorization_consent where principal_name = ?",
            Integer.class, userId.toString())).isZero();
    }

    private List<String> removedNotices(UUID userId, int expected) {
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForList(REMOVED, String.class, userId).size() >= expected);
        return jdbc.queryForList(REMOVED, String.class, userId);
    }

    private User local(String prefix) {
        String login = prefix + "-" + TestRequests.suffix();
        return users.save(User.createLocal(login, "Rita", login + "@example.test", passwords.encode("old-password-1"),
            PlatformRole.USER, Instant.now()));
    }

    private ResultActions restore(UUID who, String method) throws Exception {
        return mvc.perform(post("/api/admin/users/{id}/restore-access", who).with(user(ADMIN, true)).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content("{\"method\":\"" + method + "\",\"ticket\":\"T-42\"}"));
    }

    @Test
    void aPasswordResetEndsTokensAndAppAccess() throws Exception {
        User rita = local("rst");
        String token = tokenAndApp(rita.id());
        mvc.perform(get("/api/me").with(bearer(token))).andExpect(status().isOk());
        mvc.perform(post("/api/public/password-reset").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
            .content("{\"loginOrEmail\":\"" + rita.login() + "\"}")).andExpect(status().isNoContent());
        await().atMost(Duration.ofSeconds(10)).until(() -> !jdbc.queryForList(
            "select link from notification.notifications where recipient_id = ? and type = 'PASSWORD_RESET_LINK'", String.class, rita.id()).isEmpty());
        String link = jdbc.queryForObject("select link from notification.notifications where recipient_id = ? and type = 'PASSWORD_RESET_LINK'",
            String.class, rita.id());
        mvc.perform(post("/api/public/password-reset/confirm").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
            .content("{\"token\":\"" + link.substring("/reset-password?token=".length()) + "\",\"newPassword\":\"brand-new-pass-1\"}"))
            .andExpect(status().isNoContent());
        assertNoAccessLeft(rita.id(), token);
        assertThat(removedNotices(rita.id(), 1)).containsExactly("You reset your password, so we removed 1 personal token and Robot "
            + "Planner's access. Make new tokens in Settings › Developer. Apps will ask you to allow them again the next time you use "
            + "them. If this wasn't you, change your password and tell us.");
    }

    @Test
    void restoringAccessEndsThemBothWaysAndTheLoginLinkAgain() throws Exception {
        User lou = local("tmp");
        String token = tokenAndApp(lou.id());
        restore(lou.id(), "TEMPORARY_PASSWORD").andExpect(status().isOk());
        assertNoAccessLeft(lou.id(), token);
        assertThat(removedNotices(lou.id(), 1).getFirst()).startsWith("An admin restored your account, so we removed 1 personal token");

        User ana = local("lnk");
        String first = tokenAndApp(ana.id());
        restore(ana.id(), "SIGN_IN_LINK").andExpect(status().isOk());
        assertNoAccessLeft(ana.id(), first);
        String second = tokens.create(ana.id(), "made-meanwhile", Set.of("profile:read"), null).token();
        await().atMost(Duration.ofSeconds(10)).until(() -> !jdbc.queryForList(
            "select link from notification.notifications where recipient_id = ? and type = 'SIGN_IN_LINK'", String.class, ana.id()).isEmpty());
        String link = jdbc.queryForObject("select link from notification.notifications where recipient_id = ? and type = 'SIGN_IN_LINK'",
            String.class, ana.id());
        jakarta.servlet.http.Cookie before = mvc.perform(post("/api/auth/login").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"%s\",\"password\":\"old-password-1\"}".formatted(ana.login())))
            .andExpect(status().isOk()).andReturn().getResponse().getCookie("SESSION");   // a browser signed in meanwhile
        assertThat(sessions.list(ana.id(), null)).hasSize(1);
        mvc.perform(post("/api/public/sign-in-link").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
            .content("{\"token\":\"" + link.substring(link.indexOf("token=") + 6) + "\"}")).andExpect(status().isOk());
        mvc.perform(get("/api/me").with(bearer(second))).andExpect(status().isUnauthorized());
        assertThat(sessions.list(ana.id(), null)).as("#411: only the link's own session is left").hasSize(1);
        mvc.perform(get("/api/me").cookie(before)).andExpect(status().isUnauthorized());   // the earlier browser is out
        assertThat(removedNotices(ana.id(), 2)).containsExactly(
            "An admin restored your account, so we removed 1 personal token and Robot Planner's access. Make new tokens in Settings "
                + "› Developer. Apps will ask you to allow them again the next time you use them. If this wasn't you, change your "
                + "password and tell us.",
            "You logged in with a one-time login link, so we removed 1 personal token. Make new tokens in Settings › Developer. If "
                + "this wasn't you, change your password and tell us.");
    }

    /** A real app's access and refresh tokens, and a calendar link: a reset ends all three, and the notice names the link. */
    @Test
    void aResetRefusesIssuedAppTokensAndTheCalendarLink() throws Exception {
        User eva = local("oat");
        String callback = "https://bot.example.test/back";
        var app = oauthApps.register(local("own").id(),
            new pt.vclubroom.identity.application.AppDetails("Bot", null, null, List.of(callback)), true);
        String clientId = app.app().clientId();
        String basic = "Basic " + java.util.Base64.getEncoder().encodeToString(
            (clientId + ":" + app.clientSecret()).getBytes(java.nio.charset.StandardCharsets.UTF_8));
        String verifier = UUID.randomUUID() + "-" + UUID.randomUUID();
        String challenge = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(
            java.security.MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(java.nio.charset.StandardCharsets.US_ASCII)));
        String consentPage = mvc.perform(get("/oauth2/authorize").queryParam("response_type", "code").queryParam("client_id", clientId)
                .queryParam("redirect_uri", callback).queryParam("scope", "profile:read").queryParam("state", "s")
                .queryParam("code_challenge", challenge).queryParam("code_challenge_method", "S256").with(user(eva.id(), false)))
            .andReturn().getResponse().getRedirectedUrl();
        String state = java.net.URLDecoder.decode(org.springframework.web.util.UriComponentsBuilder.fromUriString(consentPage).build()
            .getQueryParams().getFirst("state"), java.nio.charset.StandardCharsets.UTF_8);
        String back = com.jayway.jsonpath.JsonPath.read(mvc.perform(post("/oauth2/authorize").param("client_id", clientId)
                .cookie(pt.vclubroom.TestRequests.proven(springSessions, java.time.Instant.now()))   // allowing an app needs a proof (#1188)
                .param("state", state).param("scope", "profile:read").with(user(eva.id(), false)).accept(MediaType.APPLICATION_JSON))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString(), "$.redirectUri");
        String code = java.net.URLDecoder.decode(org.springframework.web.util.UriComponentsBuilder.fromUriString(back).build()
            .getQueryParams().getFirst("code"), java.nio.charset.StandardCharsets.UTF_8);
        String issued = mvc.perform(post("/oauth2/token").header("Authorization", basic).param("grant_type", "authorization_code")
                .param("code", code).param("redirect_uri", callback).param("code_verifier", verifier))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String access = com.jayway.jsonpath.JsonPath.read(issued, "$.access_token");
        String refresh = com.jayway.jsonpath.JsonPath.read(issued, "$.refresh_token");
        mvc.perform(get("/api/me").with(bearer(access))).andExpect(status().isOk());
        String feed = feeds.rotate(eva.id());
        mvc.perform(get("/ical/feeds/{token}.ics", feed)).andExpect(status().isOk());

        mvc.perform(post("/api/public/password-reset").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
            .content("{\"loginOrEmail\":\"" + eva.login() + "\"}")).andExpect(status().isNoContent());
        await().atMost(Duration.ofSeconds(10)).until(() -> !jdbc.queryForList(
            "select link from notification.notifications where recipient_id = ? and type = 'PASSWORD_RESET_LINK'", String.class, eva.id()).isEmpty());
        String link = jdbc.queryForObject("select link from notification.notifications where recipient_id = ? and type = 'PASSWORD_RESET_LINK'",
            String.class, eva.id());
        mvc.perform(post("/api/public/password-reset/confirm").with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
            .content("{\"token\":\"" + link.substring("/reset-password?token=".length()) + "\",\"newPassword\":\"brand-new-pass-1\"}"))
            .andExpect(status().isNoContent());

        mvc.perform(get("/api/me").with(bearer(access))).andExpect(status().isUnauthorized());
        mvc.perform(post("/oauth2/token").header("Authorization", basic).param("grant_type", "refresh_token").param("refresh_token", refresh))
            .andExpect(status().isBadRequest()).andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                .jsonPath("$.error").value("invalid_grant"));
        mvc.perform(get("/ical/feeds/{token}.ics", feed)).andExpect(status().isNotFound());
        assertThat(removedNotices(eva.id(), 1)).containsExactly("You reset your password, so we removed Bot's access and your calendar "
            + "link. Apps will ask you to allow them again the next time you use them. Get a new calendar link in Settings › Calendar. "
            + "If this wasn't you, change your password and tell us.");
        assertThat(com.jayway.jsonpath.JsonPath.<Boolean>read(jdbc.queryForObject(
            "select data::text from notification.notifications where recipient_id = ? and type = 'ACCESS_REMOVED'", String.class, eva.id()),
            "$.calendarLinkRemoved")).isTrue();
        org.assertj.core.api.Assertions.assertThat(jdbc.queryForObject(        // #1607 (IP-1): the first part that went
            "select link from notification.notifications where recipient_id = ? and type = 'ACCESS_REMOVED'", String.class, eva.id()))
            .isEqualTo("/settings/apps");
    }

    @Test
    void changingYourPasswordEndsThemOnlyWhenYouChoose() throws Exception {
        User keeps = local("keep");
        String kept = tokenAndApp(keeps.id());
        mvc.perform(put("/api/me/password").with(user(keeps.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
            .content("{\"currentPassword\":\"old-password-1\",\"newPassword\":\"brand-new-pass-1\"}")).andExpect(status().isNoContent());
        mvc.perform(get("/api/me").with(bearer(kept))).andExpect(status().isOk());
        await().atMost(Duration.ofSeconds(10)).until(() -> !jdbc.queryForList(
            "select body from notification.notifications where recipient_id = ? and type = 'SIGN_IN_METHOD_CHANGED'", String.class,
            keeps.id()).isEmpty());
        assertThat(jdbc.queryForObject("select body from notification.notifications where recipient_id = ? and type = 'SIGN_IN_METHOD_CHANGED'",
            String.class, keeps.id())).contains(". Your personal tokens and connected apps still work. Check them in Settings › Developer "
                + "and Settings › Connected apps. If");
        assertThat(jdbc.queryForList(REMOVED, String.class, keeps.id())).isEmpty();

        User removes = local("drop");
        String dropped = tokenAndApp(removes.id());
        mvc.perform(put("/api/me/sign-in-methods/password").with(user(removes.id(), false)).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"currentPassword\":\"old-password-1\",\"newPassword\":\"brand-new-pass-1\",\"removeAccess\":true}"))
            .andExpect(status().isOk());
        assertNoAccessLeft(removes.id(), dropped);
        assertThat(removedNotices(removes.id(), 1).getFirst()).startsWith("You changed your password, so we removed 1 personal token and");
        await().atMost(Duration.ofSeconds(10)).until(() -> !jdbc.queryForList(
            "select body from notification.notifications where recipient_id = ? and type = 'SIGN_IN_METHOD_CHANGED'", String.class,
            removes.id()).isEmpty());
        assertThat(jdbc.queryForObject("select body from notification.notifications where recipient_id = ? and type = 'SIGN_IN_METHOD_CHANGED'",
            String.class, removes.id())).doesNotContain("still work");
    }
}
