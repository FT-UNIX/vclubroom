package pt.vclubroom.ops;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;

import com.jayway.jsonpath.JsonPath;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import pt.vclubroom.TestcontainersConfiguration;

/** #1251 (AR-1, AR-2): Needs you's counts, one per kind; others' rows may exist, so each check is a difference. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class NeedsYouIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    JdbcTemplate jdbc;

    private final UUID admin = UUID.randomUUID();
    private final List<UUID> tickets = new java.util.ArrayList<>();
    private final String target = UUID.randomUUID().toString();
    private final String aboutMe = UUID.randomUUID().toString();

    @AfterEach
    void cleanUp() {
        tickets.forEach(id -> jdbc.update("delete from support.tickets where id = ?", id));
        jdbc.update("delete from report.reports where target_id in (?, ?)", target, aboutMe);
    }

    @Test
    void eachKindCountsOnceAndNeverTheViewersOwnReports() throws Exception {
        Map<String, Integer> before = counts();
        for (int i = 0; i < 2; i++) {                                                   // two reporters, one thing (MO-13)
            report(target, UUID.randomUUID());
        }
        report(aboutMe, admin);                                                          // MO-9: about the viewer
        ticket("CANT_LOG_IN", "LOST_42", "RECEIVED", "3 days");                         // locked out: at once, and only there
        ticket("CANT_LOG_IN", "FORGOT_PASSWORD", "OPEN", "2 days");                     // waiting over a day
        ticket("BUG", null, "RECEIVED", "25 hours");                                    // waiting over a day
        ticket("BUG", null, "RECEIVED", "2 hours");                                     // not yet
        ticket("BUG", null, "WAITING_ON_REPORTER", "3 days");                           // waiting for them, not us
        ticket("BUG", null, "RESOLVED", "3 days");

        Map<String, Integer> after = counts();
        assertThat(after.get("reports") - before.get("reports")).isEqualTo(1);
        assertThat(after.get("lockedOut") - before.get("lockedOut")).isEqualTo(1);
        assertThat(after.get("helpWaiting") - before.get("helpWaiting")).isEqualTo(2);
        assertThat(List.of(after.get("reviews"), after.get("offers"), after.get("deletionsDue"))).containsOnly(0);
        assertThat(after).containsKeys("clubApprovals", "revivals", "noOwner");
    }

    @Test
    void onlyAdminsSeeThem() throws Exception {
        mvc.perform(get("/api/admin/needs-you").with(user(UUID.randomUUID(), false))).andExpect(status().isForbidden());
    }

    private Map<String, Integer> counts() throws Exception {
        String body = mvc.perform(get("/api/admin/needs-you").with(user(admin, true))).andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        return JsonPath.read(body, "$");
    }

    private void report(String targetId, UUID author) {
        jdbc.update("""
            insert into report.reports (id, reporter_id, target_type, target_id, target_author_id, reason, status, created_at)
            values (gen_random_uuid(), gen_random_uuid(), 'USER', ?, ?, 'SPAM', 'OPEN', now())""", targetId, author);
    }

    private void ticket(String type, String reason, String status, String age) {
        UUID id = UUID.randomUUID();
        tickets.add(id);
        jdbc.update("""
            insert into support.tickets (id, number, reporter_id, contact_email, type, title, description, status,
              cant_log_in_reason, created_at, updated_at)
            values (?, nextval('support.ticket_number_seq'), case when ? = 'CANT_LOG_IN' then null else gen_random_uuid() end,
              case when ? = 'CANT_LOG_IN' then 'x@example.test' end, ?, 'Help', 'Please', ?, ?,
              now() - ?::interval, now() - ?::interval)""", id, type, type, type, status, reason, age, age);
    }
}
