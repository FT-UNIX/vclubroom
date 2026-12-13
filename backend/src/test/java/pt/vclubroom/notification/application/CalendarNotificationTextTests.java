package pt.vclubroom.notification.application;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.time.ZoneId;
import java.util.UUID;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.club.api.ClubStatus;
import pt.vclubroom.club.api.JoinPolicy;
import pt.vclubroom.calendar.events.EventCancelled;
import pt.vclubroom.calendar.events.EventReminderDue;

/** #1019: a reminder says when and where; a cancellation says when it was to be, and why. */
class CalendarNotificationTextTests {

    private static final UUID CHESS = UUID.randomUUID();

    private final CalendarNotificationListener listener = new CalendarNotificationListener(null, null, null, null, clubs(),
        ZoneId.of("Europe/Lisbon"), null);

    private static ClubCatalog clubs() {
        ClubCatalog clubs = Mockito.mock(ClubCatalog.class);
        ClubSnapshot chess = new ClubSnapshot(CHESS, "chess", "Chess Club", ClubStatus.ACTIVE, JoinPolicy.values()[0], 1);
        Mockito.when(clubs.findById(CHESS)).thenReturn(Optional.of(chess));
        return clubs;
    }

    /** Saturday 19 December 2026, 18:00 in Lisbon (UTC+0 in winter). */
    private static final Instant SATURDAY = Instant.parse("2026-12-19T18:00:00Z");

    private static EventReminderDue reminder(String location, boolean online) {
        return new EventReminderDue(UUID.randomUUID(), CHESS, UUID.randomUUID(), "Chess night", SATURDAY,
            "DAY_BEFORE", Instant.now(), location, online);
    }

    @Test
    void aReminderSaysWhenAndWhere() {
        assertThat(listener.whenAndWhere(reminder(" Lab 2 ", false)))
            .isEqualTo("Saturday 19 Dec, 18:00 (Lisbon time) · Chess Club · Lab 2");
        assertThat(listener.whenAndWhere(reminder(null, true)))
            .isEqualTo("Saturday 19 Dec, 18:00 (Lisbon time) · Chess Club · Online");
        assertThat(listener.whenAndWhere(reminder("Lab 2", true)))
            .isEqualTo("Saturday 19 Dec, 18:00 (Lisbon time) · Chess Club · Lab 2 and online");
        assertThat(listener.whenAndWhere(reminder(" ", false))).as("an older row: no place")
            .isEqualTo("Saturday 19 Dec, 18:00 (Lisbon time) · Chess Club");
    }

    /** #1325 (TZ-1, TZ-2): someone on another clock gets theirs in brackets, with the day when it's another one. */
    @Test
    void aReminderAddsTheirOwnTime() {
        assertThat(listener.whenAndWhere(reminder(null, false), ZoneId.of("Europe/Lisbon")))
            .isEqualTo("Saturday 19 Dec, 18:00 (Lisbon time) · Chess Club");
        assertThat(listener.whenAndWhere(reminder(null, false), ZoneId.of("Europe/London")))
            .as("the same clock in December: nothing to add")
            .isEqualTo("Saturday 19 Dec, 18:00 (Lisbon time) · Chess Club");
        assertThat(listener.whenAndWhere(reminder(null, false), ZoneId.of("Europe/Paris")))
            .isEqualTo("Saturday 19 Dec, 18:00 (Lisbon time; 19:00 your time) · Chess Club");
        assertThat(listener.whenAndWhere(reminder(null, false), ZoneId.of("Asia/Tokyo")))
            .isEqualTo("Saturday 19 Dec, 18:00 (Lisbon time; Sun 20 Dec, 03:00 your time) · Chess Club");
    }

    @Test
    void summerTimeIsLisbonsToo() {
        EventReminderDue june = new EventReminderDue(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "Picnic",
            Instant.parse("2027-06-05T17:00:00Z"), "HOUR_BEFORE", Instant.now(), null, false);
        assertThat(listener.whenAndWhere(june)).isEqualTo("Saturday 5 Jun, 18:00 (Lisbon time)");
    }

    @Test
    void aCancellationSaysWhenItWasAndWhy() {
        EventCancelled rain = new EventCancelled(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "Chess night",
            SATURDAY, " Rain ", Instant.now());
        assertThat(listener.cancellation(rain)).isEqualTo("It was on Saturday 19 Dec, 18:00 (Lisbon time). Reason: Rain");
        EventCancelled noReason = new EventCancelled(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "Chess night",
            SATURDAY, null, Instant.now());
        assertThat(listener.cancellation(noReason)).isEqualTo("It was on Saturday 19 Dec, 18:00 (Lisbon time).");
    }
}
