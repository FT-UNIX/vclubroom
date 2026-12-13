package pt.vclubroom.notification.application;

import java.util.Map;
import pt.vclubroom.notification.domain.NotificationType;

/**
 * What to say. link is a SPA route ("/posts/<id>", "/c/<slug>"). dedupKey makes delivery idempotent per recipient
 * ("NEW_POST:<postId>"): a redelivered event inserts nothing and pushes nothing. quietTitle (#1422): the push title for
 * people who keep message text off the lock screen, when the title quotes someone's words (a post's or event's title):
 * who did what, and where, with names only; null when the title has nothing to hide.
 */
public record NotificationDraft(NotificationType type, String title, String body, String link,
                                Map<String, Object> data, String dedupKey, String quietTitle) {

    public NotificationDraft(NotificationType type, String title, String body, String link, Map<String, Object> data,
                             String dedupKey) {
        this(type, title, body, link, data, dedupKey, null);
    }

    /** The same draft, with its push title for the lock screen. */
    public NotificationDraft quietly(String quietTitle) {
        return new NotificationDraft(type, title, body, link, data, dedupKey, quietTitle);
    }
}
