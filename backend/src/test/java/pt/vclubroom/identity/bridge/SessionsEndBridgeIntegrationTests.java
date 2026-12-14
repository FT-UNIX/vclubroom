package pt.vclubroom.identity.bridge;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.after;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.support.TransactionTemplate;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.application.SessionRevocationService;
import pt.vclubroom.shared.outbox.BridgeEvent;

/** #1338: the server's break-glass reset asks through the outbox, and every session of that person ends. */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class SessionsEndBridgeIntegrationTests {

    @Autowired
    ApplicationEventPublisher events;

    @Autowired
    TransactionTemplate tx;

    @MockitoSpyBean
    SessionRevocationService sessions;

    @Autowired
    @SuppressWarnings("rawtypes")
    org.springframework.session.FindByIndexNameSessionRepository repository;

    @SuppressWarnings("unchecked")
    private String signIn(UUID person) {
        org.springframework.session.Session session = repository.createSession();
        session.setAttribute(org.springframework.session.FindByIndexNameSessionRepository.PRINCIPAL_NAME_INDEX_NAME,
            person.toString());
        repository.save(session);
        return session.getId();
    }

    private void deliver(String payload) {
        tx.executeWithoutResult(s -> events.publishEvent(new BridgeEvent(UUID.randomUUID(), SessionsEndBridge.SESSIONS_END,
            payload)));
    }

    /** The code review: a sign-in after the reset survives the late delivery; the ones before it end. */
    @Test
    void theBreakGlassResetEndsOnlyTheSessionsStartedBeforeIt() throws InterruptedException {
        UUID person = UUID.randomUUID();
        String old = signIn(person);
        Thread.sleep(20);
        Instant reset = Instant.now();
        Thread.sleep(20);
        String fresh = signIn(person);
        deliver("{\"userId\":\"" + person + "\",\"before\":\"" + reset + "\"}");
        verify(sessions, timeout(10_000)).revokeStartedBefore(person, reset);
        // verify(timeout) returns once it's called, not once it's done: wait for the old session to go
        await().atMost(java.time.Duration.ofSeconds(10)).until(() -> repository.findById(old) == null);
        assertThat(repository.findById(fresh)).isNotNull();
    }

    /** The code review: a malformed payload is logged and dropped, never thrown in the listener. */
    @Test
    void aMalformedRequestIsDropped() {
        deliver("{\"userId\":\"not-a-uuid\"}");
        deliver("{\"userId\":\"" + UUID.randomUUID() + "\"}");                       // no moment: nothing ends
        verify(sessions, after(1_000).never()).revokeStartedBefore(any(), any());
    }
}
