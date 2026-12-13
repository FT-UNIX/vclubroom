package pt.vclubroom.realtime.api;

import java.util.UUID;

/**
 * Best-effort push to browsers. Called inside a transaction, the push waits for the commit (and is dropped on
 * rollback). Payloads are broadcast to every subscriber, so they must not depend on who is looking.
 */
public interface RealtimePublisher {

    void toTopic(String destination, String type, Object payload);

    /** destination is relative to the user prefix, e.g. "/queue/notifications". */
    void toUser(UUID userId, String destination, String type, Object payload);

    /**
     * #1334: to each user who has topic open right now (on any instance), on their own user destination, except
     * those listed. For pushes some readers must not get (blocks), and for chatter only open screens need (typing).
     * The topic's subscription check already decided who may be on it.
     */
    void toSubscribersOf(String topic, java.util.Set<UUID> except, String destination, String type, Object payload);
}
