package pt.vclubroom.goals.bridge;

import java.util.Map;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.goals.events.GoalFinished;
import pt.vclubroom.goals.events.GoalItemDueSoon;
import pt.vclubroom.goals.events.GoalMilestoneReached;
import pt.vclubroom.membership.events.MemberLeft;
import pt.vclubroom.shared.outbox.BridgeEvent;
import pt.vclubroom.shared.outbox.OutboxWriter;
import tools.jackson.databind.ObjectMapper;

/**
 * Goals moved to the Rust backend (E61-S06, backend-rs/crates/areas/goals). Its events still have listeners here: chat's
 * announcement of a finished goal, forum's marker in the goal's thread, notification's reminder. Rust raises them in
 * the outbox (goals.*), and this turns each row back into the Spring event those listeners take: the payload is the
 * record's JSON. The other way, someone leaving a club ends their part in its goals, and their answers to its
 * upcoming events (calendar, E61-S07), in Rust: one row that every Rust area reads.
 *
 * <p>Stays, with goals/events, when the rest of Java's goals module is deleted, until those listeners move too.
 */
@Component
class GoalsBridge {

    static final String MILESTONE_REACHED = "goals.milestone_reached";
    static final String FINISHED = "goals.finished";
    static final String ITEM_DUE_SOON = "goals.item_due_soon";
    static final String MEMBER_LEFT = "membership.member_left";

    private final ApplicationEventPublisher events;
    private final OutboxWriter outbox;
    private final ObjectMapper json;

    GoalsBridge(ApplicationEventPublisher events, OutboxWriter outbox, ObjectMapper json) {
        this.events = events;
        this.outbox = outbox;
        this.json = json;
    }

    @ApplicationModuleListener
    void on(BridgeEvent event) {
        Class<?> type = switch (event.kind()) {
            case MILESTONE_REACHED -> GoalMilestoneReached.class;
            case FINISHED -> GoalFinished.class;
            case ITEM_DUE_SOON -> GoalItemDueSoon.class;
            default -> null;
        };
        if (type != null) {
            events.publishEvent(json.readValue(event.payload(), type));
        }
    }

    @ApplicationModuleListener
    void on(MemberLeft left) {
        outbox.write(OutboxWriter.Target.RUST, MEMBER_LEFT, Map.of("clubId", left.clubId(), "userId", left.userId()));
    }
}
