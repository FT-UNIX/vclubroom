package pt.vclubroom.discovery.bridge;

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
import pt.vclubroom.club.api.ClubStatus;
import pt.vclubroom.club.api.JoinPolicy;
import pt.vclubroom.club.events.ClubApproved;
import pt.vclubroom.club.events.ClubProfileUpdated;
import pt.vclubroom.forum.events.PostPublished;
import pt.vclubroom.membership.events.MemberJoined;

/** Discovery in Rust (E61-S07): the events its club cards are built from are told to Rust, each as its whole record. */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class DiscoveryBridgeIntegrationTests {

    @Autowired
    NamedParameterJdbcTemplate jdbc;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    ApplicationEventPublisher events;

    @Test
    void theClubCardsEventsAreToldToRust() {
        UUID club = UUID.randomUUID();
        UUID person = UUID.randomUUID();
        Instant now = Instant.now();
        tx.executeWithoutResult(s -> {
            events.publishEvent(new ClubProfileUpdated(club, "chess", "Chess", null, "Weekly games", "Games",
                List.of("board"), null, null, JoinPolicy.OPEN, ClubStatus.ACTIVE, 1, now));
            events.publishEvent(new ClubApproved(club, "chess", "Chess", person, UUID.randomUUID(), 1, now));
            events.publishEvent(new MemberJoined(club, person, UUID.randomUUID(), "JOIN", now));
            events.publishEvent(new PostPublished(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), club, person, 1,
                "Hello", "Hi", now));
        });
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() -> {
            List<String> kinds = jdbc.queryForList("""
                select kind || ' ' || coalesce(payload->>'name', payload->>'title', payload->>'via') from outbox.messages
                where target = 'rust' and payload->>'clubId' = :club order by kind""",
                new MapSqlParameterSource("club", club.toString()), String.class);
            // contains, not exactly: in the whole app, approving the club also makes its founder a member and an owner,
            // and those events go to Rust too (membership.member_joined FOUNDED, membership.owner_added).
            assertThat(kinds).contains("club.approved Chess", "club.profile_updated Chess", "forum.post_published Hello",
                "membership.member_joined JOIN");
        });
    }
}
