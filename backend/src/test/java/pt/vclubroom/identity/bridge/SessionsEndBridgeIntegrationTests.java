package pt.vclubroom.identity.bridge;

import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;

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

    @Test
    void theBreakGlassResetEndsEverySession() {
        UUID person = UUID.randomUUID();
        tx.executeWithoutResult(s -> events.publishEvent(new BridgeEvent(UUID.randomUUID(), SessionsEndBridge.SESSIONS_END,
            "{\"userId\":\"" + person + "\"}")));
        verify(sessions, timeout(10_000)).revokeAll(person);
    }
}
