package pt.vclubroom.calendar.bridge;

import org.springframework.context.ApplicationEventPublisher;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.calendar.events.EventCancelled;
import pt.vclubroom.calendar.events.EventReminderDue;
import pt.vclubroom.calendar.events.EventScheduled;
import pt.vclubroom.calendar.events.EventUpdated;
import pt.vclubroom.club.events.ClubArchived;
import pt.vclubroom.shared.outbox.BridgeEvent;
import pt.vclubroom.shared.outbox.OutboxWriter;
import tools.jackson.databind.ObjectMapper;

/**
 * The calendar moved to the Rust backend (E61-S07, backend-rs/crates/areas/calendar). Its events still have listeners
 * here: notifications and the activity feed. Rust raises them in the outbox (calendar.*), and this turns each row back
 * into the Spring event those listeners take: the payload is the record's JSON. The other way, an archived club's
 * future events are cancelled in Rust, and its timeline gets the archival (history reads the same row). (Someone
 * leaving a club reaches Rust through goals' bridge, which raises membership.member_left for every area there.)
 *
 * <p>Stays, with calendar/events, when the rest of Java's calendar module is deleted, until those listeners move too.
 */
@Component
class CalendarBridge {

    static final String SCHEDULED = "calendar.event_scheduled";
    static final String UPDATED = "calendar.event_updated";
    static final String CANCELLED = "calendar.event_cancelled";
    static final String REMINDER_DUE = "calendar.event_reminder_due";
    static final String CLUB_ARCHIVED = "club.archived";

    private final ApplicationEventPublisher events;
    private final OutboxWriter outbox;
    private final ObjectMapper json;

    CalendarBridge(ApplicationEventPublisher events, OutboxWriter outbox, ObjectMapper json) {
        this.events = events;
        this.outbox = outbox;
        this.json = json;
    }

    @ApplicationModuleListener
    void on(BridgeEvent event) {
        Class<?> type = switch (event.kind()) {
            case SCHEDULED -> EventScheduled.class;
            case UPDATED -> EventUpdated.class;
            case CANCELLED -> EventCancelled.class;
            case REMINDER_DUE -> EventReminderDue.class;
            default -> null;
        };
        if (type != null) {
            events.publishEvent(json.readValue(event.payload(), type));
        }
    }

    @ApplicationModuleListener
    void on(ClubArchived archived) {
        outbox.write(OutboxWriter.Target.RUST, CLUB_ARCHIVED, archived);   // the whole record: history reads it too
    }
}
