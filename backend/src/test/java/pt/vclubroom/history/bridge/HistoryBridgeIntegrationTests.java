package pt.vclubroom.history.bridge;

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
import pt.vclubroom.club.events.ClubCreationRequested;
import pt.vclubroom.club.events.ClubRevived;
import pt.vclubroom.membership.events.OwnerAdded;
import pt.vclubroom.membership.events.OwnerRemoved;
import pt.vclubroom.membership.events.OwnerSteppedDown;

/** History in Rust (E61-S07): the events its timelines are built from are told to Rust, each as its whole record. */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class HistoryBridgeIntegrationTests {

    @Autowired
    NamedParameterJdbcTemplate jdbc;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    ApplicationEventPublisher events;

    @Test
    void theTimelinesEventsAreToldToRust() {
        UUID club = UUID.randomUUID();
        UUID person = UUID.randomUUID();
        UUID admin = UUID.randomUUID();
        Instant now = Instant.parse("2026-12-08T10:00:00.123400Z");
        tx.executeWithoutResult(s -> {
            events.publishEvent(new ClubCreationRequested(club, "chess", "Chess", person, now));
            events.publishEvent(new ClubRevived(club, "Chess", 2, person, admin, UUID.randomUUID(), now));
            events.publishEvent(new OwnerAdded(club, person, "INVITATION", admin, now));
            events.publishEvent(new OwnerSteppedDown(club, person, now));
            events.publishEvent(new OwnerRemoved(club, person, "Inactive", admin, now));
        });
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() -> {
            List<String> kinds = jdbc.queryForList("""
                select kind || ' ' || (payload->>'occurredAt') from outbox.messages
                where target = 'rust' and payload->>'clubId' = :club order by kind""",
                new MapSqlParameterSource("club", club.toString()), String.class);
            // The instant as Instant.toString writes it: the Rust side builds the owners' dedup keys from it.
            String at = " 2026-12-08T10:00:00.123400Z";
            assertThat(kinds).containsExactly("club.creation_requested" + at, "club.revived" + at,
                "membership.owner_added" + at, "membership.owner_removed" + at, "membership.owner_stepped_down" + at);
        });
    }
}
