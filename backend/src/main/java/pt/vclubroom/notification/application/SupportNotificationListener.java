package pt.vclubroom.notification.application;

import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.shared.web.AppLinks;
import pt.vclubroom.support.events.TicketReplied;
import pt.vclubroom.support.events.TicketStatusChanged;
import pt.vclubroom.support.events.TicketSubmitted;

/**
 * Support tickets (E17-S03): only ever told to their reporter. HR-8's words (#598 F2), the same as the Rust support
 * crate's (support::notices) while both backends sync: a request, never a ticket; titles with the reference only;
 * the request's own title in the body or the push body (data.requestTitle), never in a title.
 */
@Component
class SupportNotificationListener {

    /** HR-8: what a notice quotes of the team's words, on one line, "…" when cut. */
    static final int EXCERPT = 80;

    /** Anything an email client would make a link of: a scheme, a www. address, or a bare domain with a path. */
    static final Pattern LINK = Pattern.compile("(?i)\\b(?:[a-z][a-z0-9+.-]*://|www\\.|[a-z0-9-]+(?:\\.[a-z0-9-]+)+/)\\S");

    /** HS-10 (#1228): a reply with a link is never copied into the notice or its email; it stays on the request page. */
    static final String WITH_LINK = "The team's answer includes a link. Read it on your request page.";

    static final String DUPLICATE = "Same as an earlier request. We'll tell you when it's fixed.";
    static final String CLOSED = "The team closed it. If you still need help, send a new request from Help & feedback.";

    private static final Pattern SPACES = Pattern.compile("(?U)\\s+");

    private final NotificationDispatcher dispatcher;

    SupportNotificationListener(NotificationDispatcher dispatcher) {
        this.dispatcher = dispatcher;
    }

    @ApplicationModuleListener
    void on(TicketSubmitted e) {
        if (e.reporterId() == null) {
            return;                                                     // E37-S06: no account; the team answers by email
        }
        dispatcher.dispatch(new NotificationDraft(NotificationType.SUPPORT_TICKET_RECEIVED,
            "We got your request " + e.ref(),
            "We got your request \"" + e.title() + "\". We'll tell you here and in Clubroom when the team answers.",
            link(e.number()), data(e.ref(), e.title()), "SUPPORT_TICKET_RECEIVED:" + e.ticketId()), Set.of(e.reporterId()));
    }

    @ApplicationModuleListener
    void on(TicketReplied e) {
        if (e.reporterId() == null) {
            return;
        }
        dispatcher.dispatch(new NotificationDraft(NotificationType.SUPPORT_TICKET_REPLIED,
            "The Clubroom team answered your request " + e.ref(), excerpt(e.body()),
            link(e.number()), data(e.ref(), e.title()), "SUPPORT_TICKET_REPLIED:" + e.messageId()), Set.of(e.reporterId()));
    }

    /** HR-8: waiting for you, and closed; any other change (in progress, say) tells nobody. */
    @ApplicationModuleListener
    void on(TicketStatusChanged e) {
        if (e.reporterId() == null) {
            return;
        }
        NotificationType type;
        String title;
        String body;
        switch (e.status()) {
            case "WAITING_ON_REPORTER" -> {
                type = NotificationType.SUPPORT_TICKET_UPDATED;
                title = "We need your answer on request " + e.ref();
                body = e.question() == null ? e.title() : excerpt(e.question());
            }
            case "DUPLICATE" -> {
                type = NotificationType.SUPPORT_TICKET_CLOSED;
                title = "Request " + e.ref() + " is closed";
                body = DUPLICATE;
            }
            case "RESOLVED", "DECLINED" -> {
                type = NotificationType.SUPPORT_TICKET_CLOSED;
                title = "Request " + e.ref() + " is closed";
                body = CLOSED;
            }
            default -> {
                return;
            }
        }
        dispatcher.dispatch(new NotificationDraft(type, title, body, link(e.number()), data(e.ref(), e.title()),
                "SUPPORT_TICKET_STATUS:" + e.ticketId() + ":" + e.status() + ":" + e.occurredAt()),
            Set.of(e.reporterId()));
    }

    /** HR-8: the line HS-10 gives a text with a link, else its first 80 characters on one line, "…" when cut. */
    static String excerpt(String text) {
        if (LINK.matcher(text).find()) {
            return WITH_LINK;
        }
        String line = SPACES.matcher(text.strip()).replaceAll(" ");
        if (line.codePointCount(0, line.length()) <= EXCERPT) {
            return line;
        }
        return line.substring(0, line.offsetByCodePoints(0, EXCERPT - 1)).stripTrailing() + "…";
    }

    private static Map<String, Object> data(String ref, String title) {
        return Map.of("ticket", ref, "requestTitle", title);
    }

    private static String link(long number) {
        return AppLinks.supportTicket(number);
    }
}
