package pt.vclubroom.realtime;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.awaitility.Awaitility.await;

import java.lang.reflect.Type;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.resttestclient.autoconfigure.AutoConfigureTestRestTemplate;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.messaging.converter.ByteArrayMessageConverter;
import org.springframework.messaging.converter.CompositeMessageConverter;
import org.springframework.messaging.converter.JacksonJsonMessageConverter;
import org.springframework.messaging.simp.stomp.StompFrameHandler;
import org.springframework.messaging.simp.stomp.StompHeaders;
import org.springframework.messaging.simp.stomp.StompSession;
import org.springframework.messaging.simp.stomp.StompSessionHandlerAdapter;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketHttpHeaders;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.client.standard.StandardWebSocketClient;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import org.springframework.web.socket.messaging.WebSocketStompClient;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.club.application.ClubService;
import pt.vclubroom.club.application.CreateClubCommand;
import pt.vclubroom.forum.application.CreatePostCommand;
import pt.vclubroom.forum.application.PostService;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.application.SessionRevocationService;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.club.api.JoinPolicy;
import pt.vclubroom.club.persistence.ClubRepository;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.application.JoinService;
import pt.vclubroom.membership.application.MemberService;
import pt.vclubroom.realtime.api.RealtimePublisher;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.space.api.ChannelType;
import pt.vclubroom.space.api.SpaceAccessPolicy;
import pt.vclubroom.space.domain.AccessRule;
import pt.vclubroom.space.domain.Space;
import pt.vclubroom.space.persistence.SpaceRepository;

