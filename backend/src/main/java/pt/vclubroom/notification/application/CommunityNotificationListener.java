package pt.vclubroom.notification.application;

import java.util.Map;
import java.util.Set;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.community.events.CommunityContentRemoved;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.shared.web.AppLinks;

/** Community (E32-S03): an author hears that a moderator removed their post or message; never who. */
@Component
class CommunityNotificationListener {

    private final NotificationDispatcher dispatcher;

    CommunityNotificationListener(NotificationDispatcher dispatcher) {
        this.dispatcher = dispatcher;
    }

    @ApplicationModuleListener
    void on(CommunityContentRemoved e) {
        String what = "POST".equals(e.kind()) ? "post" : "message";
        dispatcher.dispatch(new NotificationDraft(NotificationType.COMMUNITY_CONTENT_REMOVED,
            "A moderator removed your " + what + " in " + e.topicName(),
            (e.excerpt() == null ? "It broke the community's rules." : "“" + e.excerpt() + "”") + " " + Recourse.LINE,
            AppLinks.community(),
            Map.of("kind", e.kind(), "contentId", e.contentId()),
            "COMMUNITY_CONTENT_REMOVED:" + e.kind() + ":" + e.contentId()), Set.of(e.authorId()));
    }
}
