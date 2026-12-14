package pt.vclubroom.notification.application;

import java.util.Map;
import pt.vclubroom.shared.web.AppLinks;
import java.util.Set;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.conversation.events.GroupInvited;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.notification.domain.NotificationType;

/** #1203 (PF-2): "Ana wants to add you back to Study 02", answered with Join or No thanks (NT-T8: no full stop). */
@Component
class GroupInviteNotificationListener {

    private final NotificationDispatcher dispatcher;
    private final UserDirectory users;

    GroupInviteNotificationListener(NotificationDispatcher dispatcher, UserDirectory users) {
        this.dispatcher = dispatcher;
        this.users = users;
    }

    @ApplicationModuleListener
    void on(GroupInvited e) {
        String who = users.findById(e.invitedBy())
            .map(u -> u.displayName() != null && !u.displayName().isBlank() ? u.displayName() : u.login()).orElse("Someone");
        String group = e.groupTitle() != null ? e.groupTitle() : "a group conversation";
        dispatcher.dispatch(new NotificationDraft(NotificationType.GROUP_INVITED, who + " wants to add you back to " + group,
            null, AppLinks.groupInvite(e.inviteId()), Map.of("inviteId", e.inviteId().toString(), "conversationId", e.conversationId().toString()),
            "GROUP_INVITED:" + e.inviteId()), Set.of(e.userId()), e.invitedBy());
    }

    /** #1203: "You were removed from Study 02", never naming who removed them. */
    @ApplicationModuleListener
    void on(pt.vclubroom.conversation.events.GroupRemoved e) {
        String group = e.groupTitle() != null ? e.groupTitle() : "a group conversation";
        dispatcher.dispatch(new NotificationDraft(NotificationType.GROUP_REMOVED, "You were removed from " + group,
            null, AppLinks.conversation(e.conversationId()), Map.of("conversationId", e.conversationId().toString()),   // #1070: read-only
            "GROUP_REMOVED:" + e.conversationId() + ":" + e.userId() + ":" + System.currentTimeMillis()), Set.of(e.userId()));
    }
}
