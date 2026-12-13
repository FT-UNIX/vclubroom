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

    private final pt.vclubroom.club.api.ClubCatalog clubs;

    GoalNotificationListener(NotificationDispatcher dispatcher, pt.vclubroom.club.api.ClubCatalog clubs) {
        this.dispatcher = dispatcher;
        this.clubs = clubs;
    }

    /** #1422: "in Robot Lab", by name only. */
    String in(GoalItemDueSoon e) {
        return clubs.findById(e.clubId()).map(c -> "in " + c.name()).orElse("in a club");
    }

    @ApplicationModuleListener
    void on(GoalItemDueSoon e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.GOAL_DUE_SOON,
            e.itemTitle() + " is due tomorrow",
            e.goalTitle() + ": a little tonight gets you there.",
            AppLinks.clubGoal(e.clubSlug(), e.goalId()),
            Map.of("goalId", e.goalId().toString(), "itemId", e.itemId().toString()),
            "GOAL_DUE_SOON:" + e.itemId()).quietly("A goal item " + in(e) + " is due tomorrow"), e.recipients());
    }
}