/**
 * /ws end to end (E10-S01): a real server, the real login, a real STOMP client. The "other instance" is played by
 * writing straight to the Redis channel, which is all a second instance does.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties = "app.realtime.access-recheck-interval=PT0S")              // every push checks access again
@AutoConfigureTestRestTemplate
@Import(TestcontainersConfiguration.class)
class RealtimeIntegrationTests {

    private static final String ORIGIN = "http://localhost:5173";      // app.public-url in tests
    private static final ThreadPoolTaskScheduler RECEIPTS = new ThreadPoolTaskScheduler();   // the client tracks receipts on it

    static {
        RECEIPTS.setThreadNamePrefix("test-stomp-");
        RECEIPTS.initialize();
    }

    @LocalServerPort
    int port;

    @Autowired
    TestRestTemplate rest;

    @Autowired
    UserRepository users;

    @Autowired
    ClubService clubs;

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    SpaceAccessPolicy spaceAccess;

    @Autowired
    SpaceRepository spaces;

    @Autowired
    PostService posts;

    @Autowired
    RealtimePublisher realtime;

    @Autowired
    StringRedisTemplate redis;

    @Autowired
    TransactionTemplate tx;

    @Autowired
    SessionRevocationService revocation;

    private User founder;
    private User stranger;
    private UUID channelId;          // the club's public Posts channel
    private UUID minutesId;          // a forum channel in a members-only space
    private UUID clubId;

    private User localUser(String name) {
        String login = name + "-" + TestRequests.suffix();
        return users.save(User.createLocal(login, name, login + "@example.test", "{noop}secret", PlatformRole.USER, Instant.now()));
    }

    @BeforeEach
    void aClubWithAPublicAndAMembersOnlyChannel() {
        founder = localUser("ada");
        stranger = localUser("sam");
        clubId = clubs.requestCreation(new Actor(founder.id(), false),
            new CreateClubCommand("Chess " + TestRequests.suffix(), null, null, "Games", List.of(), pt.vclubroom.club.api.JoinPolicy.OPEN)).id();
        clubs.approve(new Actor(UUID.randomUUID(), true), clubId);
        await().atMost(Duration.ofSeconds(10)).until(() -> authorization.isOwner(clubId, founder.id())
            && !spaceAccess.readableForumChannels(clubId, new Actor(founder.id(), false)).isEmpty());
        channelId = spaceAccess.readableForumChannels(clubId, new Actor(founder.id(), false)).iterator().next();
        Space board = Space.create(clubId, "Board room", null, 1, AccessRule.clubMembers(), AccessRule.clubMembers(), Instant.now());
        minutesId = board.addChannel(ChannelType.FORUM, "Minutes", Instant.now()).id();
        spaces.save(board);
    }

    /** Logs in like the SPA: the CSRF cookie first, then POST /api/auth/login; returns the SESSION cookie. */
    private String sessionOf(User user) {
        // A fresh browser tab: no cookies kept between calls (Boot 4's TestRestTemplate keeps them).
        org.springframework.web.client.RestTemplate tab =
            new org.springframework.web.client.RestTemplate(new org.springframework.http.client.SimpleClientHttpRequestFactory());
        String base = "http://localhost:" + port;
        ResponseEntity<Void> csrf = tab.getForEntity(base + "/api/auth/csrf", Void.class);
        String xsrf = cookie(csrf, "XSRF-TOKEN");
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        headers.add("X-XSRF-TOKEN", xsrf);
        headers.add(HttpHeaders.COOKIE, "XSRF-TOKEN=" + xsrf);
        ResponseEntity<String> login = tab.exchange(base + "/api/auth/login", HttpMethod.POST,
            new HttpEntity<>("{\"username\":\"" + user.login() + "\",\"password\":\"secret\"}", headers), String.class);
        assertThat(login.getStatusCode().is2xxSuccessful()).as(login.getBody()).isTrue();
        return cookie(login, "SESSION");
    }

    private static String cookie(ResponseEntity<?> response, String name) {
        return response.getHeaders().getOrEmpty(HttpHeaders.SET_COOKIE).stream()
            .filter(c -> c.startsWith(name + "="))
            .map(c -> c.substring(name.length() + 1, c.indexOf(';')))
            .findFirst().orElseThrow(() -> new AssertionError("no " + name + " cookie"));
    }

    /** What one browser tab sees: the messages of its subscriptions, and the errors of its connection. */
    static final class Tab extends StompSessionHandlerAdapter {
        final BlockingQueue<Map<String, Object>> messages = new LinkedBlockingQueue<>();
        final BlockingQueue<String> errors = new LinkedBlockingQueue<>();
        StompSession session;

        @Override
        public Type getPayloadType(StompHeaders headers) {
            return byte[].class;                                              // ERROR frames have an empty body
        }

        @Override
        public void handleFrame(StompHeaders headers, Object payload) {
            errors.add(String.valueOf(headers.getFirst("message")));
        }

        @Override
        public void handleTransportError(StompSession s, Throwable exception) {
            errors.add(exception.toString());
        }

        Tab subscribe(String destination) {
            session.subscribe(destination, new StompFrameHandler() {
                @Override
                public Type getPayloadType(StompHeaders headers) {
                    return Map.class;
                }

                @Override
                @SuppressWarnings("unchecked")
                public void handleFrame(StompHeaders headers, Object payload) {
                    messages.add((Map<String, Object>) payload);
                }
            });
            return this;
        }

        Map<String, Object> next() throws InterruptedException {
            return messages.poll(5, TimeUnit.SECONDS);
        }

        /** Subscribes asking for a receipt (#766); the latch opens when the RECEIPT arrives. */
        CountDownLatch subscribeWithReceipt(String destination) {
            session.setAutoReceipt(true);
            CountDownLatch receipt = new CountDownLatch(1);
            session.subscribe(destination, new StompFrameHandler() {
                @Override
                public Type getPayloadType(StompHeaders headers) {
                    return Map.class;
                }

                @Override
                @SuppressWarnings("unchecked")
                public void handleFrame(StompHeaders headers, Object payload) {
                    messages.add((Map<String, Object>) payload);
                }
            }).addReceiptTask(receipt::countDown);
            return receipt;
        }
    }

    private Tab connect(String session, String origin) throws Exception {
        WebSocketStompClient client = new WebSocketStompClient(new StandardWebSocketClient());
        client.setMessageConverter(new CompositeMessageConverter(List.of(new JacksonJsonMessageConverter(), new ByteArrayMessageConverter())));
        client.setTaskScheduler(RECEIPTS);
        WebSocketHttpHeaders handshake = new WebSocketHttpHeaders();
        handshake.setOrigin(origin);
        if (session != null) {
            handshake.add(HttpHeaders.COOKIE, "SESSION=" + session);
        }
        Tab tab = new Tab();
        tab.session = client.connectAsync("ws://localhost:" + port + "/ws", handshake, new StompHeaders(), tab).get(5, TimeUnit.SECONDS);
        return tab;
    }

    /** Subscriptions register asynchronously: probe until the topic delivers, then drain the probes. */
    private void awaitSubscribed(Tab tab, String destination) {
        await().atMost(Duration.ofSeconds(5)).pollInterval(Duration.ofMillis(200)).until(() -> {
            realtime.toTopic(destination, "probe", Map.of());
            return tab.messages.poll(150, TimeUnit.MILLISECONDS) != null;
        });
        await().pollDelay(Duration.ofMillis(300)).until(() -> true);
        tab.messages.clear();
    }

    @Test
    void theHandshakeNeedsASessionAndAnAllowedOrigin() {
        assertThatThrownBy(() -> connect(null, ORIGIN)).hasStackTraceContaining("401");
        String session = sessionOf(founder);
        assertThatThrownBy(() -> connect(session, "https://evil.example")).hasStackTraceContaining("403");     // CSWSH
    }

    @Test
    void aReaderGetsNewPostsAfterTheCommitOnly() throws Exception {
        String topic = "/topic/channels/" + channelId + "/posts";
        Tab tab = connect(sessionOf(stranger), ORIGIN).subscribe(topic);                // a PUBLIC space: readable
        awaitSubscribed(tab, topic);

        tx.executeWithoutResult(status -> {
            realtime.toTopic(topic, "rolled.back", Map.of());
            status.setRollbackOnly();
        });
        var post = posts.createPost(new Actor(founder.id(), false), channelId, new CreatePostCommand(null, "Hello", List.of()));

        Map<String, Object> message = tab.next();
        assertThat(message).containsEntry("type", "post.created");                       // the rolled-back push never left
        assertThat(message.get("payload")).isEqualTo(Map.of("postId", post.id().toString()));
        assertThat(message).containsKey("sentAt");
    }

    @Test
    void unknownAndUnreadableDestinationsAreRefusedAndSoIsSend() throws Exception {
        String session = sessionOf(stranger);
        Tab unknown = connect(session, ORIGIN).subscribe("/topic/everything");
        assertThat(unknown.errors.poll(5, TimeUnit.SECONDS)).isNotNull();                   // fail closed

        Tab membersOnly = connect(session, ORIGIN).subscribe("/topic/channels/" + minutesId + "/posts");
        assertThat(membersOnly.errors.poll(5, TimeUnit.SECONDS)).isNotNull();

        Tab sender = connect(session, ORIGIN);
        sender.session.send("/app/anything", new byte[0]);                                 // push-only (R-03)
        assertThat(sender.errors.poll(5, TimeUnit.SECONDS)).isNotNull();
    }

    @Autowired
    JoinService joins;

    @Autowired
    MemberService members;

    @Autowired
    ClubRepository clubRepository;

    @Test
    void someoneRemovedFromTheClubStopsReceivingItsMembersOnlyPushes() throws Exception {
        tx.executeWithoutResult(s -> clubRepository.findById(clubId).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        joins.join(new Actor(stranger.id(), false), clubId, null);
        String topic = "/topic/channels/" + minutesId + "/posts";                       // members only
        Tab tab = connect(sessionOf(stranger), ORIGIN).subscribe(topic);
        awaitSubscribed(tab, topic);

        members.remove(new Actor(founder.id(), false), clubId, stranger.id());
        realtime.toTopic(topic, "post.created", Map.of("postId", "after-removal"));

        assertThat(tab.next()).as("a push after being removed from the club").isNull();
    }

    @Test
    void aSpaceMadeMembersOnlyStopsPushingToNonMembers() throws Exception {
        String topic = "/topic/channels/" + channelId + "/posts";                       // a PUBLIC space for now
        Tab tab = connect(sessionOf(stranger), ORIGIN).subscribe(topic);
        awaitSubscribed(tab, topic);

        UUID spaceId = spaceAccess.forChannel(channelId, new Actor(founder.id(), false)).spaceId();
        tx.executeWithoutResult(s -> {
            Space space = spaces.findById(spaceId).orElseThrow();
            space.changeAccess(AccessRule.clubMembers(), space.writeRule());
        });
        realtime.toTopic(topic, "post.created", Map.of("postId", "after-rule-change"));

        assertThat(tab.next()).as("a push after the space became members-only").isNull();
    }

    /** #1522 (NIT): someone removed since opening the channel no longer gets its subscribers' pushes (who's typing). */
    @Test
    void aSubscribersPushSkipsWhoCanNoLongerReadTheTopic() throws Exception {
        tx.executeWithoutResult(s -> clubRepository.findById(clubId).orElseThrow().changeJoinPolicy(JoinPolicy.OPEN, Instant.now()));
        joins.join(new Actor(stranger.id(), false), clubId, null);
        String topic = "/topic/channels/" + minutesId + "/posts";                       // members only
        Tab tab = connect(sessionOf(stranger), ORIGIN).subscribe("/user/queue/chat").subscribe(topic);
        awaitSubscribed(tab, topic);

        members.remove(new Actor(founder.id(), false), clubId, stranger.id());
        realtime.toSubscribersOf(topic, java.util.Set.of(), "/queue/chat", "chat.typing", Map.of("x", 1));

        assertThat(tab.next()).as("who's typing, after being removed from the club").isNull();
    }

    /** #1334: only who has the topic open gets it, on their own queue, and never the excepted. */
    @Test
    void aSubscribersPushReachesOpenScreensExceptTheExcepted() throws Exception {
        String topic = "/topic/channels/" + channelId + "/posts";                       // a PUBLIC space: both may read
        Tab mine = connect(sessionOf(founder), ORIGIN).subscribe("/user/queue/chat").subscribe(topic);
        Tab theirs = connect(sessionOf(stranger), ORIGIN).subscribe("/user/queue/chat").subscribe(topic);
        awaitSubscribed(mine, topic);
        awaitSubscribed(theirs, topic);

        realtime.toSubscribersOf(topic, java.util.Set.of(stranger.id()), "/queue/chat", "chat.typing", Map.of("x", 1));

        Map<String, Object> got = mine.next();
        while (got != null && "probe".equals(got.get("type"))) {               // the other tab's probes reach this one too
            got = mine.next();
        }
        assertThat(got).containsEntry("type", "chat.typing");
        Map<String, Object> theirsGot = theirs.messages.poll(1, TimeUnit.SECONDS);
        while (theirsGot != null && "probe".equals(theirsGot.get("type"))) {
            theirsGot = theirs.messages.poll(1, TimeUnit.SECONDS);
        }
        assertThat(theirsGot).isNull();
    }

    @Test
    void aPushFromAnotherInstanceArrives() throws Exception {
        String topic = "/topic/channels/" + channelId + "/posts";
        Tab tab = connect(sessionOf(founder), ORIGIN).subscribe(topic);
        awaitSubscribed(tab, topic);

        redis.convertAndSend("vclubroom:rt", """
            {"kind":"TOPIC","destination":"%s","envelope":{"type":"post.created","payload":{"postId":"x"},"sentAt":"2026-10-19T10:00:00Z"}}
            """.formatted(topic));

        assertThat(tab.next()).containsEntry("type", "post.created");
    }

    @Test
    void revokedSessionsStopReceivingPushes() throws Exception {
        String topic = "/topic/channels/" + minutesId + "/posts";                       // members only
        Tab tab = connect(sessionOf(founder), ORIGIN).subscribe(topic);
        awaitSubscribed(tab, topic);

        revocation.revokeAll(founder.id());                                              // what disabling does (BR-24)
        // #1399: Spring Session closes the sockets of a deleted session (WebSocketRegistryListener), not only their pushes.
        await().atMost(Duration.ofSeconds(10)).until(() -> !tab.session.isConnected());
        realtime.toTopic(topic, "post.created", Map.of("postId", "secret"));

        assertThat(tab.next()).isNull();
    }

    @Autowired
    org.springframework.session.SessionRepository<?> sessionRepository;

    /**
     * #1522: a session deleted while Redis's keyspace notifications are off (Redis restarted on its own) sends Spring
     * Session no event; the next push finds it gone, isn't delivered, and the socket closes.
     */
    @Test
    void aSessionGoneWithoutRedisSayingSoClosesItsSockets() throws Exception {
        String cookie = sessionOf(founder);
        Tab tab = connect(cookie, ORIGIN);
        assertThat(tab.subscribeWithReceipt("/user/queue/notifications").await(5, TimeUnit.SECONDS)).isTrue();
        String id = new String(java.util.Base64.getDecoder().decode(cookie), java.nio.charset.StandardCharsets.UTF_8);

        var server = redis.getRequiredConnectionFactory().getConnection().serverCommands();
        server.setConfig("notify-keyspace-events", "");
        try {
            sessionRepository.deleteById(id);
        } finally {
            server.setConfig("notify-keyspace-events", "Egx");
        }
        realtime.toUser(founder.id(), "/queue/notifications", "notification.created", Map.of("n", 1));

        assertThat(tab.next()).isNull();
        await().atMost(Duration.ofSeconds(5)).until(() -> !tab.session.isConnected());
    }

    @Test
    void aReceiptMeansThePushesRightAfterItArrive() throws Exception {
        String topic = "/topic/channels/" + channelId + "/posts";
        Tab tab = connect(sessionOf(stranger), ORIGIN);
        assertThat(tab.subscribeWithReceipt(topic).await(5, TimeUnit.SECONDS)).as("RECEIPT for a topic").isTrue();
        realtime.toTopic(topic, "post.created", Map.of("postId", "right-after-the-receipt"));    // no probing first
        assertThat(tab.next()).containsEntry("type", "post.created");

        Tab mine = connect(sessionOf(founder), ORIGIN);
        assertThat(mine.subscribeWithReceipt("/user/queue/notifications").await(5, TimeUnit.SECONDS))
            .as("RECEIPT for my own queue").isTrue();
        realtime.toUser(founder.id(), "/queue/notifications", "notification.created", Map.of("n", 1));
        assertThat(mine.next()).containsEntry("type", "notification.created");
    }

    @Test
    void aRefusedSubscriptionGetsAnErrorAndNoReceipt() throws Exception {
        Tab tab = connect(sessionOf(stranger), ORIGIN);
        CountDownLatch receipt = tab.subscribeWithReceipt("/topic/channels/" + minutesId + "/posts");   // members only
        assertThat(tab.errors.poll(5, TimeUnit.SECONDS)).isNotNull();
        assertThat(receipt.await(1, TimeUnit.SECONDS)).as("RECEIPT for a refused SUBSCRIBE").isFalse();
    }

    @Test
    void myOwnQueueReachesOnlyMe() throws Exception {
        Tab mine = connect(sessionOf(founder), ORIGIN).subscribe("/user/queue/notifications");
        Tab theirs = connect(sessionOf(stranger), ORIGIN).subscribe("/user/queue/notifications");
        await().atMost(Duration.ofSeconds(5)).pollInterval(Duration.ofMillis(200)).until(() -> {
            realtime.toUser(founder.id(), "/queue/notifications", "notification.created", Map.of("n", 1));
            return mine.messages.poll(150, TimeUnit.MILLISECONDS) != null;
        });

        assertThat(theirs.messages.poll(1, TimeUnit.SECONDS)).isNull();
    }

    // #598 F5: what Spring does on its own, pinned for the Rust gateway, which must do the same.

    /** A socket spoken to frame by frame: what came back, and how it closed. */
    static final class Raw extends TextWebSocketHandler {
        final BlockingQueue<String> frames = new LinkedBlockingQueue<>();
        final CompletableFuture<CloseStatus> closed = new CompletableFuture<>();
        WebSocketSession socket;

        @Override
        protected void handleTextMessage(WebSocketSession s, TextMessage message) {
            frames.add(message.getPayload());
        }

        @Override
        public void afterConnectionClosed(WebSocketSession s, CloseStatus status) {
            closed.complete(status);
        }

        void send(String frame) throws java.io.IOException {
            socket.sendMessage(new TextMessage(frame));
        }

        /** The next frame that isn't a heart-beat. */
        String next() throws InterruptedException {
            for (String f = frames.poll(5, TimeUnit.SECONDS); f != null; f = frames.poll(5, TimeUnit.SECONDS)) {
                if (!f.isBlank()) {
                    return f;
                }
            }
            return null;
        }
    }

    private Raw raw(String session, String origin) throws Exception {
        WebSocketHttpHeaders handshake = new WebSocketHttpHeaders();
        if (origin != null) {
            handshake.setOrigin(origin);
        }
        handshake.add(HttpHeaders.COOKIE, "SESSION=" + session);
        Raw raw = new Raw();
        raw.socket = new StandardWebSocketClient()
            .execute(raw, handshake, java.net.URI.create("ws://localhost:" + port + "/ws")).get(5, TimeUnit.SECONDS);
        return raw;
    }

    /** CONNECTED names the first version the client accepts of 1.2, 1.1, 1.0, the server's own heart-beats, and the user. */
    @Test
    void connectedSaysTheVersionTheServersHeartBeatsAndTheUser() throws Exception {
        Raw raw = raw(sessionOf(founder), ORIGIN);
        raw.send("CONNECT\naccept-version:1.1,1.2\nheart-beat:0,0\n\n\0");
        String connected = raw.next();
        assertThat(connected).startsWith("CONNECTED\n")
            .contains("\nversion:1.2\n").contains("\nheart-beat:10000,10000\n").contains("\nuser-name:" + founder.id() + "\n");
    }

    /** A handshake without an Origin header passes (a browser always sends one; Spring checks it only when present). */
    @Test
    void aHandshakeWithoutAnOriginPasses() throws Exception {
        Raw raw = raw(sessionOf(founder), null);
        raw.send("CONNECT\naccept-version:1.2\nheart-beat:0,0\n\n\0");
        assertThat(raw.next()).startsWith("CONNECTED\n");
    }

    /**
     * A client that promised heart-beats and went silent is closed after 3 × max(its interval, the server's 10 s): here
     * 30 s. Still open at 25 s.
     */
    @Test
    void aSilentClientIsClosedAfterThreeReadIntervals() throws Exception {
        Raw raw = raw(sessionOf(founder), ORIGIN);
        raw.send("CONNECT\naccept-version:1.2\nheart-beat:1000,0\n\n\0");
        assertThat(raw.next()).startsWith("CONNECTED\n");
        long start = System.nanoTime();
        assertThat(raw.closed.isDone()).isFalse();
        await().pollDelay(Duration.ofSeconds(25)).atMost(Duration.ofSeconds(26)).until(() -> true);
        assertThat(raw.closed.isDone()).as("open at 25 s").isFalse();
        raw.closed.get(20, TimeUnit.SECONDS);
        assertThat(Duration.ofNanos(System.nanoTime() - start)).isBetween(Duration.ofSeconds(29), Duration.ofSeconds(42));
    }

    /**
     * A SUBSCRIBE of exactly {@code units} UTF-16 units, padded with {@code pad}: Java reads 16,640 units at most,
     * whatever their bytes (Tomcat's decoded-text buffer as Spring leaves it; nothing here sets it). The Rust gateway
     * pins the same.
     */
    private static String subscribeOf(int units, String pad) {
        String head = "SUBSCRIBE\nid:p\ndestination:/user/queue/x\nreceipt:r\nx:";
        String frame = head + pad.repeat((units - head.length() - 3) / pad.length()) + "\n\n\0";
        assertThat(frame).hasSize(units);
        return frame;
    }

    @Test
    void aMessageOf16640UnitsIsRead() throws Exception {
        for (String pad : new String[] {"a", "\u20ac"}) { // 1 and 3 bytes each
            Raw raw = raw(sessionOf(founder), ORIGIN);
            raw.send("CONNECT\naccept-version:1.2\nheart-beat:0,0\n\n\0");
            assertThat(raw.next()).startsWith("CONNECTED\n");
            raw.send(subscribeOf(16_640, pad));
            assertThat(raw.next()).startsWith("RECEIPT\n").contains("receipt-id:r");
        }
    }

    /**
     * A frame before CONNECT (a SUBSCRIBE, or a SEND): Spring answers ERROR "Unknown session: {its session id}" and
     * closes with 1002. The Rust gateway does the same (#598 F5b).
     */
    @Test
    void aFrameBeforeConnectGetsAnErrorAndCloses() throws Exception {
        for (String frame : new String[] {
            "SUBSCRIBE\nid:p\ndestination:/user/queue/notifications\nreceipt:r1\n\n\0",
            "SEND\ndestination:/app/x\n\nhi\0",
        }) {
            Raw raw = raw(sessionOf(founder), ORIGIN);
            raw.send(frame);
            assertThat(raw.next()).startsWith("ERROR\n").contains("\nmessage:Unknown session\\c ");
            assertThat(raw.closed.get(5, TimeUnit.SECONDS).getCode()).isEqualTo(CloseStatus.PROTOCOL_ERROR.getCode());
        }
    }

    /** One unit more and Tomcat closes the socket with 1009: Spring's STOMP handler takes no partial messages. */
    @Test
    void aMessageOf16641UnitsClosesTheSocket() throws Exception {
        Raw raw = raw(sessionOf(founder), ORIGIN);
        raw.send("CONNECT\naccept-version:1.2\nheart-beat:0,0\n\n\0");
        assertThat(raw.next()).startsWith("CONNECTED\n");
        raw.send(subscribeOf(16_641, "a"));
        CloseStatus status = raw.closed.get(5, TimeUnit.SECONDS);
        assertThat(status.getCode()).isEqualTo(CloseStatus.TOO_BIG_TO_PROCESS.getCode());
    }
}
