package pt.vclubroom.realtime.infrastructure;

import org.springframework.stereotype.Component;
import pt.vclubroom.realtime.spi.SubscriptionAuthorizer;
import pt.vclubroom.shared.security.Actor;

/** /topic/probe, where the outbox's smoke test pushes (E61-S03): administrators only. */
@Component
class ProbeTopicAuthorizer implements SubscriptionAuthorizer {

    @Override
    public boolean supports(String destination) {
        return BridgeProbe.TOPIC.equals(destination);
    }

    @Override
    public boolean canSubscribe(Actor actor, String destination) {
        return actor.admin();
    }
}
