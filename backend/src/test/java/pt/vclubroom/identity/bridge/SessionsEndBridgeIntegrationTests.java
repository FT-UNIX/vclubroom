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

    /** A session for this person, signed in at `at` (null: a sign-in still waiting on its second step). */
    @SuppressWarnings("unchecked")
    private org.springframework.session.Session session(UUID person, Instant at) {
        org.springframework.session.Session session = repository.createSession();
        session.setAttribute(org.springframework.session.FindByIndexNameSessionRepository.PRINCIPAL_NAME_INDEX_NAME,
            person.toString());
        if (at != null) {
            session.setAttribute(SessionRevocationService.AUTH_TIME, at);
        }
        repository.save(session);
        return session;
    }

    private void deliver(String payload) {
        tx.executeWithoutResult(s -> events.publishEvent(new BridgeEvent(UUID.randomUUID(), SessionsEndBridge.SESSIONS_END,
            payload)));
    }

    /**
     * The code review: a late delivery ends what was signed in before the reset (or still signing in), never a sign-in
     * after it, even one that finished in a session created before (signing in rotates its id, keeps its creation).
     */
    @Test
    @SuppressWarnings("unchecked")
    void theBreakGlassResetEndsOnlyTheSignInsBeforeIt() {
        UUID person = UUID.randomUUID();
        Instant reset = Instant.now();
        String old = session(person, reset.minusSeconds(60)).getId();
        String stuck = session(person, null).getId();                                  // on the code step since before
        org.springframework.session.Session again = session(person, null);              // stuck too, then signs in again
        again.changeSessionId();
        again.setAttribute(SessionRevocationService.AUTH_TIME, reset.plusSeconds(1));
        repository.save(again);
        assertThat(again.getCreationTime()).isBefore(reset.plusSeconds(1));
        deliver("{\"userId\":\"" + person + "\",\"before\":\"" + reset + "\"}");
        verify(sessions, timeout(10_000)).revokeSignedInBefore(person, reset);
        // verify(timeout) returns once it's called, not once it's done: wait for the old ones to go
        await().atMost(java.time.Duration.ofSeconds(10))
            .until(() -> repository.findById(old) == null && repository.findById(stuck) == null);
        assertThat(repository.findById(again.getId())).isNotNull();
    }

    /** The key is SecondFactorSessions' own. */
    @Test
    void theSignInMomentIsReadWhereSignInWritesIt() {
        assertThat(SessionRevocationService.AUTH_TIME)
            .isEqualTo(pt.vclubroom.identity.infrastructure.security.SecondFactorSessions.AUTH_TIME);
    }

    /** The code review: a malformed payload is logged and dropped, never thrown in the listener. */
    @Test
    void aMalformedRequestIsDropped() {
        deliver("{\"userId\":\"not-a-uuid\"}");
        deliver("{\"userId\":\"" + UUID.randomUUID() + "\"}");                       // no moment: nothing ends
        verify(sessions, after(1_000).never()).revokeSignedInBefore(any(), any());
    }
}
