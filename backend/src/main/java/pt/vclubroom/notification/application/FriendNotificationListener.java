package pt.vclubroom.notification.application;

import java.util.Map;
import java.util.Set;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.shared.web.AppLinks;
import pt.vclubroom.social.events.FriendRequestAccepted;
import pt.vclubroom.social.events.FriendRequestSent;

/**
 * Friends (E26-S02): a recipient hears of a request, a sender of its acceptance. Declines, cancels, unfriending and
 * blocks are never told.
 */
@Component
class FriendNotificationListener {

    private final NotificationDispatcher dispatcher;
    private final UserDirectory users;

    FriendNotificationListener(NotificationDispatcher dispatcher, UserDirectory users) {
        this.dispatcher = dispatcher;
        this.users = users;
    }

    @ApplicationModuleListener
    void on(FriendRequestSent e) {
        users.findById(e.senderId()).ifPresent(sender -> dispatcher.dispatch(new NotificationDraft(
            NotificationType.FRIEND_REQUEST_RECEIVED,
            name(sender) + " sent you a friend request",
            "Accept or decline it in Settings › Friends.",
            AppLinks.friendsSettings(),
            Map.of("requestId", e.requestId().toString(), "userId", sender.id().toString()),
            "FRIEND_REQUEST_RECEIVED:" + e.requestId()), Set.of(e.recipientId()), e.senderId()));
    }

    @ApplicationModuleListener
    void on(FriendRequestAccepted e) {
        users.findById(e.acceptedBy()).ifPresent(friend -> dispatcher.dispatch(new NotificationDraft(
            NotificationType.FRIEND_REQUEST_ACCEPTED,
            name(friend) + " accepted your friend request",
            "You're friends now.",
            AppLinks.profile(friend.login()),
            Map.of("userId", friend.id().toString()),
            "FRIEND_REQUEST_ACCEPTED:" + e.requestId()), Set.of(e.senderId()), e.acceptedBy()));
    }

    private static String name(UserSummary person) {
        return person.displayName() != null && !person.displayName().isBlank() ? person.displayName() : person.login();
    }
}
