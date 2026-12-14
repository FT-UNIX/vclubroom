package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import com.jayway.jsonpath.JsonPath;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.audit.api.AuditTrail;

/**
 * #1427: an admin action and its audit entry commit together (the handler's transaction, which the service and
 * AuditTrail join): when the entry can't be written, the action doesn't happen either.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class AdminAuditRollbackIntegrationTests {

    private static final UUID ADMIN = UUID.randomUUID();

    @Autowired
    MockMvc mvc;

    @Autowired
    JdbcTemplate jdbc;

    @MockitoSpyBean
    AuditTrail audit;

    @Test
    void anActionWhoseAuditEntryFailsIsUndone() throws Exception {
        String login = "aud-" + TestRequests.suffix();
        String body = mvc.perform(post("/api/admin/users").with(user(ADMIN, true)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"%s\",\"displayName\":\"Ida\",\"temporaryPassword\":\"temporary-123\"}".formatted(login)))
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        UUID id = UUID.fromString(JsonPath.read(body, "$.id"));

        doThrow(new IllegalStateException("audit log unavailable"))
            .when(audit).record(any(), eq("ACCOUNT_DISABLED"), any(), any(), any(), any());   // #1251: a disable is its own entry
        // MockMvc has no servlet error page: the failure comes out as the exception itself (a real server answers 500)
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> mvc.perform(patch("/api/admin/users/{id}", id)
                .with(user(ADMIN, true)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"DISABLED\",\"reason\":\"Left the school\"}")))
            .rootCause().isInstanceOf(IllegalStateException.class).hasMessage("audit log unavailable");
        assertThat(jdbc.queryForObject("select status from identity.users where id = ?", String.class, id)).isEqualTo("ACTIVE");
        assertThat(jdbc.queryForObject("select count(*) from audit.entries where target_id = ? and action = 'ACCOUNT_DISABLED'",
            Long.class, id.toString())).isZero();
    }
}
