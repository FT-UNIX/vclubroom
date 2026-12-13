package pt.vclubroom.notification.application;

import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.shared.web.AppLinks;
import pt.vclubroom.support.events.TicketReplied;
import pt.vclubroom.support.events.TicketStatusChanged;
import pt.vclubroom.support.events.TicketSubmitted;

/** Support tickets (E17-S03): only ever told to their reporter, as support emails (EmailDispatchJob). */
@Component
class SupportNotificationListener {

    private static final int EXCERPT = 500;

    /** Anything an email client would make a link of: a scheme, a www. address, or a bare domain with a path. */
    static final java.util.regex.Pattern LINK = java.util.regex.Pattern.compile(
        "(?i)\\b(?:[a-z][a-z0-9+.-]*://|www\\.|[a-z0-9-]+(?:\\.[a-z0-9-]+)+/)\\S");

    /** HS-4: people call it a request. Our own link to it is fine in email; only links from the reply stay out. */
    static final String WITH_LINK = "The team's answer includes a link. Read it on your request page: ";

    private final NotificationDispatcher dispatcher;
    private final String publicUrl;

    SupportNotificationListener(NotificationDispatcher dispatcher,
                                @org.springframework.beans.factory.annotation.Value("${app.public-url}") String publicUrl) {
        this.dispatcher = dispatcher;
        this.publicUrl = publicUrl.replaceAll("/+$", "");
    }

    @ApplicationModuleListener
    void on(TicketSubmitted e) {
        if (e.reporterId() == null) {
            return;                                                     // E37-S06: no account; the team answers by email
        }
        dispatcher.dispatch(new NotificationDraft(NotificationType.SUPPORT_TICKET_RECEIVED,
            e.ref() + " received: " + e.title(),
            "Thanks for writing to us. The team answers on the ticket's page, and you'll hear about it here.",
            link(e.number()), Map.of("ticket", e.ref()), "SUPPORT_TICKET_RECEIVED:" + e.ticketId())
            .quietly("We got your request " + e.ref()), Set.of(e.reporterId()));          // HR-8: every push says this
    }

    @ApplicationModuleListener
    void on(TicketReplied e) {
        if (e.reporterId() == null) {
            return;
        }
        // #1228: a reply with a link (a data copy's download, say) is never copied into the notice or its email; the
        // link stays on the ticket's page.
        String body = LINK.matcher(e.body()).find() ? WITH_LINK + publicUrl + link(e.number())
            : e.body().length() <= EXCERPT ? e.body() : e.body().substring(0, EXCERPT) + "…";
        dispatcher.dispatch(new NotificationDraft(NotificationType.SUPPORT_TICKET_REPLIED,
            e.ref() + ": the team answered “" + e.title() + "”", body,
            link(e.number()), Map.of("ticket", e.ref()), "SUPPORT_TICKET_REPLIED:" + e.messageId())
            .quietly("The Clubroom team answered your request " + e.ref()), Set.of(e.reporterId()));   // HR-8
    }

    @ApplicationModuleListener
    void on(TicketStatusChanged e) {
        if (e.reporterId() == null) {
            return;
        }
        boolean waiting = "WAITING_ON_REPORTER".equals(e.status());
        dispatcher.dispatch(new NotificationDraft(e.closed() ? NotificationType.SUPPORT_TICKET_CLOSED : NotificationType.SUPPORT_TICKET_UPDATED,
                e.closed() ? e.ref() + " is closed: " + e.statusLabel() : e.ref() + " is now " + e.statusLabel().toLowerCase(Locale.ROOT),
                waiting ? "The team needs your answer to go on with “" + e.title() + "”." : "“" + e.title() + "”",
                link(e.number()), Map.of("ticket", e.ref()), "SUPPORT_TICKET_STATUS:" + e.ticketId() + ":" + e.status() + ":" + e.occurredAt()),
            Set.of(e.reporterId()));
    }

    private static String link(long number) {
        return AppLinks.supportTicket(number);
    }
}
