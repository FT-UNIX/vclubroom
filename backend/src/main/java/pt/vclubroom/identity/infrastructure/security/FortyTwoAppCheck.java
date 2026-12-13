package pt.vclubroom.identity.infrastructure.security;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.oauth2.client.registration.ClientRegistration;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.stereotype.Component;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import pt.vclubroom.identity.api.FortyTwoApp;
import pt.vclubroom.identity.events.FortyTwoAppRecovered;
import pt.vclubroom.identity.events.FortyTwoAppRefused;

/**
 * #1363 (FD-3, LG-3): does 42 accept Clubroom's app? Every 5 minutes a client-credentials token call with our id and
 * secret says (a ping wouldn't: a refused app answers pings fine). A login refused as app_rejected only brings that
 * check forward, at most once a minute: anyone can send the login callback an error of their choosing, so a login
 * never sets the state itself. The state lives in Redis, so every instance agrees. Becoming refused tells admins, at
 * most once an hour (LG-2); recovering updates their bell item.
 */
@Component
class FortyTwoAppCheck implements FortyTwoApp {

    static final String REGISTRATION = "fortytwo";
    static final String KEY = "fortytwo-app";
    static final String CHECK_NOW = "fortytwo-app:check-now";
    static final String ALERTED = "fortytwo-app:alerted";
    /** A refused login brings the check forward at most this often, however many come in. */
    static final Duration CHECK_NOW_EVERY = Duration.ofMinutes(1);
    static final Duration ALERT_EVERY = Duration.ofHours(1);
    private static final Duration TIMEOUT = Duration.ofSeconds(10);
    /** application.yml's stand-in when no 42 app is configured (dev, tests): nothing to check. */
    private static final String NOT_CONFIGURED = "not-configured";
    private static final Logger log = LoggerFactory.getLogger(FortyTwoAppCheck.class);

    private final ClientRegistrationRepository registrations;
    private final StringRedisTemplate redis;
    private final ApplicationEventPublisher events;
    private final org.springframework.transaction.support.TransactionTemplate tx;
    private final Clock clock;
    private final RestClient http;

    FortyTwoAppCheck(ClientRegistrationRepository registrations, StringRedisTemplate redis, ApplicationEventPublisher events,
                     org.springframework.transaction.support.TransactionTemplate tx, Clock clock) {
        this.registrations = registrations;
        this.redis = redis;
        this.events = events;
        this.tx = tx;
        this.clock = clock;
        SimpleClientHttpRequestFactory timeouts = new SimpleClientHttpRequestFactory();
        timeouts.setConnectTimeout(TIMEOUT);
        timeouts.setReadTimeout(TIMEOUT);
        this.http = RestClient.builder().requestFactory(timeouts).build();
    }

    @Override
    public Optional<Status> status() {
        Map<Object, Object> h = redis.opsForHash().entries(KEY);
        if (h.isEmpty() || h.get("state") == null) {
            return Optional.empty();
        }
        return Optional.of(new Status(State.valueOf((String) h.get("state")), Instant.parse((String) h.get("since")),
            Instant.parse((String) h.get("checkedAt"))));
    }

    @Scheduled(initialDelayString = "PT30S", fixedDelayString = "${app.forty-two.app-check-interval:PT5M}")
    void scheduledCheck() {
        check();
    }

    /** One client-credentials call; a 429 (or no 42 app configured) leaves the state as it was. */
    Optional<State> check() {
        ClientRegistration app = registrations.findByRegistrationId(REGISTRATION);
        if (app == null || NOT_CONFIGURED.equals(app.getClientId())) {
            return Optional.empty();
        }
        State seen;
        try {
            var form = new LinkedMultiValueMap<String, String>();
            form.add("grant_type", "client_credentials");
            form.add("client_id", app.getClientId());
            form.add("client_secret", app.getClientSecret());
            http.post().uri(app.getProviderDetails().getTokenUri()).contentType(MediaType.APPLICATION_FORM_URLENCODED)
                .body(form).retrieve().toBodilessEntity();
            seen = State.WORKING;
        } catch (HttpStatusCodeException e) {
            seen = refusal(e.getStatusCode().value(), e.getResponseBodyAsString());
            if (seen == null) {
                return Optional.empty();                    // rate limited: says nothing about our app
            }
        } catch (RestClientException e) {
            seen = State.DOWN;                              // timeouts, connection failures
        }
        record(seen);
        return Optional.of(seen);
    }

    /** What an error answer from 42's token endpoint means; null for a rate limit. */
    static State refusal(int status, String body) {
        if (status == 429) {
            return null;
        }
        if (status == 401 || (status == 400 || status == 403)
            && body != null && FortyTwoLoginFailure.APP_REFUSED.stream().anyMatch(body::contains)) {
            return State.REFUSED;
        }
        return status >= 500 ? State.DOWN : State.REFUSED;   // any other 4xx to a correct request is about us
    }

    /**
     * LG-3 and LG-6: an app_rejected login runs the check now, off the request, at most once a minute across every
     * instance; a cancelled login is never a failure. The callback's error is whatever the browser sent, so only the
     * check's own answer from 42 sets the state.
     */
    void loginFailed(String reason) {
        if (!FortyTwoLoginFailure.APP_REJECTED.equals(reason)
            || !Boolean.TRUE.equals(redis.opsForValue().setIfAbsent(CHECK_NOW, clock.instant().toString(), CHECK_NOW_EVERY))) {
            return;
        }
        Thread.ofVirtual().name("fortytwo-app-check").start(() -> {
            try {
                check();
            } catch (RuntimeException e) {
                log.warn("Checking the 42 app after a refused login failed", e);
            }
        });
    }

    /**
     * The check and the login failure handler run outside any transaction, and module listeners hear only committed
     * events: publish in one of our own, so the event publication registry keeps and delivers it.
     */
    private void publish(Object event) {
        tx.executeWithoutResult(status -> events.publishEvent(event));
    }

    /** Package-visible for tests: what a check or the login trip saw. */
    void record(State now) {
        Instant at = clock.instant();
        Optional<Status> before = status();
        boolean changed = before.map(s -> s.state() != now).orElse(true);
        redis.opsForHash().put(KEY, "checkedAt", at.toString());
        if (!changed) {
            return;
        }
        redis.opsForHash().putAll(KEY, Map.of("state", now.name(), "since", at.toString()));
        if (now == State.REFUSED) {
            log.warn("42 is refusing Clubroom's app (invalid_client): Log in with 42 doesn't work");
            if (Boolean.TRUE.equals(redis.opsForValue().setIfAbsent(ALERTED, at.toString(), ALERT_EVERY))) {
                publish(new FortyTwoAppRefused(at));
            }
        } else if (before.map(s -> s.state() == State.REFUSED).orElse(false)) {
            log.info("42 accepts Clubroom's app again");
            publish(new FortyTwoAppRecovered(before.get().since(), at));
        }
    }
}
