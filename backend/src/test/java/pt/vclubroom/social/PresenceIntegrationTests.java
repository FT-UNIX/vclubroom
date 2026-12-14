package pt.vclubroom.social;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.time.Duration;
import java.time.Instant;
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
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/** Presence (E32-S06): online, away, offline from heartbeats; busy and invisible; custom status; blocks; busy mutes email. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class PresenceIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    JdbcTemplate jdbc;

    private User person(String name) {
        String login = "pr-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
    }

    private ResultActions as(User who, MockHttpServletRequestBuilder request, String json) throws Exception {
        return mvc.perform(request.with(user(who.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private ResultActions presenceOf(User viewer, User... people) throws Exception {
        var request = get("/api/presence").with(user(viewer.id(), false));
        for (User p : people) {
            request.param("userIds", p.id().toString());
        }
        return mvc.perform(request);
    }

    @Test
    void heartbeatsMakeOnlineAndAwayChoicesMakeBusyAndInvisible() throws Exception {
        User viewer = person("Viewer");
        User ana = person("Ana");
        User rui = person("Rui");
        User cy = person("Cy");
        as(ana, put("/api/me/presence"), "{\"active\":true}").andExpect(status().isNoContent());
        as(rui, put("/api/me/presence"), "{\"active\":false}").andExpect(status().isNoContent());
        presenceOf(viewer, ana, rui, cy)
            .andExpect(jsonPath("$[0].state").value("ONLINE"))
            .andExpect(jsonPath("$[1].state").value("AWAY"))
            .andExpect(jsonPath("$[2].state").value("OFFLINE"));                    // no heartbeat

        as(ana, put("/api/me/status"), "{\"mode\":\"BUSY\",\"text\":\"Exams\",\"emoji\":\"📚\"}")
            .andExpect(jsonPath("$.mode").value("BUSY"));
        as(rui, put("/api/me/status"), "{\"mode\":\"INVISIBLE\",\"text\":\"secret\"}").andExpect(status().isOk());
        presenceOf(viewer, ana, rui)
            .andExpect(jsonPath("$[0].state").value("BUSY")).andExpect(jsonPath("$[0].text").value("Exams"))
            .andExpect(jsonPath("$[0].emoji").value("📚"))
            .andExpect(jsonPath("$[1].state").value("OFFLINE")).andExpect(jsonPath("$[1].text").doesNotExist());
    }

    @Test
    void customStatusesExpireAndNothingShowsAcrossABlock() throws Exception {
        User viewer = person("Viewer");
        User ana = person("Ana");
        as(ana, put("/api/me/presence"), "{\"active\":true}");
        as(ana, put("/api/me/status"), "{\"mode\":\"AUTO\",\"text\":\"Brb\",\"expiresAt\":\"" + Instant.now().minusSeconds(5) + "\"}");
        presenceOf(viewer, ana).andExpect(jsonPath("$[0].state").value("ONLINE")).andExpect(jsonPath("$[0].text").doesNotExist());
        as(ana, put("/api/me/status"), "{\"mode\":\"AUTO\",\"text\":\"Coding\",\"emoji\":\"👩‍💻\"}");
        presenceOf(viewer, ana).andExpect(jsonPath("$[0].text").value("Coding"));
        mvc.perform(get("/api/me/status").with(user(ana.id(), false))).andExpect(jsonPath("$.emoji").value("👩‍💻"));

        as(ana, put("/api/me/blocks/{id}", viewer.id()), "").andExpect(status().isNoContent());
        presenceOf(viewer, ana).andExpect(jsonPath("$[0].state").value("OFFLINE")).andExpect(jsonPath("$[0].text").doesNotExist());
        as(ana, put("/api/me/status"), "{\"mode\":\"LOUD\"}").andExpect(jsonPath("$.code").value("STATUS_MODE_INVALID"));
        as(ana, put("/api/me/status"), "{\"mode\":\"AUTO\",\"emoji\":\"ab\"}").andExpect(jsonPath("$.code").value("STATUS_EMOJI_INVALID"));
    }

    /** #1190 (FC-10), as Rust's presence: only friends see when Busy ends, and Busy with the app closed. */
    @Test
    void friendsSeeWhenBusyEnds() throws Exception {
        User rui = person("Rui");
        User ana = person("Ana");
        User eva = person("Eva");
        String asked = as(rui, post("/api/me/friend-requests"), "{\"userId\":\"" + ana.id() + "\"}")
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String request = com.jayway.jsonpath.JsonPath.read(asked, "$.requestId");
        as(ana, post("/api/me/friend-requests/" + request + "/accept"), "{}").andExpect(status().isNoContent());
        String set = as(rui, put("/api/me/status"), "{\"mode\":\"BUSY\"}").andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        String until = com.jayway.jsonpath.JsonPath.read(set, "$.busyUntil");

        presenceOf(ana, rui).andExpect(jsonPath("$[0].state").value("BUSY"))        // no heartbeat: a friend still sees it
            .andExpect(jsonPath("$[0].busyUntil").value(until));
        presenceOf(eva, rui).andExpect(jsonPath("$[0].state").value("OFFLINE"))
            .andExpect(jsonPath("$[0].busyUntil").doesNotExist());
        as(rui, put("/api/me/presence"), "{\"active\":true}").andExpect(status().isNoContent());
        presenceOf(eva, rui).andExpect(jsonPath("$[0].state").value("BUSY"))
            .andExpect(jsonPath("$[0].busyUntil").doesNotExist());                     // not a friend: Busy, no end
        presenceOf(rui, rui).andExpect(jsonPath("$[0].busyUntil").value(until));       // my own
    }

    /** #1575: "Until tomorrow at 18:00" works, and saving Busy again (a new status text) keeps its end. */
    @Test
    void busyUntilTomorrowAtSixAndSavingAgainKeepsTheEnd() throws Exception {
        User rui = person("Rui");
        java.time.ZoneId lisbon = java.time.ZoneId.of("Europe/Lisbon");
        java.time.LocalDate clubDay = Instant.now().atZone(lisbon).toLocalDateTime().minusHours(4).toLocalDate();   // turns at 04:00
        Instant expected = clubDay.plusDays(1).atTime(18, 0).atZone(lisbon).toInstant();
        String set = as(rui, put("/api/me/status"), "{\"mode\":\"BUSY\",\"duration\":\"TOMORROW_18\"}").andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        assertThat(Instant.parse(com.jayway.jsonpath.JsonPath.read(set, "$.busyUntil"))).isEqualTo(expected);
        String again = as(rui, put("/api/me/status"), "{\"mode\":\"BUSY\",\"text\":\"Exams\"}").andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        assertThat(Instant.parse(com.jayway.jsonpath.JsonPath.read(again, "$.busyUntil"))).isEqualTo(expected);   // not 04:00
        as(rui, put("/api/me/status"), "{\"mode\":\"BUSY\",\"duration\":\"FOREVER\"}").andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.detail").value("Choose For 1 hour, For 4 hours, Until 04:00, Until tomorrow at 18:00 or Until I turn it off."));
    }

    @Test
    void busyPeopleGetNotificationsInTheAppButNotByEmail() throws Exception {
        User ana = person("Ana");
        User rui = person("Rui");
        as(rui, put("/api/me/status"), "{\"mode\":\"BUSY\"}").andExpect(status().isOk());
        as(rui, put("/api/me/notification-preferences"),
            "[{\"type\":\"FRIEND_REQUEST_RECEIVED\",\"inApp\":true,\"email\":true}]").andExpect(status().is2xxSuccessful());
        as(ana, post("/api/me/friend-requests"), "{\"userId\":\"" + rui.id() + "\"}").andExpect(status().isOk());
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and type = 'FRIEND_REQUEST_RECEIVED'", Integer.class, rui.id()) == 1);
        assertThat(jdbc.queryForObject("""
            select email_requested from notification.notifications where recipient_id = ? and type = 'FRIEND_REQUEST_RECEIVED'""",
            Boolean.class, rui.id())).isFalse();
    }

    @Autowired
    pt.vclubroom.social.application.PresenceService presence;

    /** U-18: Busy ends by itself (default the next 04:00 Lisbon), and stops holding back email when it does. */
    @Test
    void busyEndsByItself() throws Exception {
        User rui = person("Rui");
        as(rui, put("/api/me/status"), "{\"mode\":\"BUSY\",\"duration\":\"1H\"}")
            .andExpect(jsonPath("$.mode").value("BUSY")).andExpect(jsonPath("$.busyUntil").isNotEmpty());
        as(rui, put("/api/me/status"), "{\"mode\":\"BUSY\",\"duration\":\"UNTIL_TURNED_OFF\"}")
            .andExpect(jsonPath("$.busyUntil").doesNotExist());
        as(rui, put("/api/me/status"), "{\"mode\":\"AUTO\"}").andExpect(status().isOk());   // #1575: only a new Busy gets 4 a.m.
        String body = as(rui, put("/api/me/status"), "{\"mode\":\"BUSY\"}").andReturn().getResponse().getContentAsString();
        java.time.Instant until = java.time.Instant.parse(com.jayway.jsonpath.JsonPath.read(body, "$.busyUntil"));
        org.assertj.core.api.Assertions.assertThat(until.atZone(java.time.ZoneId.of("Europe/Lisbon")).getHour()).isEqualTo(4);
        as(rui, put("/api/me/status"), "{\"mode\":\"BUSY\",\"duration\":\"FOREVER\"}").andExpect(jsonPath("$.code").value("BUSY_DURATION_INVALID"));

        jdbc.update("update social.statuses set busy_until = now() - interval '1 minute' where user_id = ?", rui.id());   // time has passed
        mvc.perform(get("/api/me/status").with(user(rui.id(), false))).andExpect(jsonPath("$.mode").value("AUTO"));
        assertThat(presence.busy(java.util.List.of(rui.id()))).isEmpty();
        presence.endExpiredBusy();
        assertThat(jdbc.queryForObject("select mode from social.statuses where user_id = ?", String.class, rui.id())).isEqualTo("AUTO");
    }

    @Autowired
    pt.vclubroom.notification.application.NotificationDispatcher dispatcher;

    /** U-19: what's sent through Busy (the reminder of an event you're going to) is still emailed. */
    @Test
    void remindersOfEventsYouGoToGetThroughBusy() throws Exception {
        User rui = person("Rui");
        as(rui, put("/api/me/status"), "{\"mode\":\"BUSY\"}").andExpect(status().isOk());
        String key = "EVENT_REMINDER:" + java.util.UUID.randomUUID();
        dispatcher.dispatch(new pt.vclubroom.notification.application.NotificationDraft(
            pt.vclubroom.notification.domain.NotificationType.EVENT_REMINDER, "In an hour: Chess night", null, "/events/x",
            java.util.Map.of(), key), java.util.List.of(rui.id()), true);
        assertThat(jdbc.queryForObject("select email_requested from notification.notifications where recipient_id = ? and dedup_key = ?",
            Boolean.class, rui.id(), key)).isTrue();
    }

    /** Security alerts are emailed even while Busy (owner decision, 2026-12-03). */
    @Test
    void securityAlertsAreEmailedEvenWhileBusy() throws Exception {
        User rui = person("Rui");
        as(rui, put("/api/me/status"), "{\"mode\":\"BUSY\"}").andExpect(status().isOk());
        dispatcher.dispatch(new pt.vclubroom.notification.application.NotificationDraft(
            pt.vclubroom.notification.domain.NotificationType.TWO_FACTOR_RESET, "Your second factor was reset", "", "/settings/security",
            java.util.Map.of(), "TWO_FACTOR_RESET:" + rui.id()), java.util.List.of(rui.id()));
        assertThat(jdbc.queryForObject("""
            select email_requested from notification.notifications where recipient_id = ? and type = 'TWO_FACTOR_RESET'""",
            Boolean.class, rui.id())).isTrue();
        dispatcher.dispatch(new pt.vclubroom.notification.application.NotificationDraft(          // E37-S01: sign-in changes too
            pt.vclubroom.notification.domain.NotificationType.SIGN_IN_METHOD_CHANGED, "A sign-in method changed", "", "/settings/security",
            java.util.Map.of(), "SIGN_IN_METHOD_CHANGED:" + rui.id()), java.util.List.of(rui.id()));
        assertThat(jdbc.queryForObject("""
            select email_requested from notification.notifications where recipient_id = ? and type = 'SIGN_IN_METHOD_CHANGED'""",
            Boolean.class, rui.id())).isTrue();
    }

    /** E32-S05: the People view's "active now": heartbeats, minus the invisible, blocks and myself. */
    @Test
    void activeNowListsPeopleAroundButNotTheInvisibleOrBlocked() throws Exception {
        User me = person("Me");
        User ana = person("Ana");
        User ghost = person("Ghost");
        User pest = person("Pest");
        for (User u : new User[] {me, ana, ghost, pest}) {
            as(u, put("/api/me/presence"), "{\"active\":true}").andExpect(status().isNoContent());
        }
        as(ghost, put("/api/me/status"), "{\"mode\":\"INVISIBLE\"}");
        as(me, put("/api/me/blocks/{id}", pest.id()), "").andExpect(status().isNoContent());
        mvc.perform(get("/api/presence/active").with(user(me.id(), false)))
            .andExpect(jsonPath("$[*].person.id", org.hamcrest.Matchers.hasItem(ana.id().toString())))
            .andExpect(jsonPath("$[*].person.id", org.hamcrest.Matchers.not(org.hamcrest.Matchers.hasItem(ghost.id().toString()))))
            .andExpect(jsonPath("$[*].person.id", org.hamcrest.Matchers.not(org.hamcrest.Matchers.hasItem(pest.id().toString()))))
            .andExpect(jsonPath("$[*].person.id", org.hamcrest.Matchers.not(org.hamcrest.Matchers.hasItem(me.id().toString()))));
    }
}
