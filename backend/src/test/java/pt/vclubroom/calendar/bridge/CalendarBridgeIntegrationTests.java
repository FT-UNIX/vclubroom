package pt.vclubroom.calendar.bridge;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.awaitility.Awaitility;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.club.events.ClubArchived;

/**
 * The calendar in Rust, its listeners here (E61-S07): an event Rust raises in the outbox reaches Java's listener as
 * the Spring event it always took; a club's archival is told to Rust.
 */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class CalendarBridgeIntegrationTests {

    @Autowired
    NamedParameterJdbcTemplate jdbc;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    ApplicationEventPublisher events;

    @Test
    void aCancellationFromRustBecomesANotification() {
        UUID event = UUID.randomUUID();
        UUID person = UUID.randomUUID();
        jdbc.update("""
            insert into calendar.events (id, club_id, space_id, era, created_by, title, starts_at, ends_at, status,
                                         created_at, updated_at)
            values (:id, :club, :space, 1, :person, 'Board games', now() + interval '1 day', now() + interval '2 days',
                    'CANCELLED', now(), now())""",
            new MapSqlParameterSource("id", event).addValue("club", UUID.randomUUID())
                .addValue("space", UUID.randomUUID()).addValue("person", person));
        jdbc.update("insert into calendar.rsvps (event_id, user_id, status, updated_at) values (:e, :p, 'GOING', now())",
            new MapSqlParameterSource("e", event).addValue("p", person));
        // No space: the listener tells everyone who answered (an event whose space is gone).
        String payload = """
            {"eventId":"%s","clubId":"%s","spaceId":null,"title":"Board games","startsAt":"2026-12-10T18:00:00Z",
             "reason":"Rain","occurredAt":"2026-12-08T10:00:00.123456Z"}""".formatted(event, UUID.randomUUID());
        jdbc.update("insert into outbox.messages (id, target, kind, payload) values (:id, 'java', :kind, cast(:payload as jsonb))",
            new MapSqlParameterSource("id", UUID.randomUUID()).addValue("kind", CalendarBridge.CANCELLED).addValue("payload", payload));
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() -> {
            List<String> titles = jdbc.queryForList(
                "select title from notification.notifications where recipient_id = :p and dedup_key = :key",
                new MapSqlParameterSource("p", person).addValue("key", "EVENT_CANCELLED:" + event), String.class);
            assertThat(titles).singleElement().asString().startsWith("Cancelled: Board games (");   // NT-T5
        });
    }

    @Test
    void anArchivedClubIsToldToRust() {
        UUID club = UUID.randomUUID();
        tx.executeWithoutResult(s -> events.publishEvent(new ClubArchived(club, "Chess", 1, UUID.randomUUID(), null, Instant.now())));
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() -> {
            List<String> rows = jdbc.queryForList("""
                select (payload->>'endedEra') || ' ' || (payload->>'name') from outbox.messages
                where target = 'rust' and kind = :kind and payload->>'clubId' = :club""",
                new MapSqlParameterSource("kind", CalendarBridge.CLUB_ARCHIVED).addValue("club", club.toString()), String.class);
            assertThat(rows).as("the whole record: history reads it too").containsExactly("1 Chess");
        });
    }
}
