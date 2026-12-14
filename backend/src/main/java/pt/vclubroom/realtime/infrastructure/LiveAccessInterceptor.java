package pt.vclubroom.realtime.infrastructure;

import java.security.Principal;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.context.event.EventListener;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;
import org.springframework.messaging.support.ChannelInterceptor;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.messaging.SessionConnectEvent;
import org.springframework.web.socket.messaging.SessionDisconnectEvent;
import pt.vclubroom.shared.security.AuthenticatedUser;

/**
 * Every push to a subscriber passes here (the client outbound channel). Access was checked at SUBSCRIBE, but it can be
 * lost afterwards: removed from the club, a space's rule changed, a role or group taken away. So each topic message is
 * checked again against the subscriber's current access, at most once per recheck interval per subscription, and
 * dropped for that subscriber when they can no longer read it. Each instance checks its own connections against the
 * shared database: nothing has to be told to every instance. /user/ queues are private by construction and pass.
 *
 * <p>#1522: every push, /user/ queues included, also checks (as often) that the socket's HTTP session still exists.
 * Spring Session closes a logged-out session's sockets when Redis tells it the session went, which needs Redis's
 * keyspace notifications; if they're off (a Redis restarted on its own forgets them), the socket is closed here.
 */
@Component
class LiveAccessInterceptor implements ChannelInterceptor {

    private record Verdict(boolean allowed, long checkedAtNanos) { }       // monotonic: wall-clock steps can't keep a stale yes

    private final TopicAccess access;
    private final long recheckNanos;
    private final org.springframework.session.SessionRepository<?> sessions;
    private final org.springframework.context.ApplicationEventPublisher events;
    private final Map<String, String> httpSessions = new ConcurrentHashMap<>();             // session id → its HTTP session
    private final Map<String, Verdict> signedIn = new ConcurrentHashMap<>();               // session id → last session check
    private final Map<String, AuthenticatedUser> users = new ConcurrentHashMap<>();        // session id → who connected
    private final Map<String, Map<String, Verdict>> verdicts = new ConcurrentHashMap<>();  // session id → destination → last check

    LiveAccessInterceptor(TopicAccess access, RealtimeProperties properties, org.springframework.session.SessionRepository<?> sessions,
                          org.springframework.context.ApplicationEventPublisher events) {
        this.access = access;
        this.sessions = sessions;
        this.events = events;
        Duration interval = properties.accessRecheckInterval() == null ? Duration.ofSeconds(10) : properties.accessRecheckInterval();
        this.recheckNanos = interval.toNanos();
    }

    @Override
    public Message<?> preSend(Message<?> message, MessageChannel channel) {
        var headers = message.getHeaders();
        String destination = SimpMessageHeaderAccessor.getDestination(headers);
        if (SimpMessageHeaderAccessor.getMessageType(headers) != SimpMessageType.MESSAGE || destination == null) {
            return message;
        }
        String sessionId = SimpMessageHeaderAccessor.getSessionId(headers);
        long now = System.nanoTime();
        if (sessionId != null && !stillSignedIn(sessionId, now)) {
            return null;
        }
        if (!destination.startsWith("/topic/")) {
            return message;
        }
        AuthenticatedUser user = sessionId == null ? null : users.get(sessionId);
        if (user == null) {
            return null;                                                       // unknown connection: fail closed
        }
        return allowed(sessionId, user, destination, now) ? message : null;
    }

    /**
     * #1522 (the code review): may this socket's person read the topic, from the same cache the topic pushes use (one
     * check per socket and topic each recheck interval), so the relay's /user/ pushes cost no authorizer call each.
     */
    boolean mayRead(String sessionId, AuthenticatedUser user, String topic) {
        return sessionId != null && user != null && allowed(sessionId, user, topic, System.nanoTime());
    }

    private boolean allowed(String sessionId, AuthenticatedUser user, String destination, long now) {
        Map<String, Verdict> mine = verdicts.computeIfAbsent(sessionId, id -> new ConcurrentHashMap<>());
        Verdict verdict = mine.get(destination);
        if (verdict == null || now - verdict.checkedAtNanos() >= recheckNanos) {        // 0: every push is checked
            verdict = new Verdict(access.canRead(user.actor(), destination), now);
            mine.put(destination, verdict);
        }
        return verdict.allowed();
    }

    /**
     * #1522: whether the socket's HTTP session is still there, looked up at most once per recheck interval. When it's
     * gone, the deletion Spring Session missed is announced here: its listener closes every socket of that session.
     */
    private boolean stillSignedIn(String sessionId, long now) {
        String http = httpSessions.get(sessionId);
        if (http == null) {
            return true;                                                      // not tied to a session: the topic check decides
        }
        Verdict last = signedIn.get(sessionId);
        if (last != null && (!last.allowed() || now - last.checkedAtNanos() < recheckNanos)) {
            return last.allowed();                                            // gone stays gone
        }
        boolean there = sessions.findById(http) != null;
        signedIn.put(sessionId, new Verdict(there, now));
        if (!there) {
            events.publishEvent(new org.springframework.session.events.SessionDeletedEvent(this,
                new org.springframework.session.MapSession(http)));   // the event carries a Session; its id is what counts
        }
        return there;
    }

    @EventListener
    void connected(SessionConnectEvent event) {
        String sessionId = SimpMessageHeaderAccessor.getSessionId(event.getMessage().getHeaders());
        Map<String, Object> attributes = SimpMessageHeaderAccessor.getSessionAttributes(event.getMessage().getHeaders());
        String http = attributes == null ? null
            : org.springframework.session.web.socket.server.SessionRepositoryMessageInterceptor.getSessionId(attributes);
        if (sessionId != null && http != null) {
            httpSessions.put(sessionId, http);
        }
        Principal principal = event.getUser();
        if (sessionId != null && principal instanceof Authentication auth && auth.getPrincipal() instanceof AuthenticatedUser user) {
            users.put(sessionId, user);
        }
    }

    @EventListener
    void disconnected(SessionDisconnectEvent event) {
        users.remove(event.getSessionId());
        verdicts.remove(event.getSessionId());
        httpSessions.remove(event.getSessionId());
        signedIn.remove(event.getSessionId());
    }
}
