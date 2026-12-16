package pt.vclubroom.notification.application;

import java.util.Map;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.goals.events.GoalItemDueSoon;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.shared.web.AppLinks;

/** Goals (E36-S02): a kind, private reminder the evening before an item is due, to joiners who haven't finished it. */
@Component
class GoalNotificationListener {

    private final NotificationDispatcher dispatcher;

    GoalNotificationListener(NotificationDispatcher dispatcher) {
        this.dispatcher = dispatcher;
    }

    @ApplicationModuleListener
    void on(GoalItemDueSoon e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.GOAL_DUE_SOON,
            e.goalTitle() + " in " + e.clubName() + ": check in today",   // NT-1 (NT-T6), as Rust's
            e.itemTitle(),
            AppLinks.clubGoal(e.clubSlug(), e.goalId()),
            Map.of("goalId", e.goalId().toString(), "itemId", e.itemId().toString()),
            "GOAL_DUE_SOON:" + e.itemId()), e.recipients());
    }
}
