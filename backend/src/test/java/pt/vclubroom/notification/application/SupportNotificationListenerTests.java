package pt.vclubroom.notification.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.support.events.TicketReplied;
import pt.vclubroom.support.events.TicketStatusChanged;
import pt.vclubroom.support.events.TicketSubmitted;

/** HR-8's words (#598 F2), the same as the Rust support crate's; #1228: a team reply with a link is never copied. */
class SupportNotificationListenerTests {

    private final NotificationDispatcher dispatcher = mock(NotificationDispatcher.class);
    private final SupportNotificationListener listener = new SupportNotificationListener(dispatcher);
    private final UUID ada = UUID.randomUUID();

    private NotificationDraft told() {
        ArgumentCaptor<NotificationDraft> draft = ArgumentCaptor.forClass(NotificationDraft.class);
        verify(dispatcher).dispatch(draft.capture(), anyCollection());
        return draft.getValue();
    }

    private NotificationDraft replied(String reply) {
        listener.on(new TicketReplied(UUID.randomUUID(), 7, "T-7", ada, "My data", UUID.randomUUID(), reply, Instant.now()));
        return told();
    }

    private TicketStatusChanged changed(String status, String question) {
        return new TicketStatusChanged(UUID.randomUUID(), 7, "T-7", ada, "The map is blank", status, "-", false,
            Instant.now(), question);
    }

    @Test
    void aReplyWithALinkStaysOnTheRequestPage() {
        for (String reply : new String[] {"Your copy: https://files.example/abc", "See www.example.org", "Here: example.com/x",
                                          "ftp://x.y/z"}) {
            assertThat(SupportNotificationListener.excerpt(reply)).as(reply)
                .isEqualTo("The team's answer includes a link. Read it on your request page.");
        }
    }

    @Test
    void anAnswerIsQuotedOnOneLineUpToEightyCharacters() {
        NotificationDraft d = replied("We fixed it.\n\nVersion 1.5   is out.");
        assertThat(d.type()).isEqualTo(NotificationType.SUPPORT_TICKET_REPLIED);
        assertThat(d.title()).isEqualTo("The Clubroom team answered your request T-7");
        assertThat(d.body()).isEqualTo("We fixed it. Version 1.5 is out.");
        assertThat(d.data()).isEqualTo(Map.of("ticket", "T-7", "requestTitle", "My data"));
        assertThat(SupportNotificationListener.excerpt("x".repeat(80))).isEqualTo("x".repeat(80));
        assertThat(SupportNotificationListener.excerpt("x".repeat(81))).isEqualTo("x".repeat(79) + "…");
        assertThat(SupportNotificationListener.excerpt("a".repeat(78) + " bcd")).isEqualTo("a".repeat(78) + "…");
    }

    @Test
    void aRequestIsReceived() {
        listener.on(new TicketSubmitted(UUID.randomUUID(), 214, "T-214", ada, "The map is blank", Instant.now()));
        NotificationDraft d = told();
        assertThat(d.title()).isEqualTo("We got your request T-214");
        assertThat(d.body()).isEqualTo("We got your request \"The map is blank\". We'll tell you here and in Clubroom when the team answers.");
    }

    @Test
    void waitingAsksWithTheTeamsQuestionOrTheRequestTitle() {
        listener.on(changed("WAITING_ON_REPORTER", "Which browser?\nAnd which page?"));
        NotificationDraft d = told();
        assertThat(d.type()).isEqualTo(NotificationType.SUPPORT_TICKET_UPDATED);
        assertThat(d.title()).isEqualTo("We need your answer on request T-7");
        assertThat(d.body()).isEqualTo("Which browser? And which page?");
        NotificationDispatcher other = mock(NotificationDispatcher.class);
        new SupportNotificationListener(other).on(changed("WAITING_ON_REPORTER", null));
        ArgumentCaptor<NotificationDraft> draft = ArgumentCaptor.forClass(NotificationDraft.class);
        verify(other).dispatch(draft.capture(), anyCollection());
        assertThat(draft.getValue().body()).isEqualTo("The map is blank");
    }

    @Test
    void closedSaysWhy() {
        listener.on(changed("DUPLICATE", null));
        NotificationDraft d = told();
        assertThat(d.type()).isEqualTo(NotificationType.SUPPORT_TICKET_CLOSED);
        assertThat(d.title()).isEqualTo("Request T-7 is closed");
        assertThat(d.body()).isEqualTo("Same as an earlier request. We'll tell you when it's fixed.");
        for (String status : new String[] {"RESOLVED", "DECLINED"}) {
            NotificationDispatcher other = mock(NotificationDispatcher.class);
            new SupportNotificationListener(other).on(changed(status, null));
            ArgumentCaptor<NotificationDraft> draft = ArgumentCaptor.forClass(NotificationDraft.class);
            verify(other).dispatch(draft.capture(), anyCollection());
            assertThat(draft.getValue().body()).as(status)
                .isEqualTo("The team closed it. If you still need help, send a new request from Help & feedback.");
        }
    }

    @Test
    void anyOtherChangeTellsNobody() {
        listener.on(changed("IN_PROGRESS", null));
        listener.on(changed("OPEN", null));
        verify(dispatcher, never()).dispatch(org.mockito.ArgumentMatchers.any(), anyCollection());
    }
}
