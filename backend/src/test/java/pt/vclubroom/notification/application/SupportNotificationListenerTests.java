package pt.vclubroom.notification.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import pt.vclubroom.support.events.TicketReplied;

/** #1228: a team reply with a link is never copied into the notice or its email. */
class SupportNotificationListenerTests {

    private String noticeFor(String reply) {
        NotificationDispatcher dispatcher = mock(NotificationDispatcher.class);
        new SupportNotificationListener(dispatcher, "https://club.example/").on(new TicketReplied(UUID.randomUUID(), 7, "T-7", UUID.randomUUID(),
            "My data", UUID.randomUUID(), reply, Instant.now()));
        ArgumentCaptor<NotificationDraft> draft = ArgumentCaptor.forClass(NotificationDraft.class);
        verify(dispatcher).dispatch(draft.capture(), anyCollection());
        return draft.getValue().body();
    }

    @Test
    void aReplyWithALinkStaysOnTheTicketsPage() {
        for (String reply : new String[] {"Your copy: https://files.example/abc", "See www.example.org", "Here: example.com/x",
                                          "ftp://x.y/z"}) {
            assertThat(noticeFor(reply)).as(reply)
                .isEqualTo("The team's answer includes a link. Read it on your request page: https://club.example" + pt.vclubroom.shared.web.AppLinks.supportTicket(7));
        }
    }

    @Test
    void aReplyWithoutALinkIsCopied() {
        assertThat(noticeFor("We fixed it. Version 1.5 is out.")).isEqualTo("We fixed it. Version 1.5 is out.");
        assertThat(noticeFor("x".repeat(600))).hasSize(501).endsWith("…");
    }
}
