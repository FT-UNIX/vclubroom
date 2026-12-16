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
            e.text() != null || e.reason() != null || e.note() != null
                ? body(e.reason(), e.note(), e.text(), e.pictures())
                : (e.excerpt() == null ? "It broke the community's rules." : "“" + e.excerpt() + "”") + " " + Recourse.LINE,
            AppLinks.community(),
            Map.of("kind", e.kind(), "contentId", e.contentId()),
            removedKey(e.kind(), e.contentId(), e.occurredAt())), Set.of(e.authorId()));
    }

    /**
     * #1080 (MO-14): back. On the remover's Undo, the removal notice is taken back while unread and nothing new is said;
     * otherwise the author hears it's back, never by whom and never quoting it.
     */
    @ApplicationModuleListener
    void on(pt.vclubroom.community.events.CommunityContentRestored e) {
        if (e.undo() && dispatcher.unsaid(removedKey(e.kind(), e.contentId(), e.removedAt())) > 0) {
            return;
        }
        String what = "POST".equals(e.kind()) ? "post" : "message";
        dispatcher.dispatch(new NotificationDraft(NotificationType.COMMUNITY_CONTENT_RESTORED,
            "Your Community " + what + " in " + e.topicName() + " is back", "A moderator restored it.",
            AppLinks.communityRoomMessage(e.topicSlug(), e.contentId()),
            Map.of("kind", e.kind(), "contentId", e.contentId()),
            "COMMUNITY_CONTENT_RESTORED:" + e.kind() + ":" + e.contentId() + ":" + e.occurredAt().getEpochSecond()),
            Set.of(e.authorId()));
    }

    /** The removal notice's dedup key: one per removal (its time), as Rust's; an Undo takes back only its own. */
    static String removedKey(String kind, String contentId, java.time.Instant removedAt) {
        return "COMMUNITY_CONTENT_REMOVED:" + kind + ":" + contentId + ":" + removedAt.getEpochSecond();
    }

    /** MO-3a, line by line (Rust's notify::removal::body): the reason, their note, what was posted, the recourse. */
    static String body(String reason, String note, String text, int pictures) {
        var lines = new java.util.ArrayList<String>();
        if (reason != null) {
            lines.add("Reason: " + reason + (reason.endsWith(".") || reason.endsWith("!") || reason.endsWith("?") ? "" : "."));
        }
        if (note != null) {
            lines.add("Their note: “" + note + "”");
        }
        String copy = text == null ? "" : text.strip();
        if (copy.codePointCount(0, copy.length()) > 300) {
            copy = copy.substring(0, copy.offsetByCodePoints(0, 300)) + "…";
        }
        if (pictures > 0) {
            String p = pictures == 1 ? "1 picture" : pictures + " pictures";
            copy = copy.isEmpty() ? p : copy + " (" + p + ")";
        }
        if (!copy.isEmpty()) {
            lines.add("What you posted: " + copy);
        }
        if (reason == null && note == null) {
            lines.add("It broke a rule, or didn't fit where it was posted.");
        }
        lines.add(Recourse.LINE);
        return String.join("\n", lines);
    }
}
