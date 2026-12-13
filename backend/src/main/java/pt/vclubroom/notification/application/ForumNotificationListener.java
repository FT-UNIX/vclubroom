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
        this.users = users;
        this.clubs = clubs;
        this.audience = audience;
        this.spaceAccess = spaceAccess;
        this.dispatcher = dispatcher;
    }

    @ApplicationModuleListener
    void on(PostPublished e) {
        Set<UUID> recipients = new HashSet<>(audience.clubMembersWithReadAccess(e.spaceId()));
        recipients.remove(e.authorId());
        dispatcher.dispatch(new NotificationDraft(NotificationType.NEW_POST, e.title() != null ? e.title() : "New post",
            e.excerpt(), AppLinks.post(e.postId()), Map.of("clubId", e.clubId(), "postId", e.postId()),
            "NEW_POST:" + e.postId()).quietly(posted(e)), recipients, e.authorId());
    }

    @ApplicationModuleListener
    void on(CommentAdded e) {
        if (e.postAuthorId() != null && !e.postAuthorId().equals(e.authorId()) && canRead(e.spaceId(), e.postAuthorId())) {
            dispatcher.dispatch(new NotificationDraft(NotificationType.NEW_COMMENT, "New comment on your post", e.excerpt(),
                AppLinks.post(e.postId()), Map.of("postId", e.postId()), "NEW_COMMENT:" + e.commentId()), Set.of(e.postAuthorId()), e.authorId());
        }
        if (e.parentAuthorId() != null && !e.parentAuthorId().equals(e.authorId()) && canRead(e.spaceId(), e.parentAuthorId())) {
            dispatcher.dispatch(new NotificationDraft(NotificationType.NEW_REPLY, "New reply to your comment", e.excerpt(),
                AppLinks.post(e.postId()), Map.of("postId", e.postId()), "NEW_REPLY:" + e.commentId()), Set.of(e.parentAuthorId()), e.authorId());
        }
    }

    /** #1422: "Ana Silva posted in Robot Lab › Lounge": names only, for a lock screen without message text. */
    String posted(PostPublished e) {
        String who = users.findById(e.authorId()).map(u -> u.displayName()).orElse("Someone");
        String where = clubs.findById(e.clubId()).map(c -> c.name()).orElse("a club")
            + spaceAccess.channelName(e.channelId()).map(name -> " › " + name).orElse("");
        return who + " posted in " + where;
    }

    /**
     * Someone who left the club or lost access to the space hears no more about its threads. A space that's gone reads as
     * not readable: filterReadableSpaces doesn't throw, so the listener's transaction isn't marked rollback-only (#377).
     */
    private boolean canRead(UUID spaceId, UUID userId) {
        return spaceAccess.filterReadableSpaces(new Actor(userId, false), Set.of(spaceId)).contains(spaceId);
    }
}
