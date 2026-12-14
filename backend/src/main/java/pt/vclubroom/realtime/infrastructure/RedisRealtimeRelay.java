package pt.vclubroom.realtime.infrastructure;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.messaging.simp.user.SimpSubscription;
import org.springframework.messaging.simp.user.SimpUserRegistry;
import org.springframework.stereotype.Component;

/**
 * Runs on every instance: Redis → local STOMP broker. A user destination reaches only the instance(s) holding that
 * user's sessions, because the user registry is local; the others do nothing.
 */
@Component
class RedisRealtimeRelay implements MessageListener {

    private static final Logger log = LoggerFactory.getLogger(RedisRealtimeRelay.class);

    private final SimpMessagingTemplate messagingTemplate;
    private final ObjectMapper objectMapper;
    private final org.springframework.beans.factory.ObjectProvider<SimpUserRegistry> sockets;

    private final LiveAccessInterceptor liveAccess;

    RedisRealtimeRelay(SimpMessagingTemplate messagingTemplate, ObjectMapper objectMapper,
                       org.springframework.beans.factory.ObjectProvider<SimpUserRegistry> sockets, LiveAccessInterceptor liveAccess) {
        this.liveAccess = liveAccess;
        this.messagingTemplate = messagingTemplate;
        this.objectMapper = objectMapper;
        this.sockets = sockets;
    }

    @Override
    public void onMessage(Message message, byte[] pattern) {
        try {
            JsonNode wire = objectMapper.readTree(new String(message.getBody(), StandardCharsets.UTF_8));
            String destination = wire.get("destination").asText();
            JsonNode envelope = wire.get("envelope");
            String kind = wire.get("kind").asText();
            if ("USER".equals(kind)) {
                messagingTemplate.convertAndSendToUser(wire.get("userId").asText(), destination, envelope);
            } else if ("SUBSCRIBERS".equals(kind)) {
                toLocalSubscribers(wire.get("topic").asText(), wire.get("except"), destination, envelope);
            } else {
                messagingTemplate.convertAndSend(destination, envelope);
            }
        } catch (RuntimeException e) {
            log.warn("Dropping malformed realtime message", e);                // best effort by design
        }
    }

    private boolean mayRead(java.security.Principal user, String sessionId, String topic) {
        return user instanceof org.springframework.security.core.Authentication auth
            && auth.getPrincipal() instanceof pt.vclubroom.shared.security.AuthenticatedUser who
            && liveAccess.mayRead(sessionId, who, topic);                        // cached per socket and topic
    }

    /**
     * #1334: this instance's users with the topic open, once each, minus the excepted, on their own destination; #1522
     * (NIT): only those who may still read the topic. A /user/ queue skips the live re-check that topics get, so
     * someone removed from the space since subscribing would otherwise keep receiving (who's typing, say).
     */
    private void toLocalSubscribers(String topic, JsonNode except, String destination, JsonNode envelope) {
        SimpUserRegistry registry = sockets.getIfAvailable();
        if (registry == null) {
            return;                                                             // no sockets on this instance
        }
        java.util.Set<String> skip = new java.util.HashSet<>();
        except.forEach(id -> skip.add(id.asText()));
        java.util.Map<String, org.springframework.messaging.simp.user.SimpSession> users = new java.util.LinkedHashMap<>();
        registry.findSubscriptions(s -> topic.equals(s.getDestination())).stream()
            .map(SimpSubscription::getSession)
            .filter(session -> session.getUser().getPrincipal() != null)
            .forEach(session -> users.putIfAbsent(session.getUser().getName(), session));
        users.forEach((name, session) -> {
            if (!skip.contains(name) && mayRead(session.getUser().getPrincipal(), session.getId(), topic)) {
                messagingTemplate.convertAndSendToUser(name, destination, envelope);
            }
        });
    }
}
