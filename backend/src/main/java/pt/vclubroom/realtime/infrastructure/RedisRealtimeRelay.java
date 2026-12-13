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

    RedisRealtimeRelay(SimpMessagingTemplate messagingTemplate, ObjectMapper objectMapper,
                       org.springframework.beans.factory.ObjectProvider<SimpUserRegistry> sockets) {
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

    /** #1334: this instance's users with the topic open, once each, minus the excepted, on their own destination. */
    private void toLocalSubscribers(String topic, JsonNode except, String destination, JsonNode envelope) {
        SimpUserRegistry registry = sockets.getIfAvailable();
        if (registry == null) {
            return;                                                             // no sockets on this instance
        }
        java.util.Set<String> skip = new java.util.HashSet<>();
        except.forEach(id -> skip.add(id.asText()));
        registry.findSubscriptions(s -> topic.equals(s.getDestination())).stream()
            .map(SimpSubscription::getSession).map(session -> session.getUser().getName())
            .distinct().filter(user -> !skip.contains(user))
            .forEach(user -> messagingTemplate.convertAndSendToUser(user, destination, envelope));
    }
}
