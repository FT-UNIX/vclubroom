package pt.vclubroom.report;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.startsWith;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import java.time.Duration;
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
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.application.UserProvisioningService;
import pt.vclubroom.identity.domain.FortyTwoProfile;

/** E42-S10: admins publish new community rules; /rules shows the newest, every version is kept, a notice is optional. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class CommunityRulesIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserProvisioningService provisioning;

    @Autowired
    JdbcTemplate jdbc;

    private UUID person(String prefix) {
        String login = prefix + TestRequests.suffix().replaceAll("[^a-z0-9]", "");
        return provisioning.provisionFromFortyTwo(new FortyTwoProfile(System.nanoTime(), login, null, "Rules " + login, null, 2024, "march",
            false, false, List.of("Lisboa"), List.of())).id();
    }

    private ResultActions publish(UUID who, boolean admin, int base, String body, String note, boolean tell) throws Exception {
        String json = "{\"baseVersion\":" + base + ",\"body\":" + quote(body) + ",\"note\":" + (note == null ? "null" : quote(note))
            + ",\"tellEveryone\":" + tell + "}";
        return mvc.perform(put("/api/admin/community-rules").with(user(who, admin)).with(xsrf(mvc))
            .contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private static String quote(String s) {
        return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n") + "\"";
    }

    private int currentVersion() throws Exception {
        return JsonPath.read(mvc.perform(get("/api/public/community-rules")).andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString(), "$.version");
    }

    @Test
    void theApprovedTextIsThereFromTheStartWithoutItsTitle() throws Exception {
        mvc.perform(get("/api/admin/community-rules/versions/1").with(user(person("rv"), true)))
            .andExpect(jsonPath("$.body", startsWith("Clubroom is where 42 Lisboa students")))
            .andExpect(jsonPath("$.publishedAt").value("2026-12-07T12:00:00Z"))
            .andExpect(jsonPath("$.publishedBy").doesNotExist());
        String v1 = jdbc.queryForObject("select body from report.community_rules where version = 1", String.class);
        assertThat(v1).doesNotContain("# Community rules").doesNotContain("Last updated").contains("## 1. Be respectful");
    }

    @Test
    void anAdminPublishesANewVersionAndEveryoneCanBeTold() throws Exception {
        UUID admin = person("ra");
        UUID ana = person("rp");
        int base = currentVersion();

        publish(ana, false, base, "New rules", null, false).andExpect(status().isForbidden());
        publish(admin, true, base, "  ", null, false).andExpect(jsonPath("$.code").value("RULES_EMPTY"));
        publish(admin, true, base, "x".repeat(20_001), null, false).andExpect(jsonPath("$.code").value("RULES_TOO_LONG"));
        publish(admin, true, base, "New rules", " ", true).andExpect(jsonPath("$.code").value("RULES_NOTE_REQUIRED"));

        publish(admin, true, base, "## 1. Be kind\n\nAlways.", null, false).andExpect(status().isOk())
            .andExpect(jsonPath("$.version").value(base + 1));
        mvc.perform(get("/api/public/community-rules"))                                         // public, no sign-in
            .andExpect(jsonPath("$.version").value(base + 1))
            .andExpect(jsonPath("$.body").value("## 1. Be kind\n\nAlways."))
            .andExpect(jsonPath("$.note").doesNotExist());
        assertThat(jdbc.queryForObject("select count(*) from notification.notifications where type = 'COMMUNITY_RULES_UPDATED' and data->>'version' = ?",
            Integer.class, String.valueOf(base + 1))).isZero();

        publish(admin, true, base, "Someone else's edit", null, false)                          // opened before that save
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("RULES_CHANGED"));
        publish(admin, true, base + 1, "## 1. Be kind\n\nAlways.", null, false).andExpect(jsonPath("$.code").value("RULES_UNCHANGED"));

        publish(admin, true, base + 1, "## 1. Be kind\n\nAlways, also in emoji.", "Emoji count too.", true).andExpect(status().isOk());
        mvc.perform(get("/api/public/community-rules")).andExpect(jsonPath("$.note").value("Emoji count too."));
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
            "select count(*) from notification.notifications where recipient_id = ? and type = 'COMMUNITY_RULES_UPDATED'", Integer.class, ana) == 1);
        assertThat(jdbc.queryForObject("select body from notification.notifications where recipient_id = ? and type = 'COMMUNITY_RULES_UPDATED'",
            String.class, ana)).isEqualTo("What changed: Emoji count too.");

        mvc.perform(get("/api/admin/community-rules/versions").with(user(admin, true)))
            .andExpect(jsonPath("$[0].version").value(base + 2))
            .andExpect(jsonPath("$[0].note").value("Emoji count too."))
            .andExpect(jsonPath("$[0].publishedBy.id").value(admin.toString()))
            .andExpect(jsonPath("$[1].version").value(base + 1));
        mvc.perform(get("/api/admin/community-rules/versions").with(user(ana, false))).andExpect(status().isForbidden());
        assertThat(jdbc.queryForObject("select count(*) from audit.entries where action = 'RULES_UPDATED' and actor_id = ?", Integer.class, admin))
            .isEqualTo(2);
    }
}
