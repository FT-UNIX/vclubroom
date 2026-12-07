package pt.vclubroom.notification.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.calendar.events.EventCancelled;
import pt.vclubroom.forum.events.CommentAdded;
import pt.vclubroom.realtime.spi.SubscriptionAuthorizer;
import pt.vclubroom.shared.security.Actor;

/**
 * A space or channel that's gone between an event and its listener (#377): the listener skips those recipients and its
 * publication completes, instead of failing with UnexpectedRollbackException and staying incomplete for a retry.
 */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class GoneSpaceIntegrationTests {

    @Autowired
    ApplicationEventPublisher events;

    @Autowired
    List<SubscriptionAuthorizer> authorizers;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    JdbcTemplate jdbc;

    @Test
    void aCommentInAGoneSpaceTellsNobodyAndCompletes() {
        UUID commentId = UUID.randomUUID();
        UUID postAuthor = UUID.randomUUID();
        UUID parentAuthor = UUID.randomUUID();
        tx.executeWithoutResult(s -> events.publishEvent(new CommentAdded(commentId, UUID.randomUUID(), UUID.randomUUID(),
            UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), postAuthor, parentAuthor, "hello", Instant.now())));

        awaitCompleted("ForumNotificationListener", commentId);
        assertThat(notificationsFor(postAuthor)).isZero();
        assertThat(notificationsFor(parentAuthor)).isZero();
    }

    @Test
    void cancellingAnEventWhoseSpaceIsGoneTellsNobodyAndCompletes() {
        UUID eventId = UUID.randomUUID();
        UUID clubId = UUID.randomUUID();
        UUID spaceId = UUID.randomUUID();                              // never created: the space is gone
        UUID going = UUID.randomUUID();
        Instant startsAt = Instant.now().plus(1, ChronoUnit.DAYS);
        jdbc.update("""
            insert into calendar.events (id, club_id, space_id, era, created_by, title, starts_at, ends_at, status,
                                         created_at, updated_at)
            values (?, ?, ?, 1, ?, 'Gone', ?, ?, 'CANCELLED', now(), now())
            """, eventId, clubId, spaceId, going, Timestamp.from(startsAt), Timestamp.from(startsAt.plus(1, ChronoUnit.HOURS)));
        jdbc.update("insert into calendar.rsvps (event_id, user_id, status, updated_at) values (?, ?, 'GOING', now())",
            eventId, going);

        tx.executeWithoutResult(s -> events.publishEvent(new EventCancelled(eventId, clubId, spaceId, "Gone", startsAt,
            "No room", Instant.now())));

        awaitCompleted("CalendarNotificationListener", eventId);
        assertThat(notificationsFor(going)).isZero();
    }

    @Test
    void subscribingToAGoneChannelIsDeniedWithoutFailing() {
        Actor someone = new Actor(UUID.randomUUID(), false);
        for (String destination : List.of("/topic/channels/" + UUID.randomUUID() + "/posts",
                                          "/topic/channels/" + UUID.randomUUID() + "/messages")) {
            SubscriptionAuthorizer authorizer = authorizers.stream().filter(a -> a.supports(destination)).findFirst()
                .orElseThrow();
            Boolean allowed = tx.execute(s -> authorizer.canSubscribe(someone, destination));
            assertThat(allowed).as(destination).isFalse();
        }
    }

    /** The listener finished its publication: before #377 it failed instead, and the publication stayed incomplete. */
    private void awaitCompleted(String listener, UUID eventKey) {
        await().atMost(Duration.ofSeconds(20)).until(() -> jdbc.queryForObject("""
            select count(*) from public.event_publication
            where listener_id like ? and serialized_event like ? and completion_date is not null
            """, Integer.class, "%" + listener + "%", "%" + eventKey + "%") == 1);
    }

    private int notificationsFor(UUID userId) {
        return jdbc.queryForObject("select count(*) from notification.notifications where recipient_id = ?",
            Integer.class, userId);
    }
}
