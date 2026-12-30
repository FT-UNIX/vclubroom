package pt.vclubroom.notification.application;

import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.forum.events.CommentAdded;
import pt.vclubroom.forum.events.PostPublished;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.shared.web.AppLinks;
import pt.vclubroom.space.api.SpaceAudience;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.space.api.SpaceAccessPolicy;

/** New posts reach the club members who can read the space; comments reach the post's author, replies the parent's. */
@Component
class ForumNotificationListener {

    private final SpaceAudience audience;
    private final SpaceAccessPolicy spaceAccess;
    private final NotificationDispatcher dispatcher;
    private final pt.vclubroom.identity.api.UserDirectory users;
    private final pt.vclubroom.club.api.ClubCatalog clubs;

    ForumNotificationListener(SpaceAudience audience, SpaceAccessPolicy spaceAccess, NotificationDispatcher dispatcher,
                              pt.vclubroom.identity.api.UserDirectory users, pt.vclubroom.club.api.ClubCatalog clubs) {
        this.audience = audience;
        this.spaceAccess = spaceAccess;
        this.dispatcher = dispatcher;
        this.users = users;
        this.clubs = clubs;
    }

    /** NT-1: who did it, by display name. */
    private String who(java.util.UUID userId) {
        return users.findById(userId).map(pt.vclubroom.identity.api.UserSummary::displayName).orElse("Someone");
    }

    /** " in Robot Lab", or nothing when the club is gone. */
    private String in(java.util.UUID clubId) {
        return clubs.findById(clubId).map(c -> " in " + c.name()).orElse("");
    }

    /** “Soldering basics” (a post's title, or nothing for an untitled one). */
    private static String quoted(String title) {
        return title == null || title.isBlank() ? "" : " “" + title.strip() + "”";
    }

    @ApplicationModuleListener
    void on(PostPublished e) {
        Set<UUID> recipients = new HashSet<>(audience.clubMembersWithReadAccess(e.spaceId()));
        recipients.remove(e.authorId());
        // NT-1 (NT-T3): "Marta posted “Kit list” in Robot Lab › Posts"
        String channel = spaceAccess.channelName(e.channelId()).map(n -> " › " + n).orElse("");
        String place = in(e.clubId());
        String title = who(e.authorId()) + " posted" + quoted(e.title()) + (place.isEmpty() ? "" : place + channel);
        dispatcher.dispatch(new NotificationDraft(NotificationType.NEW_POST, title,
            e.excerpt(), AppLinks.post(e.postId()), Map.of("clubId", e.clubId(), "postId", e.postId()),
            "NEW_POST:" + e.postId()), recipients, e.authorId());
    }

    @ApplicationModuleListener
    void on(CommentAdded e) {
        if (e.postAuthorId() != null && !e.postAuthorId().equals(e.authorId()) && canRead(e.spaceId(), e.postAuthorId())) {
            // NT-1 (NT-T1): "Tiago commented on “Soldering basics” in Robot Lab" (on your post, when it has no title)
            String post = e.postTitle() == null || e.postTitle().isBlank() ? " your post" : quoted(e.postTitle());
            dispatcher.dispatch(new NotificationDraft(NotificationType.NEW_COMMENT, who(e.authorId()) + " commented on" + post
                + in(e.clubId()), e.excerpt(),
                AppLinks.comment(e.postId(), e.commentId()), Map.of("postId", e.postId(), "commentId", e.commentId()),   // #981 (NM-1)
                "NEW_COMMENT:" + e.commentId()), Set.of(e.postAuthorId()), e.authorId());
        }
        if (e.parentAuthorId() != null && !e.parentAuthorId().equals(e.authorId()) && canRead(e.spaceId(), e.parentAuthorId())) {
            // NT-1 (NT-T2): "Tiago replied to your comment in Robot Lab"
            dispatcher.dispatch(new NotificationDraft(NotificationType.NEW_REPLY, who(e.authorId()) + " replied to your comment"
                + in(e.clubId()), e.excerpt(),
                AppLinks.comment(e.postId(), e.commentId()), Map.of("postId", e.postId(), "commentId", e.commentId()),
                "NEW_REPLY:" + e.commentId()), Set.of(e.parentAuthorId()), e.authorId());
        }
    }

    /**
     * Someone who left the club or lost access to the space hears no more about its threads. A space that's gone reads as
     * not readable: filterReadableSpaces doesn't throw, so the listener's transaction isn't marked rollback-only (#377).
     */
    private boolean canRead(UUID spaceId, UUID userId) {
        return spaceAccess.filterReadableSpaces(new Actor(userId, false), Set.of(spaceId)).contains(spaceId);
    }
}
