package pt.vclubroom.notification.application;

import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.shared.web.AppLinks;
import pt.vclubroom.space.api.SpaceAccessPolicy;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.calendar.api.RsvpQuery;
import pt.vclubroom.calendar.api.RsvpStatus;
import pt.vclubroom.calendar.events.EventCancelled;
import pt.vclubroom.calendar.events.EventReminderDue;
import pt.vclubroom.calendar.events.EventScheduled;
import pt.vclubroom.calendar.events.EventUpdated;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.space.api.SpaceAudience;

/**
 * A new event reaches the club members who can read its space (R-06); a change, a cancellation or a reminder reaches
 * the people who said they were going or interested.
 */
@Component
class CalendarNotificationListener {

    private static final Set<RsvpStatus> ANSWERED = Set.of(RsvpStatus.GOING, RsvpStatus.INTERESTED);

    private final SpaceAudience audience;
    private final SpaceAccessPolicy spaceAccess;
    private final RsvpQuery rsvps;
    private final NotificationDispatcher dispatcher;

    /** When, as an email or a notification says it: "Saturday 14 Dec, 18:00", in the campus's time. */
    private final DateTimeFormatter when;
    private final String zoneName;

    CalendarNotificationListener(SpaceAudience audience, SpaceAccessPolicy spaceAccess, RsvpQuery rsvps, NotificationDispatcher dispatcher,
                                 @Value("${app.calendar.display-zone:Europe/Lisbon}") ZoneId zone) {
        this.when = DateTimeFormatter.ofPattern("EEEE d MMM, HH:mm", Locale.ENGLISH).withZone(zone);
        this.zoneName = "Europe/Lisbon".equals(zone.getId()) ? "Lisbon time" : zone.getId();
        this.audience = audience;
        this.spaceAccess = spaceAccess;
        this.rsvps = rsvps;
        this.dispatcher = dispatcher;
    }

    @ApplicationModuleListener
    void on(EventScheduled e) {
        Set<UUID> recipients = new HashSet<>(audience.clubMembersWithReadAccess(e.spaceId()));
        recipients.remove(e.createdBy());
        dispatcher.dispatch(new NotificationDraft(NotificationType.EVENT_SCHEDULED, "New event: " + e.title(), null,
            AppLinks.event(e.eventId()), Map.of("eventId", e.eventId(), "startsAt", e.startsAt().toString()),
            "EVENT_SCHEDULED:" + e.eventId()), recipients);
    }

    /** One notice per change (the dedup key carries its time). */
    @ApplicationModuleListener
    void on(EventUpdated e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.EVENT_UPDATED, e.title() + " changed",
            "Check the new time and place.", AppLinks.event(e.eventId()), Map.of("eventId", e.eventId(), "startsAt", e.startsAt().toString()),
            "EVENT_UPDATED:" + e.eventId() + ":" + e.occurredAt()), answeredReaders(e.eventId(), e.spaceId()));
    }

    /** One per reminder and start time: an event moved after a reminder can remind again for its new time. */
    @ApplicationModuleListener
    void on(EventReminderDue e) {
        String title = ("DAY_BEFORE".equals(e.kind()) ? "Tomorrow: " : "In an hour: ") + e.title();
        NotificationDraft draft = new NotificationDraft(NotificationType.EVENT_REMINDER, title, whenAndWhere(e), AppLinks.event(e.eventId()),
            Map.of("eventId", e.eventId(), "startsAt", e.startsAt().toString()),
            "EVENT_REMINDER:" + e.eventId() + ":" + e.kind() + ":" + e.startsAt());
        Set<UUID> answered = answeredReaders(e.eventId(), e.spaceId());
        Set<UUID> going = rsvps.attendees(e.eventId(), Set.of(RsvpStatus.GOING)).stream().filter(answered::contains).collect(Collectors.toSet());
        dispatcher.dispatch(draft, going, true);                       // U-19: going people hear it even while Busy
        dispatcher.dispatch(draft, answered.stream().filter(id -> !going.contains(id)).collect(Collectors.toSet()));
    }

    @ApplicationModuleListener
    void on(EventCancelled e) {
        NotificationDraft draft = new NotificationDraft(NotificationType.EVENT_CANCELLED, e.title() + " is cancelled",
            cancellation(e), AppLinks.event(e.eventId()), Map.of("eventId", e.eventId()), "EVENT_CANCELLED:" + e.eventId());
        Set<UUID> answered = e.spaceId() == null ? rsvps.attendees(e.eventId(), ANSWERED) : answeredReaders(e.eventId(), e.spaceId());
        Set<UUID> going = rsvps.attendees(e.eventId(), Set.of(RsvpStatus.GOING)).stream().filter(answered::contains).collect(Collectors.toSet());
        dispatcher.dispatch(draft, going, true);                       // design audit 2026-12-08: as reminders, through Busy
        dispatcher.dispatch(draft, answered.stream().filter(id -> !going.contains(id)).collect(Collectors.toSet()));
    }

    /**
     * #1019: when, in the campus's time, and where: the place, "Online", both, or neither for a row raised before
     * reminders carried them.
     */
    String whenAndWhere(EventReminderDue e) {
        String place = e.location() == null || e.location().isBlank() ? null : e.location().strip();
        boolean online = Boolean.TRUE.equals(e.online());
        String where = place != null && online ? place + " and online" : place != null ? place : online ? "Online" : null;
        return where == null ? when(e.startsAt()) : when(e.startsAt()) + " · " + where;
    }

    /** #1019: which event (the title says it), when it was to be, and why, when the host said. */
    String cancellation(EventCancelled e) {
        String was = "It was on " + when(e.startsAt()) + ".";
        return e.reason() == null || e.reason().isBlank() ? was : was + " Reason: " + e.reason().strip();
    }

    private String when(Instant at) {
        return when.format(at) + " (" + zoneName + ")";
    }

    /**
     * Those who answered and can still read the event's space: someone who left or lost access hears no more, and nobody
     * does once the space is gone (filterReadableSpaces doesn't throw, so the transaction stays usable: #377).
     */
    private Set<UUID> answeredReaders(UUID eventId, UUID spaceId) {
        return rsvps.attendees(eventId, ANSWERED).stream()
            .filter(userId -> spaceAccess.filterReadableSpaces(new Actor(userId, false), Set.of(spaceId)).contains(spaceId))
            .collect(Collectors.toSet());
    }
}
