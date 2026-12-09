package pt.vclubroom.notification;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.notification.application.NotificationDispatcher;
import pt.vclubroom.notification.application.NotificationDraft;
import pt.vclubroom.notification.domain.NotificationType;

/**
 * E61-S08: deployments hand every notification to the Rust backend, in the listener's transaction. Rust's notify
 * crate reads these rows (backend-rs/crates/areas/notify, dispatch::Request), so their shape is the contract.
 */
@SpringBootTest(properties = "app.notifications.dispatch=outbox")
@Import(TestcontainersConfiguration.class)
class NotificationHandOffIntegrationTests {

    @Autowired
    NotificationDispatcher dispatcher;

    @Autowired
    JdbcTemplate jdbc;

    @Test
    void aNotificationBecomesRequestsOfAtMost500RecipientsAndNoRowsHere() {
        String key = "NEW_POST:" + UUID.randomUUID();
        UUID actor = UUID.randomUUID();
        List<UUID> people = IntStream.range(0, 1001).mapToObj(i -> UUID.randomUUID()).toList();
        dispatcher.dispatch(new NotificationDraft(NotificationType.NEW_POST, "New post", null, "/posts/1",
            Map.of("postId", "1"), key), people, actor);

        List<Map<String, Object>> rows = jdbc.queryForList("""
            select jsonb_array_length(payload->'recipients') as n, payload->>'actorId' as actor, payload->>'throughBusy' as busy,
                   payload->'draft'->>'type' as type, payload->'draft'->>'link' as link, payload->'draft'->'data'->>'postId' as post,
                   payload->'draft'->>'body' as body
            from outbox.messages where target = 'rust' and kind = 'notify.requested' and payload->'draft'->>'dedupKey' = ?
            order by n desc""", key);
        assertThat(rows).extracting(r -> ((Number) r.get("n")).intValue()).containsExactly(500, 500, 1);
        assertThat(rows).allSatisfy(r -> {
            assertThat(r.get("actor")).isEqualTo(actor.toString());
            assertThat(r.get("busy")).isEqualTo("false");
            assertThat(r.get("type")).isEqualTo("NEW_POST");
            assertThat(r.get("link")).isEqualTo("/posts/1");
            assertThat(r.get("post")).isEqualTo("1");
            assertThat(r.get("body")).isNull();
        });
        assertThat(jdbc.queryForObject("select count(*) from notification.notifications where dedup_key = ?", Long.class, key))
            .isZero();
    }

    @Test
    void throughBusyTravelsWithTheRequest() {
        String key = "EVENT_REMINDER:" + UUID.randomUUID();
        dispatcher.dispatch(new NotificationDraft(NotificationType.EVENT_REMINDER, "Tomorrow: Chess", null, "/events/1",
            Map.of(), key), List.of(UUID.randomUUID()), true);
        assertThat(jdbc.queryForObject("""
            select payload->>'throughBusy' from outbox.messages where kind = 'notify.requested'
              and payload->'draft'->>'dedupKey' = ?""", String.class, key)).isEqualTo("true");
    }
}
