package pt.vclubroom.identity;

import static org.hamcrest.Matchers.endsWith;
import static org.hamcrest.Matchers.nullValue;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.sql.Timestamp;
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

/** Settings › Profile › picture (E42-S01): the 42 picture by default, initials, or my own upload, kept while unused. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ProfilePictureIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserProvisioningService provisioning;

    @Autowired
    JdbcTemplate jdbc;

    private UUID signInWith42(long ftId, String login, String picture) {
        return provisioning.provisionFromFortyTwo(new FortyTwoProfile(ftId, login, null, "Pic Tester", picture, 2024, "march",
            false, false, List.of("Lisboa"), List.of())).id();
    }

    private UUID readyUpload(UUID owner) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
            insert into media.media_objects (id, owner_id, purpose, kind, content_type, size_bytes, bucket, storage_key, status, created_at)
            values (?, ?, 'PROFILE_PICTURE', 'IMAGE', 'image/png', 1000, 'media-public', ?, 'READY', ?)""",
            id, owner, "profile_picture/" + id + ".png", Timestamp.from(Instant.now()));
        return id;
    }

    private ResultActions send(MockHttpServletRequestBuilder request, UUID who, String json) throws Exception {
        return mvc.perform(request.with(user(who, false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private String mediaStatus(UUID id) {
        return jdbc.queryForObject("select status from media.media_objects where id = ?", String.class, id);
    }

    @Test
    void theFortyTwoPictureByDefaultThenInitialsOrMyOwnUploadWhichIsKept() throws Exception {
        long ftId = System.nanoTime();
        String login = "pic" + TestRequests.suffix().replaceAll("[^a-z0-9]", "");
        UUID me = signInWith42(ftId, login, "https://cdn.intra.42.fr/users/a/one.jpg");

        mvc.perform(get("/api/me/picture").with(user(me, false)))
            .andExpect(jsonPath("$.source").value("FORTY_TWO"))
            .andExpect(jsonPath("$.url").value("https://cdn.intra.42.fr/users/a/one.jpg"))
            .andExpect(jsonPath("$.uploadedUrl").value(nullValue()));

        send(put("/api/me/picture"), me, "{\"source\":\"INITIALS\"}").andExpect(status().isOk())
            .andExpect(jsonPath("$.source").value("INITIALS")).andExpect(jsonPath("$.url").value(nullValue()));
        mvc.perform(get("/api/me").with(user(me, false))).andExpect(jsonPath("$.avatarUrl").value(nullValue()));

        signInWith42(ftId, login, "https://cdn.intra.42.fr/users/a/two.jpg");                  // a new 42 picture: my choice stays
        mvc.perform(get("/api/me/picture").with(user(me, false)))
            .andExpect(jsonPath("$.source").value("INITIALS"))
            .andExpect(jsonPath("$.fortyTwoUrl").value("https://cdn.intra.42.fr/users/a/two.jpg"));

        send(put("/api/me/picture"), me, "{\"source\":\"UPLOAD\"}").andExpect(jsonPath("$.code").value("NO_UPLOADED_PICTURE"));
        send(put("/api/me/picture"), me, "{\"source\":\"SOMETHING\"}").andExpect(status().isBadRequest());

        UUID first = readyUpload(me);
        send(post("/api/me/picture/upload"), me, "{\"mediaId\":\"" + first + "\"}").andExpect(status().isOk())
            .andExpect(jsonPath("$.source").value("UPLOAD")).andExpect(jsonPath("$.url").value(endsWith(first + ".png")));
        mvc.perform(get("/api/users/{id}", me).with(user(UUID.randomUUID(), false)))
            .andExpect(jsonPath("$.avatarUrl").value(endsWith(first + ".png")));

        send(put("/api/me/picture"), me, "{\"source\":\"FORTY_TWO\"}")                       // the upload is kept, to come back
            .andExpect(jsonPath("$.url").value("https://cdn.intra.42.fr/users/a/two.jpg"))
            .andExpect(jsonPath("$.uploadedUrl").value(endsWith(first + ".png")));
        assertThat(mediaStatus(first)).isEqualTo("ATTACHED");

        UUID second = readyUpload(me);
        send(post("/api/me/picture/upload"), me, "{\"mediaId\":\"" + second + "\"}")
            .andExpect(jsonPath("$.url").value(endsWith(second + ".png")));
        assertThat(mediaStatus(first)).isEqualTo("DELETED");                                    // replaced: gone for good

        send(delete("/api/me/picture/upload"), me, "").andExpect(status().isOk())
            .andExpect(jsonPath("$.source").value("INITIALS")).andExpect(jsonPath("$.uploadedUrl").value(nullValue()));
        assertThat(mediaStatus(second)).isEqualTo("DELETED");
    }

    @Test
    void onlyMyOwnUploadsAndNoFortyTwoPictureWithoutFortyTwo() throws Exception {
        UUID me = signInWith42(System.nanoTime(), "np" + TestRequests.suffix().replaceAll("[^a-z0-9]", ""), null);
        UUID someone = signInWith42(System.nanoTime(), "so" + TestRequests.suffix().replaceAll("[^a-z0-9]", ""), null);

        mvc.perform(get("/api/me/picture").with(user(me, false))).andExpect(jsonPath("$.source").value("INITIALS"));
        send(put("/api/me/picture"), me, "{\"source\":\"FORTY_TWO\"}").andExpect(jsonPath("$.code").value("NO_FORTY_TWO_PICTURE"));

        UUID theirs = readyUpload(someone);
        send(post("/api/me/picture/upload"), me, "{\"mediaId\":\"" + theirs + "\"}")
            .andExpect(jsonPath("$.code").value("MEDIA_NOT_ATTACHABLE"));
        assertThat(mediaStatus(theirs)).isEqualTo("READY");
    }
}
