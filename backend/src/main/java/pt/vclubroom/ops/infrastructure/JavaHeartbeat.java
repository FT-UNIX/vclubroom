package pt.vclubroom.ops.infrastructure;

import java.io.IOException;
import java.net.InetAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.SmartLifecycle;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.messaging.simp.user.SimpUserRegistry;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import pt.vclubroom.media.api.StorageProbe;
import tools.jackson.databind.ObjectMapper;

/**
 * This backend's heartbeat for the status page (E61-S14, backend-rs/ARCHITECTURE.md §15): every 5 s, the same JSON the
 * Rust processes write (backend-rs/crates/platform/src/heartbeat.rs), as process "java", with what only Java knows while
 * it still serves those parts: whether storage answers, the open WebSocket sessions, and how old the oldest event its
 * listeners haven't finished is. Storage and the event backlog are asked every 30 s, storage at every beat while it
 * doesn't answer (the first beats can come before the bucket exists). A graceful stop removes the beat, so the status
 * sees the instance gone at once. Goes away with the Java backend (E61-S12).
 */
@Component
class JavaHeartbeat implements SmartLifecycle {

    static final String KEY = "heartbeat:";
    static final String INDEX = "heartbeats";
    private static final Duration KEEP = Duration.ofSeconds(120);
    private static final Duration SLOW_SIGNALS = Duration.ofSeconds(30);
    private static final Logger log = LoggerFactory.getLogger(JavaHeartbeat.class);

    private final StringRedisTemplate redis;
    private final StorageProbe storage;
    private final JdbcTemplate jdbc;
    private final ObjectProvider<SimpUserRegistry> sockets;
    private final ObjectMapper json;
    private final ObjectProvider<pt.vclubroom.identity.api.FortyTwoApp> fortyTwoApp;
    private final Clock clock;
    private final String instance;
    private final String version;
    private final String revision;
    private final Instant startedAt;
    private volatile Instant slowSignalsAt = Instant.EPOCH;
    private volatile Boolean storageReachable;
    private volatile Long oldestPendingEventSeconds;
    private volatile boolean failing;
    private boolean running;

    JavaHeartbeat(StringRedisTemplate redis, StorageProbe storage, JdbcTemplate jdbc, ObjectProvider<SimpUserRegistry> sockets,
                  ObjectMapper json, ObjectProvider<pt.vclubroom.identity.api.FortyTwoApp> fortyTwoApp, Clock clock,
                  @Value("${APP_VERSION:local}") String version,
                  @Value("${APP_REVISION:}") String revision) {
        this.redis = redis;
        this.storage = storage;
        this.jdbc = jdbc;
        this.sockets = sockets;
        this.json = json;
        this.fortyTwoApp = fortyTwoApp;
        this.clock = clock;
        this.instance = hostName();
        this.version = version;
        this.revision = revision.isBlank() ? null : revision;
        this.startedAt = clock.instant();
    }

    @Scheduled(fixedRate = 5_000)
    synchronized void beat() {
        if (!running) {
            return;                                 // the scheduler can still fire while the context closes
        }
        Instant now = clock.instant();
        boolean due = now.isAfter(slowSignalsAt.plus(SLOW_SIGNALS));
        if (due) {
            slowSignalsAt = now;
            oldestPendingEventSeconds = oldestPendingEvent();
        }
        if (due || !Boolean.TRUE.equals(storageReachable)) {
            storageReachable = storage.reachable();   // a failure is asked again at the next beat: a start-up race
        }
        try {
            redis.opsForValue().set(KEY + instance, json.writeValueAsString(beat(now)), KEEP);
            redis.opsForZSet().add(INDEX, instance, now.toEpochMilli());
            if (failing) {
                log.info("Heartbeats are reaching Redis again");
            }
            failing = false;
        } catch (RuntimeException e) {
            if (!failing) {
                log.warn("Couldn't write the heartbeat: {}", e.getMessage());
            }
            failing = true;
        }
    }

    /** #1363 (LG-5, FD-3): "working", "refused" or "down"; null while unknown (no 42 app, or not checked yet). */
    private String fortyTwoLogin() {
        try {
            var app = fortyTwoApp.getIfAvailable();
            return app == null ? null : app.status().map(s -> s.state().name().toLowerCase(java.util.Locale.ROOT)).orElse(null);
        } catch (RuntimeException e) {
            return null;                            // Redis away: the beat can't be written either
        }
    }

    Map<String, Object> beat(Instant now) {
        Map<String, Object> signals = new LinkedHashMap<>();
        signals.put("storageReachable", storageReachable);
        signals.put("openConnections", openConnections());
        signals.put("oldestPendingEventSeconds", oldestPendingEventSeconds);
        signals.put("fortyTwoLogin", fortyTwoLogin());
        Map<String, Object> beat = new LinkedHashMap<>();
        beat.put("instance", instance);
        beat.put("roles", List.of("java"));
        beat.put("version", version);
        beat.put("revision", revision);
        beat.put("startedAt", startedAt.toString());
        beat.put("beatAt", now.toString());
        beat.put("memory", memory());
        beat.put("signals", signals);
        return beat;
    }

    @Override
    public synchronized void start() {
        running = true;
    }

    /**
     * On the way out: the beat is removed, and none comes after, so a stop shows at the next check, not 30 s later. A
     * lifecycle stop, not @PreDestroy: by then Redis's connection factory, itself a lifecycle bean, has stopped.
     */
    @Override
    public synchronized void stop() {
        running = false;
        forget();
    }

    @Override
    public synchronized boolean isRunning() {
        return running;
    }

    /** After the web server's graceful shutdown (its requests are answered), before Redis's connections close (0). */
    @Override
    public int getPhase() {
        return SmartLifecycle.DEFAULT_PHASE - 2048;
    }

    void forget() {
        try {
            redis.delete(KEY + instance);
            redis.opsForZSet().remove(INDEX, instance);
        } catch (RuntimeException e) {
            log.warn("Couldn't remove the heartbeat on the way out: {}", e.getMessage());
        }
    }

    String instance() {
        return instance;
    }

    private Integer openConnections() {
        SimpUserRegistry registry = sockets.getIfAvailable();
        return registry == null ? null : registry.getUsers().stream().mapToInt(u -> u.getSessions().size()).sum();
    }

    /** The oldest event publication a listener hasn't completed, in seconds; null when there's none. */
    private Long oldestPendingEvent() {
        try {
            return jdbc.queryForObject(
                "select extract(epoch from now() - min(publication_date))::bigint from public.event_publication where completion_date is null",
                Long.class);
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** The container's memory, as the Rust heartbeat reads it (cgroup v2); null outside a container. */
    private static Map<String, Object> memory() {
        try {
            long used = Long.parseLong(Files.readString(Path.of("/sys/fs/cgroup/memory.current")).trim());
            String max = Files.readString(Path.of("/sys/fs/cgroup/memory.max")).trim();
            Map<String, Object> memory = new LinkedHashMap<>();
            memory.put("used", used);
            memory.put("limit", max.equals("max") ? null : Long.parseLong(max));
            return memory;
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    /** Docker sets the host name to the container's short id. */
    private static String hostName() {
        String host = System.getenv("HOSTNAME");
        if (host != null && !host.isBlank()) {
            return host;
        }
        try {
            return InetAddress.getLocalHost().getHostName();
        } catch (IOException e) {
            return UUID.randomUUID().toString().substring(0, 12);
        }
    }
}
