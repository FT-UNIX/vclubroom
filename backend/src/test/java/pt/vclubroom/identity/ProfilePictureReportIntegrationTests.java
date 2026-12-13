package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.endsWith;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.application.UserProvisioningService;
import pt.vclubroom.identity.domain.FortyTwoProfile;

/** Reporting a profile picture (E42-S02): the report keeps it, and an admin's removal with its notice and audit entry. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ProfilePictureReportIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserProvisioningService provisioning;

    @Autowired
    JdbcTemplate jdbc;

    private UUID signInWith42(long ftId, String login, String picture) {
        return provisioning.provisionFromFortyTwo(new FortyTwoProfile(ftId, login, null, "Pic " + login, picture, 2024, "march",
            false, false, List.of("Lisboa"), List.of())).id();
    }

    private static String login(String prefix) {
        return prefix + TestRequests.suffix().replaceAll("[^a-z0-9]", "");
    }

    private UUID readyUpload(UUID owner) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
            insert into media.media_objects (id, owner_id, purpose, kind, content_type, size_bytes, bucket, storage_key, status, created_at)
            values (?, ?, 'PROFILE_PICTURE', 'IMAGE', 'image/png', 1000, 'media-public', ?, 'READY', ?)""",
            id, owner, "profile_picture/" + id + ".png", Timestamp.from(Instant.now()));
        return id;
    }

    private ResultActions send(MockHttpServletRequestBuilder request, UUID who, boolean admin, String json) throws Exception {
        return mvc.perform(request.with(user(who, admin)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private UUID report(UUID reporter, UUID person) throws Exception {
        String body = send(post("/api/reports"), reporter, false,
            "{\"targetType\":\"PROFILE_PICTURE\",\"targetId\":\"" + person + "\",\"reason\":\"INAPPROPRIATE\"}")
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        return UUID.fromString(JsonPath.read(body, "$.id"));
    }

    @Test
    void anUploadedPictureIsReportedAsItWasAndRemovedForGood() throws Exception {
        UUID ana = signInWith42(System.nanoTime(), login("pa"), null);
        UUID rui = signInWith42(System.nanoTime(), login("pr"), null);
        UUID vera = signInWith42(System.nanoTime(), login("pv"), null);
        UUID admin = signInWith42(System.nanoTime(), login("pd"), null);

        send(post("/api/reports"), rui, false, "{\"targetType\":\"PROFILE_PICTURE\",\"targetId\":\"" + ana + "\",\"reason\":\"SPAM\"}")
            .andExpect(status().isNotFound());                                                  // initials: nothing to report
        UUID upload = readyUpload(ana);
        send(post("/api/me/picture/upload"), ana, false, "{\"mediaId\":\"" + upload + "\"}").andExpect(status().isOk());
        UUID first = report(rui, ana);
        UUID second = report(vera, ana);

        mvc.perform(get("/api/admin/reports").with(user(admin, true)))
            .andExpect(jsonPath("$[?(@.id == '" + first + "')].pictureUrl", hasItem(endsWith(upload + ".png"))));
        send(post("/api/admin/reports/{id}/remove-picture", first), admin, true, "{\"reason\":\" \"}")
            .andExpect(jsonPath("$.code").value("REASON_REQUIRED"));
        send(post("/api/admin/reports/{id}/remove-picture", first), rui, false, "{\"reason\":\"no\"}").andExpect(status().isForbidden());

        send(post("/api/admin/reports/{id}/remove-picture", first), admin, true, "{\"reason\":\"Graphic content\"}")
            .andExpect(status().isNoContent());
        mvc.perform(get("/api/me/picture").with(user(ana, false)))
            .andExpect(jsonPath("$.source").value("INITIALS")).andExpect(jsonPath("$.uploadedUrl").value(nullValue()));
        assertThat(jdbc.queryForObject("select status from media.media_objects where id = ?", String.class, upload)).isEqualTo("DELETED");
        assertThat(jdbc.queryForObject("select status from report.reports where id = ?", String.class, second)).isEqualTo("ACTIONED");
        assertThat(jdbc.queryForObject("""
            select details->>'reason' from audit.entries where action = 'PROFILE_PICTURE_REMOVED' and target_id = ? and details->>'reportId' = ?""",
            String.class, ana.toString(), first.toString())).isEqualTo("Graphic content");
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and type = 'PROFILE_PICTURE_REMOVED'", Integer.class, ana) == 1);
        assertThat(jdbc.queryForObject("select body from notification.notifications where recipient_id = ? and type = 'PROFILE_PICTURE_REMOVED'",
            String.class, ana)).doesNotContain("Graphic content").contains("/rules")
            .endsWith("Think this was a mistake? Tell us in Help & feedback.");                          // E42-S09, #1215
    }

    @Test
    void aRemovedFortyTwoPictureComesBackOnlyOnceItChangesAndAChangedPictureIsNotRemoved() throws Exception {
        long ftId = System.nanoTime();
        String anaLogin = login("fa");
        UUID ana = signInWith42(ftId, anaLogin, "https://cdn.intra.42.fr/users/a/old.jpg");
        UUID rui = signInWith42(System.nanoTime(), login("fr"), null);
        UUID admin = signInWith42(System.nanoTime(), login("fd"), null);

        UUID reported = report(rui, ana);
        send(post("/api/admin/reports/{id}/remove-picture", reported), admin, true, "{\"reason\":\"Offensive\"}").andExpect(status().isNoContent());
        mvc.perform(get("/api/me/picture").with(user(ana, false)))
            .andExpect(jsonPath("$.source").value("INITIALS")).andExpect(jsonPath("$.fortyTwoUrl").value(nullValue()));
        send(put("/api/me/picture"), ana, false, "{\"source\":\"FORTY_TWO\"}").andExpect(jsonPath("$.code").value("FORTY_TWO_PICTURE_REMOVED"));

        signInWith42(ftId, anaLogin, "https://cdn.intra.42.fr/users/a/old.jpg");               // same picture: still out
        mvc.perform(get("/api/me").with(user(ana, false))).andExpect(jsonPath("$.avatarUrl").value(nullValue()));
        signInWith42(ftId, anaLogin, "https://cdn.intra.42.fr/users/a/new.jpg");               // a new one may be chosen
        send(put("/api/me/picture"), ana, false, "{\"source\":\"FORTY_TWO\"}")
            .andExpect(jsonPath("$.url").value("https://cdn.intra.42.fr/users/a/new.jpg"));

        UUID again = report(rui, ana);                                                           // #515: a later picture, again
        send(post("/api/reports"), rui, false,                                                   // the same picture: once
            "{\"targetType\":\"PROFILE_PICTURE\",\"targetId\":\"" + ana + "\",\"reason\":\"SPAM\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ALREADY_REPORTED"));
        send(put("/api/me/picture"), ana, false, "{\"source\":\"INITIALS\"}");
        signInWith42(ftId, anaLogin, "https://cdn.intra.42.fr/users/a/newer.jpg");             // changed since the report
        send(post("/api/admin/reports/{id}/remove-picture", again), admin, true, "{\"reason\":\"x\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PICTURE_CHANGED"));
        assertThat(jdbc.queryForObject("select status from report.reports where id = ?", String.class, again)).isEqualTo("OPEN");
    }
}
